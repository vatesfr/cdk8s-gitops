import { Alias, isAlias, isMap, isScalar, isSeq, parseDocument, Scalar, visit } from "yaml";
import type { Node, YAMLMap, YAMLSeq } from "yaml";
import { errorMessage, escapeRegExp } from "./util";

// The age keys of .sops.yaml, as `secrets age` manages them: one anchor per key in `keys`, the
// name of a person or `fluxcd_<env>` for the cluster of an environment, and one creation rule
// per environment (its Secrets) and one for the code of the secrets, whose `age` lists aliases:
//
//   keys:
//     - &joseph age1pq1...
//     - &fluxcd_prod age1pq1...
//   creation_rules:
//     - path_regex: cdk8s-secrets/prod/.*\.yaml$
//       encrypted_regex: ^(data|stringData)$
//       age: [*joseph, *fluxcd_prod]
//     - path_regex: cdk8s/secrets/.*\.sops$
//       age: [*joseph]
//
// A person is in every rule: the code of an app has the values of every environment. A cluster
// (an anchor fluxcd_*) is in the rule of its environment only: its environment is that rule,
// whatever its name (fluxcd_kubernetes_1 for prod). The file is changed where it changes, as text: its
// comments and its layout stay as written.

// The anchors of the keys of the clusters: fluxcd_<env> for a new one
export const CLUSTER_PREFIX = "fluxcd_";
// The values of the Secrets only: their metadata stays readable in a diff
export const ENCRYPTED_REGEX = "^(data|stringData)$";

// An anchor of .sops.yaml: what sops accepts ('.' is not)
const NAME = /^[A-Za-z0-9_-]+$/;
// as the clusters of init
const ENV = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
// age-keygen -pq: ML-KEM-768 + X25519
const POST_QUANTUM_KEY = /^age1pq1[0-9a-z]+$/;
// X25519, or an ssh public key (sops accepts them as age recipients)
const CLASSIC_KEY = /^(age1[0-9a-z]+|ssh-(ed25519|rsa) \S+)$/;
// The keys sops has besides age: not managed
const OTHER_KEY_TYPES = [
  "key_groups",
  "pgp",
  "kms",
  "gcp_kms",
  "azure_keyvault",
  "hc_vault_transit_uri",
  "hckms"
];

// Where the encrypted files are, from the root of the repository, with a trailing "/" (a
// SecretsLayout): the code of the secrets, and the Secrets (<encryptedManifests><env>/)
export interface SopsPaths {
  readonly encryptedSources: string;
  readonly encryptedManifests: string;
}

// A key of `keys`
export interface AgeKey {
  // its anchor: the name of a person, fluxcd_* for a cluster
  readonly name: string;
  // its public key: age1pq1..., age1..., ssh-ed25519 ...
  readonly key: string;
  // the environment of the key of a cluster: of its rule, else of its name (fluxcd_<env>)
  readonly cluster?: string;
}

// A creation rule
export interface AgeRule {
  readonly pathRegex: string;
  // the environment of a rule of the Secrets; none for the rule of the code
  readonly env?: string;
  // the names of its keys
  readonly keys: readonly string[];
}

// .sops.yaml is not as `secrets age` manages it: nothing changed
export class UnmanagedSopsConfig extends Error {
  constructor(reason: string) {
    super(
      `.sops.yaml: ${reason}. 'secrets age' manages the .sops.yaml init writes: an anchor per ` +
        `key, a rule per environment and one for the code, each age a list of aliases (edit it ` +
        `by hand otherwise)`
    );
  }
}

export const isPostQuantum = (key: string): boolean => POST_QUANTUM_KEY.test(key);

// Whether `name` is the anchor of the key of a cluster
export const isClusterName = (name: string): boolean => name.startsWith(CLUSTER_PREFIX);

// Fails if `name` cannot be the anchor of a person
export function validatePersonName(name: string): void {
  if (!NAME.test(name)) {
    throw new Error(`invalid name "${name}": letters, digits, '_' and '-' only (an anchor)`);
  }
  if (isClusterName(name)) {
    throw new Error(
      `invalid name "${name}": ${CLUSTER_PREFIX}* is the key of a cluster (--cluster <env>)`
    );
  }
}

export function validateEnv(env: string): void {
  if (!ENV.test(env)) {
    throw new Error(`invalid environment "${env}": kebab-case, e.g. prod`);
  }
}

