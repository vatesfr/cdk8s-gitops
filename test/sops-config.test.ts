import {
  checkSopsConfig,
  parseNamedKey,
  SopsConfig,
  UnmanagedSopsConfig,
  validateKey
} from "../src/sops-config";

const PATHS = { encryptedSources: "cdk8s/secrets/", encryptedManifests: "cdk8s-secrets/" };
// public keys: their format only, sops never reads them here
const JOSEPH = "age1pq1joseph";
const ALICE = "age1pq1alice";
const PROD = "age1pq1prod";

// as init writes it: its comments, a rule per cluster, one for the code
const SOPS_YAML = `# The age recipients
keys:
  - &joseph ${JOSEPH}  # me
  - &fluxcd_prod ${PROD}
creation_rules:
  # the Secrets the Flux of each cluster applies
  - path_regex: cdk8s-secrets/prod/.*\\.yaml$
    encrypted_regex: ^(data|stringData)$
    age: [*joseph, *fluxcd_prod]
  # the cdk8s code of the secrets, encrypted as a whole: humans only
  - path_regex: cdk8s/secrets/.*\\.sops$
    age: [*joseph]
`;

const parse = (text = SOPS_YAML) => SopsConfig.parse(text, PATHS);

describe("SopsConfig", () => {
  test("parse: the keys, the people, the clusters, the rules", () => {
    const config = parse();
    expect(config.keys).toEqual([
      { name: "joseph", key: JOSEPH },
      { name: "fluxcd_prod", key: PROD, cluster: "prod" }
    ]);
    expect(config.people).toEqual(["joseph"]);
    expect(config.rules).toEqual([
      { pathRegex: "cdk8s-secrets/prod/.*\\.yaml$", env: "prod", keys: ["joseph", "fluxcd_prod"] },
      { pathRegex: "cdk8s/secrets/.*\\.sops$", keys: ["joseph"] }
    ]);
  });

  test("addPerson: a key, in every rule; the rest of the text as it was", () => {
    expect(parse().addPerson("alice", ALICE).text).toBe(
      SOPS_YAML.replace(`${PROD}\n`, `${PROD}\n  - &alice ${ALICE}\n`)
        .replace("[*joseph, *fluxcd_prod]", "[*joseph, *fluxcd_prod, *alice]")
        .replace("age: [*joseph]", "age: [*joseph, *alice]")
    );
  });

  test("addPerson: a block sequence of aliases", () => {
    const block = SOPS_YAML.replace("age: [*joseph]", "age:\n      - *joseph");
    expect(parse(block).addPerson("alice", ALICE).text).toContain(
      "    age:\n      - *joseph\n      - *alice\n"
    );
  });

  test("addPerson: a name or a key already there, an invalid name", () => {
    expect(() => parse().addPerson("joseph", ALICE)).toThrow("joseph: already a key");
    expect(() => parse().addPerson("alice", JOSEPH)).toThrow("already the key joseph");
    expect(() => parse().addPerson("a.b", ALICE)).toThrow('invalid name "a.b"');
    expect(() => parse().addPerson("fluxcd_dev", ALICE)).toThrow("--cluster <env>");
  });

  test("addCluster: in the rule of its environment only", () => {
    const config = parse().remove("fluxcd_prod").addCluster("prod", "age1pq1new");
    expect(config.rules[0].keys).toEqual(["joseph", "fluxcd_prod"]);
    expect(config.rules[1].keys).toEqual(["joseph"]);
  });

  test("addCluster: a new environment, its rule after the last one, for the people too", () => {
    const config = parse().addPerson("alice", ALICE).addCluster("staging", "age1pq1staging");
    expect(config.text).toContain(
      "    age: [*joseph, *fluxcd_prod, *alice]\n" +
        "  - path_regex: cdk8s-secrets/staging/.*\\.yaml$\n" +
        "    encrypted_regex: ^(data|stringData)$\n" +
        "    age: [*joseph, *alice, *fluxcd_staging]\n" +
        "  # the cdk8s code of the secrets"
    );
    expect(config.ruleOf("staging")?.keys).toEqual(["joseph", "alice", "fluxcd_staging"]);
  });

  test("addCluster: the first environment, before the rule of the code and its comments", () => {
    const config = parse().remove("fluxcd_prod");
    const noEnv = config.text.replace(/ {2}# the Secrets[\s\S]*?(?= {2}# the cdk8s)/, "");
    expect(parse(noEnv).addCluster("prod", PROD).text).toContain(
      "creation_rules:\n" +
        "  - path_regex: cdk8s-secrets/prod/.*\\.yaml$\n" +
        "    encrypted_regex: ^(data|stringData)$\n" +
        "    age: [*joseph, *fluxcd_prod]\n" +
        "  # the cdk8s code of the secrets"
    );
  });

  test("addCluster: a key already, replaced with replace only", () => {
    expect(() => parse().addCluster("prod", "age1pq1new")).toThrow("--replace");
    const config = parse().addCluster("prod", "age1pq1new", true);
    expect(config.text).toBe(SOPS_YAML.replace(PROD, "age1pq1new"));
    expect(() => parse().addCluster("prod", PROD, true)).toThrow("already this key");
    expect(() => parse().addCluster("prod", JOSEPH, true)).toThrow("already the key joseph");
    expect(() => parse().addCluster("Prod", PROD)).toThrow("invalid environment");
  });

  test("remove: its key and its aliases, first, middle or last of a list", () => {
    const three = parse().addPerson("alice", ALICE).addPerson("bob", "age1pq1bob");
    expect(three.remove("alice").text).toBe(parse().addPerson("bob", "age1pq1bob").text);
    expect(three.remove("bob").text).toBe(parse().addPerson("alice", ALICE).text);
    expect(three.remove("joseph").rules.map((r) => r.keys)).toEqual([
      ["fluxcd_prod", "alice", "bob"],
      ["alice", "bob"]
    ]);
    // its comment too
    expect(three.remove("joseph").text).not.toContain("# me");
    expect(parse().remove("fluxcd_prod").text).toBe(
      SOPS_YAML.replace(`  - &fluxcd_prod ${PROD}\n`, "").replace(", *fluxcd_prod", "")
    );
  });

  test("remove: a block sequence", () => {
    const block = SOPS_YAML.replace(
      "age: [*joseph]",
      "age:\n      - *joseph\n      - *alice"
    ).replace("  # me\n", `  # me\n  - &alice ${ALICE}\n`);
    expect(parse(block).remove("alice").text).toContain("    age:\n      - *joseph\n");
  });

  test("remove: never the last person of a rule, an unknown key", () => {
    expect(() => parse().remove("joseph")).toThrow("the last person of the rule");
    expect(() => parse().remove("bob")).toThrow(
      "bob: not a key of .sops.yaml (joseph, fluxcd_prod)"
    );
  });

  test("rename: its anchor and its aliases", () => {
    expect(parse().rename("joseph", "jl").text).toBe(SOPS_YAML.replace(/([&*])joseph/g, "$1jl"));
    expect(() => parse().rename("fluxcd_prod", "prod")).toThrow(
      'invalid name "prod": the key of a cluster is fluxcd_<env>'
    );
    expect(() => parse().rename("joseph", "fluxcd_prod")).toThrow("the key of a cluster");
    expect(() => parse().addPerson("alice", ALICE).rename("joseph", "alice")).toThrow(
      "alice: already a key"
    );
  });

  // as in a project older than secrets age: its cluster named after the cluster, not its
  // environment
  test("a cluster named otherwise: its environment from its rule", () => {
    const named = SOPS_YAML.replace(/fluxcd_prod/g, "fluxcd_kubernetes_1");
    const config = parse(named);
    expect(config.keys[1]).toEqual({ name: "fluxcd_kubernetes_1", key: PROD, cluster: "prod" });
    expect(config.people).toEqual(["joseph"]);
    expect(checkSopsConfig(named, PATHS)).toEqual({ errors: [], warnings: [] });
    expect(() => config.addCluster("prod", "age1pq1new")).toThrow(
      "the cluster prod has a key (fluxcd_kubernetes_1): --replace"
    );
    expect(config.addCluster("prod", "age1pq1new", true).text).toBe(
      named.replace(PROD, "age1pq1new")
    );
    expect(config.rename("fluxcd_kubernetes_1", "fluxcd_prod").text).toBe(SOPS_YAML);
    expect(config.addPerson("alice", ALICE).rules[0].keys).toEqual([
      "joseph",
      "fluxcd_kubernetes_1",
      "alice"
    ]);
  });

  test.each([
    ["no keys", SOPS_YAML.replace(/keys:\n[\s\S]*?creation_rules/, "creation_rules"), "no keys"],
    ["a key without anchor", SOPS_YAML.replace("&fluxcd_prod ", ""), "an anchor"],
    [
      "a recipient instead of an alias",
      SOPS_YAML.replace("age: [*joseph]", `age: ${JOSEPH}`),
      "not a list of aliases"
    ],
    [
      "a rule of every environment",
      SOPS_YAML.replace("cdk8s-secrets/prod/", "cdk8s-secrets/"),
      "neither the code"
    ],
    [
      "pgp",
      SOPS_YAML.replace("    age: [*joseph]\n", "    age: [*joseph]\n    pgp: ABCD\n"),
      "pgp, only age"
    ],
    [
      "no rule for the code",
      SOPS_YAML.replace(/ {2}# the cdk8s[\s\S]*$/, ""),
      "no rule for the code"
    ]
  ])("not managed: %s", (_, text, message) => {
    expect(() => parse(text)).toThrow(UnmanagedSopsConfig);
    expect(() => parse(text)).toThrow(message);
  });
});

test("validateKey: post-quantum, a classic one with allowClassic only", () => {
  expect(() => validateKey(ALICE)).not.toThrow();
  expect(() => validateKey("age1classic")).toThrow("--allow-classic");
  expect(() => validateKey("ssh-ed25519 AAAAC3Nza")).toThrow("--allow-classic");
  expect(() => validateKey("age1classic", { allowClassic: true })).not.toThrow();
  expect(() => validateKey("AGE-SECRET-KEY-1X", { allowClassic: true })).toThrow(
    "invalid age public key"
  );
});

test("parseNamedKey: <name>=<key>, not an ssh key", () => {
  expect(parseNamedKey(`alice=${ALICE}`)).toEqual({ name: "alice", key: ALICE });
  expect(parseNamedKey("bob=ssh-ed25519 AAAA=")).toEqual({ name: "bob", key: "ssh-ed25519 AAAA=" });
  expect(parseNamedKey(ALICE)).toBeUndefined();
  expect(parseNamedKey("ssh-rsa AAAA==")).toBeUndefined();
});

describe("checkSopsConfig", () => {
  test("as secrets age writes it: nothing", () => {
    expect(checkSopsConfig(parse().addPerson("alice", ALICE).text, PATHS)).toEqual({
      errors: [],
      warnings: []
    });
  });

  test("a person missing from a rule, a cluster in another rule", () => {
    const text = SOPS_YAML.replace("age: [*joseph]", "age: [*fluxcd_prod]");
    expect(checkSopsConfig(text, PATHS).errors).toEqual([
      ".sops.yaml: joseph is not in the rule cdk8s/secrets/.*\\.sops$: a person is in every " +
        "rule (the code of an app has the values of every environment)",
      ".sops.yaml: the key of the cluster prod (fluxcd_prod) is in the rule " +
        "cdk8s/secrets/.*\\.sops$: only in the one of its environment"
    ]);
  });

  test("warnings: a classic key, a key in no rule", () => {
    const text = SOPS_YAML.replace(JOSEPH, "age1classic").replace(
      "  # me\n",
      "  # me\n  - &old age1pq1old\n"
    );
    expect(checkSopsConfig(text, PATHS)).toEqual({
      errors: [],
      warnings: [
        ".sops.yaml: joseph is a classic key, a quantum computer could break it: a " +
          "post-quantum one (age-keygen -pq)",
        ".sops.yaml: old is in no rule"
      ]
    });
  });

  test("a .sops.yaml it does not manage: nothing; not valid YAML: an error", () => {
    expect(checkSopsConfig(`creation_rules:\n  - age: ${JOSEPH}\n`, PATHS)).toEqual({
      errors: [],
      warnings: []
    });
    expect(checkSopsConfig("creation_rules: [\n", PATHS).errors).toEqual([
      expect.stringMatching(/^\.sops\.yaml: /)
    ]);
  });
});
