import * as http from "http";
import { AddressInfo } from "net";
import { Chart, Testing } from "cdk8s";
import { checkToken, XoGet, xoGet } from "../../src/xo/api";
import { credentialsOf, flatYaml, parseSecretRefs, SecretRef } from "../../src/xo/credentials";
import { metricsText, nextStatus, SecretStatus } from "../../src/xo/tokens-exporter-main";
import { XoTokensExporter } from "../../src/xo/tokens-exporter";
import { PINNED_IMAGES_EXPORTER_IMAGE } from "../../src/pinned-images-exporter";

const b64 = (s: string) => Buffer.from(s).toString("base64");
const TOKEN = "fake-token-of-the-secret";
const CREDS = { url: "https://xo.example", token: TOKEN, insecure: false };
const USER = "00000000-user";

describe("parseSecretRefs", () => {
  test("namespace/name:format, comma separated", () => {
    expect(
      parseSecretRefs("kube-system/xo-ccm:config-yaml, caipv-system/xo-credentials:keys,")
    ).toEqual([
      { namespace: "kube-system", name: "xo-ccm", format: "config-yaml" },
      { namespace: "caipv-system", name: "xo-credentials", format: "keys" }
    ]);
  });

  test.each(["kube-system/xo-ccm", "kube-system/xo-ccm:json", "xo-ccm:keys"])("%s fails", (s) => {
    expect(() => parseSecretRefs(s)).toThrow(/<namespace>\/<name>:<format>/);
  });
});

describe("flatYaml", () => {
  test("the top-level fields, their quotes and comments removed", () => {
    expect(
      flatYaml(
        [
          "# the config of the CCM",
          'url: "https://xo.example"',
          "token: 'abc' # its token",
          "insecure: true",
          "nested:",
          "  url: not-this-one",
          ""
        ].join("\n")
      )
    ).toEqual({ url: "https://xo.example", token: "abc", insecure: "true", nested: "" });
  });
});

describe("credentialsOf", () => {
  test("keys: url, token, insecure", () => {
    expect(
      credentialsOf(
        { url: b64("https://xo.example/"), token: b64(TOKEN), insecure: b64("true") },
        "keys"
      )
    ).toEqual({ url: "https://xo.example", token: TOKEN, insecure: true });
  });

  test("config-yaml: the same fields in config.yaml; insecure false by default", () => {
    expect(
      credentialsOf(
        { "config.yaml": b64(`url: https://xo.example\ntoken: ${TOKEN}\n`) },
        "config-yaml"
      )
    ).toEqual(CREDS);
  });

  test("a Secret without its token or its url fails, without its content in the message", () => {
    expect(() => credentialsOf({ url: b64("https://xo.example") }, "keys")).toThrow("no token");
    expect(() => credentialsOf({ token: b64(TOKEN) }, "config-yaml")).toThrow("no key config.yaml");
    expect(() => credentialsOf({ "config.yaml": b64(`token: ${TOKEN}`) }, "config-yaml")).toThrow(
      "no url in config.yaml"
    );
  });
});