// Fails if `key` is not an age public key; a classic one only with `allowClassic`
export function validateKey(
  key: string,
  { allowClassic = false }: { readonly allowClassic?: boolean } = {}
): void {
  if (isPostQuantum(key)) {
    return;
  }
  if (!CLASSIC_KEY.test(key)) {
    throw new Error(
      `invalid age public key "${key}": age1pq1... (age-keygen -pq), or age1..., ssh-ed25519 ...`
    );
  }
  if (!allowClassic) {
    throw new Error(
      `${key.slice(0, 20)}...: a classic key, which a quantum computer could break, the secrets ` +
        `encrypted for it today decrypted then: a post-quantum key (age-keygen -pq), or ` +
        `--allow-classic`
    );
  }
}

// `<name>=<key>`: the name and the key, else undefined (an ssh key has a space before any '=')
export function parseNamedKey(arg: string): { name: string; key: string } | undefined {
  const match = /^([^=\s]+)=(.+)$/s.exec(arg);
  return match ? { name: match[1], key: match[2] } : undefined;
}

// A change of the text: [start, end) replaced by `text`
interface Edit {
  readonly start: number;
  readonly end: number;
  readonly text: string;
}

// The parsed nodes of a rule
interface RuleNode extends AgeRule {
  readonly node: YAMLMap;
  readonly age: YAMLSeq;
}

// The .sops.yaml of a repository, parsed; its changes return a new one
export class SopsConfig {
  readonly keys: readonly AgeKey[];
  readonly rules: readonly AgeRule[];

  private constructor(
    readonly text: string,
    private readonly paths: SopsPaths,
    private readonly keyNodes: ReadonlyMap<string, Scalar>,
    private readonly keysNode: YAMLSeq,
    private readonly ruleNodes: readonly RuleNode[],
    private readonly aliases: readonly Alias[]
  ) {
    this.keys = [...keyNodes].map(([name, node]) => {
      const cluster = isClusterName(name)
        ? (ruleNodes.find((r) => r.env !== undefined && r.keys.includes(name))?.env ??
          name.slice(CLUSTER_PREFIX.length))
        : undefined;
      return { name, key: String(node.value), ...(cluster === undefined ? {} : { cluster }) };
    });
    this.rules = ruleNodes.map(({ pathRegex, env, keys }) => ({
      pathRegex,
      ...(env === undefined ? {} : { env }),
      keys
    }));
  }

  // `text` parsed: an UnmanagedSopsConfig if it is not as `secrets age` manages it
  static parse(text: string, paths: SopsPaths): SopsConfig {
    const doc = parseDocument(text);
    if (doc.errors.length > 0) {
      throw new Error(`.sops.yaml: ${doc.errors[0].message}`);
    }
    const root = doc.contents;
    if (!isMap(root)) {
      throw new UnmanagedSopsConfig("not a map");
    }
    const keysNode = root.get("keys", true);
    if (!isSeq(keysNode) || keysNode.flow) {
      throw new UnmanagedSopsConfig("no keys (keys:, then - &<name> <public key> per key)");
    }
    const keyNodes = new Map<string, Scalar>();
    for (const item of keysNode.items) {
      if (
        !isScalar(item) ||
        item.anchor === undefined ||
        typeof item.value !== "string" ||
        item.type !== Scalar.PLAIN
      ) {
        throw new UnmanagedSopsConfig("each key an anchor and a public key (- &<name> age1pq1...)");
      }
      if (keyNodes.has(item.anchor)) {
        throw new UnmanagedSopsConfig(`the anchor &${item.anchor} twice`);
      }
      keyNodes.set(item.anchor, item);
    }
    const rulesNode = root.get("creation_rules", true);
    if (!isSeq(rulesNode) || rulesNode.flow) {
      throw new UnmanagedSopsConfig("no creation_rules");
    }
    const ruleNodes = rulesNode.items.map((item) => parseRule(item, paths, keyNodes));
    if (!ruleNodes.some((r) => r.env === undefined)) {
      throw new UnmanagedSopsConfig(`no rule for the code (${paths.encryptedSources})`);
    }
    const envs = ruleNodes.flatMap((r) => (r.env === undefined ? [] : [r.env]));
    const twice = envs.find((env, i) => envs.indexOf(env) !== i);
    if (twice !== undefined) {
      throw new UnmanagedSopsConfig(`two rules for the environment ${twice}`);
    }
    const aliases: Alias[] = [];
    visit(doc, {
      Alias: (_, node) => {
        aliases.push(node);
      }
    });
    return new SopsConfig(text, paths, keyNodes, keysNode, ruleNodes, aliases);
  }

  // The names of the keys of the people
  get people(): string[] {
    return this.keys.filter((k) => k.cluster === undefined).map((k) => k.name);
  }

  // The rule of the Secrets of `env`
  ruleOf(env: string): AgeRule | undefined {
    return this.rules.find((r) => r.env === env);
  }

  // `name` given access to everything: its key in `keys`, an alias of it in every rule
  addPerson(name: string, key: string): SopsConfig {
    validatePersonName(name);
    this.checkNew(name, key);
    return this.apply([
      this.addKey(name, key),
      ...this.ruleNodes.map((rule) => addAlias(this.text, rule.age, name))
    ]);
  }

  // The key of the cluster of `env`, fluxcd_<env>, in the rule of its Secrets only: the rule added
  // if there is none. A cluster with a key already (whatever its name): its key replaced, with
  // `replace`.
  addCluster(env: string, key: string, replace = false): SopsConfig {
    validateEnv(env);
    const name =
      this.keys.find((k) => k.cluster === env && this.ruleOf(env)?.keys.includes(k.name))?.name ??
      `${CLUSTER_PREFIX}${env}`;
    const current = this.keyNodes.get(name);
    if (current !== undefined) {
      if (!replace) {
        throw new Error(
          `the cluster ${env} has a key (${name}): --replace to replace it (a new sops-age Secret)`
        );
      }
      if (current.value === key) {
        throw new Error(`${name}: already this key`);
      }
      this.checkNew(undefined, key);
      return this.apply([{ start: current.range![0], end: current.range![1], text: key }]);
    }
    this.checkNew(name, key);
    const rule = this.ruleNodes.find((r) => r.env === env);
    return this.apply([
      this.addKey(name, key),
      rule === undefined ? this.addRule(env, name) : addAlias(this.text, rule.age, name)
    ]);
  }

  // The key `name` removed, from `keys` and the rules. Fails if a rule would have no person left:
  // no one could decrypt its files any more.
  remove(name: string): SopsConfig {
    const node = this.keyNode(name);
    for (const rule of this.ruleNodes) {
      if (rule.keys.includes(name) && !rule.keys.some((k) => k !== name && !isClusterName(k))) {
        throw new Error(
          `${name}: the last person of the rule ${rule.pathRegex}, no one could decrypt its ` +
            `files: add another one first`
        );
      }
    }
    const inRules = new Set(this.ruleNodes.flatMap((r) => r.age.items));
    const elsewhere = this.aliases.find((a) => a.source === name && !inRules.has(a));
    if (elsewhere !== undefined) {
      throw new UnmanagedSopsConfig(`*${name} outside the age of a rule`);
    }
    return this.apply([
      removeLine(this.text, node),
      ...this.ruleNodes.flatMap((rule) =>
        rule.age.items.flatMap((item, i) =>
          isAlias(item) && item.source === name ? [removeItem(this.text, rule.age, i)] : []
        )
      )
    ]);
  }

  // The key `from` renamed `to`: its anchor and its aliases. A person stays a person, a cluster a
  // cluster (fluxcd_*).
  rename(from: string, to: string): SopsConfig {
    const node = this.keyNode(from);
    if (isClusterName(from)) {
      if (!isClusterName(to) || !NAME.test(to)) {
        throw new Error(`invalid name "${to}": the key of a cluster is ${CLUSTER_PREFIX}<env>`);
      }
    } else {
      validatePersonName(to);
    }
    if (this.keyNodes.has(to)) {
      throw new Error(`${to}: already a key of .sops.yaml`);
    }
    // the anchor, before the value on its line
    const anchor = this.text.lastIndexOf(`&${from}`, node.range![0]);
    return this.apply([
      { start: anchor, end: anchor + from.length + 1, text: `&${to}` },
      ...this.aliases
        .filter((a) => a.source === from)
        .map((a) => ({ start: a.range![0], end: a.range![1], text: `*${to}` }))
    ]);
  }

  private keyNode(name: string): Scalar {
    const node = this.keyNodes.get(name);
    if (node === undefined) {
      throw new Error(`${name}: not a key of .sops.yaml (${[...this.keyNodes.keys()].join(", ")})`);
    }
    return node;
  }