describe("checkToken", () => {
  // Xen Orchestra: its user for the token, then the tokens of that user
  function xo(
    me: { status: number; body?: string },
    tokens: { status: number; body?: string } = { status: 200, body: "[]" }
  ): { get: XoGet; urls: string[] } {
    const urls: string[] = [];
    const get: XoGet = async (url, token) => {
      urls.push(url);
      expect(token).toBe(TOKEN);
      const r = url.includes("/users/me") ? me : tokens;
      return { status: r.status, body: r.body ?? "" };
    };
    return { get, urls };
  }
  const ME = { status: 200, body: JSON.stringify({ id: USER }) };

  test("accepted: its expiration, from the token of its user whose id is the token", async () => {
    const { get, urls } = xo(ME, {
      status: 200,
      body: JSON.stringify([
        { id: "fake-browser-session", expiration: 1797892042314 },
        { id: TOKEN, expiration: 1806530399015 }
      ])
    });
    expect(await checkToken(CREDS, get)).toEqual({ valid: true, expiration: 1806530399015 });
    expect(urls).toEqual([
      "https://xo.example/rest/v0/users/me?fields=id",
      `https://xo.example/rest/v0/users/${USER}/authentication_tokens`
    ]);
  });

  test("refused (HTTP 401): not valid, a complete answer", async () => {
    expect(await checkToken(CREDS, xo({ status: 401 }).get)).toEqual({ valid: false });
  });

  test("Xen Orchestra unreachable: nothing known", async () => {
    const get: XoGet = async () => {
      throw new Error("connect ECONNREFUSED");
    };
    expect(await checkToken(CREDS, get)).toEqual({
      error: "https://xo.example: connect ECONNREFUSED"
    });
  });

  test("an unexpected status: nothing known", async () => {
    expect(await checkToken(CREDS, xo({ status: 502 }).get)).toEqual({
      error: "https://xo.example/rest/v0/users/me answered HTTP 502"
    });
  });

  test("valid, its expiration not found: the error never holds the tokens listed", async () => {
    const other = "fake-other-token-of-the-user";
    const check = await checkToken(
      CREDS,
      xo(ME, { status: 200, body: JSON.stringify([{ id: other, expiration: 1 }]) }).get
    );
    expect(check).toEqual({
      valid: true,
      error: `https://xo.example/rest/v0/users/${USER}/authentication_tokens: the token is not among those of its user`
    });
    expect(JSON.stringify(check)).not.toContain(other);
    expect(JSON.stringify(check)).not.toContain(TOKEN);
  });

  test("the listing refused: valid, its expiration unknown", async () => {
    expect(await checkToken(CREDS, xo(ME, { status: 403 }).get)).toEqual({
      valid: true,
      error: `https://xo.example/rest/v0/users/${USER}/authentication_tokens answered HTTP 403`
    });
  });
});