  // Fails if the name or the key is already in `keys`
  private checkNew(name: string | undefined, key: string): void {
    if (name !== undefined && this.keyNodes.has(name)) {
      throw new Error(`${name}: already a key of .sops.yaml (secrets age remove ${name} first)`);
    }
    const same = this.keys.find((k) => k.key === key);
    if (same !== undefined) {
      throw new Error(`${key.slice(0, 20)}...: already the key ${same.name}`);
    }
  }

  // A line `- &<name> <key>` after the last key
  private addKey(name: string, key: string): Edit {
    const last = this.keysNode.items.at(-1);
    if (last === undefined) {
      throw new UnmanagedSopsConfig("no key in keys");
    }
    return insertLine(this.text, last as Node, `- &${name} ${key}`);
  }

  // The rule of the Secrets of `env`, for the people and the cluster `name`: after the last rule
  // of an environment, else before the rule of the code and its comments
  private addRule(env: string, name: string): Edit {
    const code = this.ruleNodes.find((r) => r.env === undefined)!;
    const indent = indentOf(this.text, code.node.range![0]);
    const lines = [
      `${indent}- path_regex: ${escapeRegExp(`${this.paths.encryptedManifests}${env}/`)}.*\\.yaml$`,
      `${indent}  encrypted_regex: ${ENCRYPTED_REGEX}`,
      `${indent}  age: [${[...this.people, name].map((k) => `*${k}`).join(", ")}]`
    ].join("\n");
    const lastEnv = this.ruleNodes.filter((r) => r.env !== undefined).at(-1);
    if (lastEnv !== undefined) {
      const end = lineEnd(this.text, lastEnv.node.range![1] - 1);
      return { start: end, end, text: `\n${lines}` };
    }
    let start = lineStart(this.text, code.node.range![0]);
    // its comments stay with it
    while (start > 0) {
      const previous = lineStart(this.text, start - 1);
      if (!this.text.slice(previous, start).trim().startsWith("#")) {
        break;
      }
      start = previous;
    }
    return { start, end: start, text: `${lines}\n` };
  }

  // The edits applied (from the end, so that the offsets stay valid), parsed again
  private apply(edits: readonly Edit[]): SopsConfig {
    let text = this.text;
    for (const edit of [...edits].sort((a, b) => b.start - a.start)) {
      text = text.slice(0, edit.start) + edit.text + text.slice(edit.end);
    }
    return SopsConfig.parse(text, this.paths);
  }
}

// A creation rule, its environment from its path_regex
function parseRule(item: unknown, paths: SopsPaths, keys: ReadonlyMap<string, Scalar>): RuleNode {
  if (!isMap(item)) {
    throw new UnmanagedSopsConfig("a creation rule that is not a map");
  }
  const pathRegex = item.get("path_regex");
  if (typeof pathRegex !== "string") {
    throw new UnmanagedSopsConfig("a creation rule without path_regex");
  }
  const other = OTHER_KEY_TYPES.find((k) => item.has(k));
  if (other !== undefined) {
    throw new UnmanagedSopsConfig(`${pathRegex}: ${other}, only age is managed`);
  }
  const env = ruleEnv(pathRegex, paths);
  if (env === null) {
    throw new UnmanagedSopsConfig(
      `${pathRegex}: neither the code (${paths.encryptedSources}) nor the Secrets of one ` +
        `environment (${paths.encryptedManifests}<env>/)`
    );
  }
  const age = item.get("age", true);
  if (!isSeq(age) || !age.items.every((a) => isAlias(a) && keys.has(a.source))) {
    throw new UnmanagedSopsConfig(`${pathRegex}: age is not a list of aliases of keys ([*a, *b])`);
  }
  return {
    pathRegex,
    ...(env === undefined ? {} : { env }),
    keys: age.items.map((a) => (a as Alias).source),
    node: item,
    age
  };
}

// The environment of a path_regex of the Secrets, undefined for the code, null for neither
function ruleEnv(pathRegex: string, paths: SopsPaths): string | undefined | null {
  const regex = pathRegex.replace(/^\^/, "");
  const after = (dir: string): string | undefined =>
    [dir, escapeRegExp(dir)]
      .filter((p) => regex.startsWith(p))
      .map((p) => regex.slice(p.length))[0];
  const sources = after(paths.encryptedSources);
  const manifests = after(paths.encryptedManifests);
  // the longer of the two directories, if one is in the other
  if (
    sources !== undefined &&
    (manifests === undefined || paths.encryptedSources.length >= paths.encryptedManifests.length)
  ) {
    return undefined;
  }
  const env = manifests === undefined ? undefined : /^([^/]+)\//.exec(manifests)?.[1];
  return env !== undefined && ENV.test(env) ? env : null;
}

const lineStart = (text: string, pos: number): number => text.lastIndexOf("\n", pos - 1) + 1;

function lineEnd(text: string, pos: number): number {
  const end = text.indexOf("\n", pos);
  return end === -1 ? text.length : end;
}

// The indentation of the line of `pos`, before its "- "
function indentOf(text: string, pos: number): string {
  const start = lineStart(text, pos);
  return /^[ \t]*/.exec(text.slice(start))![0];
}

// `line`, indented as the item `after` of a block sequence, on the line after it
function insertLine(text: string, after: Node, line: string): Edit {
  const end = lineEnd(text, after.range![1] - 1);
  return { start: end, end, text: `\n${indentOf(text, after.range![0])}${line}` };
}

// The line of an item of a block sequence, removed
function removeLine(text: string, node: Node): Edit {
  const start = lineStart(text, node.range![0]);
  const end = lineEnd(text, node.range![1] - 1);
  return { start, end: Math.min(end + 1, text.length), text: "" };
}

// An alias of `name` at the end of `seq`: [*a, *name], or a line - *name
function addAlias(text: string, seq: YAMLSeq, name: string): Edit {
  const last = seq.items.at(-1) as Node | undefined;
  if (!seq.flow) {
    return insertLine(text, last!, `- *${name}`);
  }
  if (last === undefined) {
    const open = seq.range![0] + 1;
    return { start: open, end: open, text: `*${name}` };
  }
  return { start: last.range![1], end: last.range![1], text: `, *${name}` };
}

// The item `i` of `seq` removed, with its separator
function removeItem(text: string, seq: YAMLSeq, i: number): Edit {
  const items = seq.items as Node[];
  if (!seq.flow) {
    return removeLine(text, items[i]);
  }
  if (i < items.length - 1) {
    return { start: items[i].range![0], end: items[i + 1].range![0], text: "" };
  }
  return {
    start: i > 0 ? items[i - 1].range![1] : items[i].range![0],
    end: items[i].range![1],
    text: ""
  };
}

// -----------------------
// Checks of `secrets check`
// -----------------------
// The rules of `secrets age` a .sops.yaml it manages breaks: a person missing from a rule (they
// could not encrypt it all), the key of a cluster in another rule than the one of its
// environment (it would decrypt what is not its own). Warnings: a classic key, a key no rule
// uses. Nothing for a .sops.yaml it does not manage.
export function checkSopsConfig(
  text: string,
  paths: SopsPaths
): { errors: string[]; warnings: string[] } {
  let config: SopsConfig;
  try {
    config = SopsConfig.parse(text, paths);
  } catch (err) {
    // not as `secrets age` writes it: its rules are not checked; any other error (YAML) is one
    return err instanceof UnmanagedSopsConfig
      ? { errors: [], warnings: [] }
      : { errors: [errorMessage(err)], warnings: [] };
  }
  const errors: string[] = [];
  const warnings: string[] = [];
  for (const key of config.keys) {
    const rules = config.rules.filter((r) => r.keys.includes(key.name));
    if (rules.length === 0) {
      warnings.push(`.sops.yaml: ${key.name} is in no rule`);
    } else if (key.cluster === undefined) {
      for (const rule of config.rules.filter((r) => !rules.includes(r))) {
        errors.push(
          `.sops.yaml: ${key.name} is not in the rule ${rule.pathRegex}: a person is in every ` +
            `rule (the code of an app has the values of every environment)`
        );
      }
    } else {
      for (const rule of rules.filter((r) => r.env !== key.cluster)) {
        errors.push(
          `.sops.yaml: the key of the cluster ${key.cluster} (${key.name}) is in the rule ` +
            `${rule.pathRegex}: only in the one of its environment`
        );
      }
    }
    if (!isPostQuantum(key.key)) {
      warnings.push(
        `.sops.yaml: ${key.name} is a classic key, a quantum computer could break it: ` +
          `a post-quantum one (age-keygen -pq)`
      );
    }
  }
  return { errors, warnings };
}