describe("xoGet", () => {
  test("follows a redirection of the same origin, the token in its cookie", async () => {
    const cookies: (string | undefined)[] = [];
    const server = http.createServer((req, res) => {
      cookies.push(req.headers.cookie);
      if (req.url?.startsWith("/rest/v0/users/me")) {
        res.writeHead(307, { Location: "/rest/v0/users/u1?fields=id" }).end();
      } else {
        res.writeHead(200, { "Content-Type": "application/json" }).end('{"id":"u1"}');
      }
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    try {
      expect(await xoGet(`http://127.0.0.1:${port}/rest/v0/users/me`, TOKEN, false)).toEqual({
        status: 200,
        body: '{"id":"u1"}'
      });
      expect(cookies).toEqual([`authenticationToken=${TOKEN}`, `authenticationToken=${TOKEN}`]);
    } finally {
      server.close();
    }
  });

  test("never follows a redirection to another origin: the token would go with it", async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(302, { Location: "http://elsewhere.example/steal" }).end();
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    const port = (server.address() as AddressInfo).port;
    try {
      await expect(
        xoGet(`http://127.0.0.1:${port}/rest/v0/users/me`, TOKEN, false)
      ).rejects.toThrow("redirects to another origin (http://elsewhere.example)");
    } finally {
      server.close();
    }
  });
});

describe("nextStatus", () => {
  test("a failed check keeps the last answers", () => {
    const previous = { valid: true, expiration: 5000, success: true };
    expect(nextStatus(previous, { error: "unreachable" })).toEqual({
      valid: true,
      expiration: 5000,
      success: false
    });
  });

  test("a refused token: not valid, a successful check", () => {
    expect(nextStatus({ valid: true, expiration: 5000, success: true }, { valid: false })).toEqual({
      valid: false,
      expiration: 5000,
      success: true
    });
  });
});

describe("metricsText", () => {
  const refs: SecretRef[] = [
    { namespace: "kube-system", name: "xo-ccm", format: "config-yaml" },
    { namespace: "caipv-system", name: "xo-credentials", format: "keys" },
    { namespace: "kube-system", name: "not-checked-yet", format: "keys" }
  ];
  const statuses = new Map<string, SecretStatus>([
    ["kube-system/xo-ccm", { valid: true, expiration: 1806530399015, success: true }],
    ["caipv-system/xo-credentials", { valid: false, success: true }]
  ]);

  test("a series by Secret checked, in seconds", () => {
    const text = metricsText(refs, statuses, 1797859447061);
    expect(text).toContain('xo_token_valid{namespace="kube-system",secret="xo-ccm"} 1\n');
    expect(text).toContain('xo_token_valid{namespace="caipv-system",secret="xo-credentials"} 0\n');
    expect(text).toContain(
      'xo_token_expiration_timestamp_seconds{namespace="kube-system",secret="xo-ccm"} 1806530399\n'
    );
    expect(text).not.toContain('xo_token_expiration_timestamp_seconds{namespace="caipv-system"');
    expect(text).toContain(
      'xo_token_check_success{namespace="caipv-system",secret="xo-credentials"} 1\n'
    );
    expect(text).not.toContain("not-checked-yet");
    expect(text).toContain("xo_tokens_last_check_timestamp_seconds 1797859447\n");
  });

  test("before the first check: no series", () => {
    expect(metricsText(refs, new Map(), undefined)).not.toMatch(/^xo_/m);
  });
});

describe("XoTokensExporter", () => {
  const SECRETS = [
    {
      namespace: "kube-system",
      name: "xenorchestra-cloud-controller-manager",
      format: "config-yaml"
    },
    { namespace: "caipv-system", name: "xo-credentials", format: "keys" }
  ] as const;

  test("get on its Secrets only, a Role per namespace, its program and the Secrets to check", () => {
    const chart = new Chart(Testing.app(), "test");
    new XoTokensExporter(chart, "xo-tokens", { namespace: "monitoring", secrets: SECRETS });
    const objects = Testing.synth(chart);
    expect(objects.map((o) => `${o.kind} ${o.metadata.namespace ?? ""}`)).toEqual([
      "ServiceAccount monitoring",
      "Role caipv-system",
      "RoleBinding caipv-system",
      "Role kube-system",
      "RoleBinding kube-system",
      "ConfigMap monitoring",
      "Deployment monitoring",
      "Service monitoring",
      "VMServiceScrape monitoring"
    ]);
    const role = objects.find((o) => o.kind === "Role" && o.metadata.namespace === "kube-system");
    expect(role.rules).toEqual([
      {
        apiGroups: [""],
        resources: ["secrets"],
        resourceNames: ["xenorchestra-cloud-controller-manager"],
        verbs: ["get"]
      }
    ]);
    const container = objects.find((o) => o.kind === "Deployment").spec.template.spec.containers[0];
    expect(container.image).toBe(PINNED_IMAGES_EXPORTER_IMAGE);
    expect(container.env).toContainEqual({
      name: "SECRETS",
      value:
        "kube-system/xenorchestra-cloud-controller-manager:config-yaml,caipv-system/xo-credentials:keys"
    });
    expect(container.env).toContainEqual({ name: "INTERVAL_SECONDS", value: "3600" });
    const configMap = objects.find((o) => o.kind === "ConfigMap");
    expect(Object.keys(configMap.data).sort()).toEqual([
      "api.js",
      "credentials.js",
      "kube.js",
      "tokens-exporter-main.js"
    ]);
    expect(configMap.data["api.js"]).toContain("authentication_tokens");
    expect(container.command).toEqual(["node", "/app/tokens-exporter-main.js"]);
  });

  test.each([
    [{ secrets: [] }, "no Secret in secrets"],
    [{ secrets: [SECRETS[0], SECRETS[0]] }, "twice"],
    [{ secrets: [{ ...SECRETS[1], format: "json" }] }, 'format "json"'],
    [{ secrets: [{ ...SECRETS[1], namespace: "Kube_System" }] }, "not a namespace"],
    [{ secrets: SECRETS, intervalSeconds: 0.5 }, "intervalSeconds 0.5"]
  ])("%j fails", (props, message) => {
    const chart = new Chart(Testing.app(), "test");
    expect(
      () =>
        new XoTokensExporter(chart, "xo-tokens", {
          namespace: "monitoring",
          ...(props as { secrets: typeof SECRETS })
        })
    ).toThrow(message);
  });
});
