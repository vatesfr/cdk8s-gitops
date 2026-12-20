import * as path from "path";
import { ParseArgsOptionsConfig } from "util";
import { isPlatform, Platform, PLATFORMS } from "../forge";
import { gitLine } from "../git";
import { parseNamedKey, validateKey, validatePersonName } from "../sops-config";
import { CommandArgs, errorMessage, parseCommandArgs } from "../util";

// The options of `init` (InitOptions): its arguments, their defaults (from the repository it
// runs in), their checks.

// The directory of the cdk8s project in the repository
export const PROJECT_DIR = "cdk8s";

// The Kubernetes version of a new project, unless --k8s-version
export const DEFAULT_K8S_VERSION = "1.37";

// The environment of a project with one cluster, unless --cluster
export const DEFAULT_CLUSTER = "prod";

// The Secret of the credentials of the repository, and the one of the age private key of the
// cluster (namespace flux-system): created by hand, never committed
export const GIT_SECRET = "git-credentials";

export interface InitOptions {
  // The name of the project: its npm package, the README
  readonly name: string;
  // The repository the Flux of the clusters follows
  readonly gitUrl: string;
  // The clusters deployed from the repository, one environment each: cdk8s-dist/<cluster>/,
  // cdk8s-secrets/<cluster>/ and its Flux. An app goes on every one, or on the ones it lists
  readonly clusters: readonly string[];
  // The Kubernetes version of the cluster, x.y or x.y.z: the kubectl of mise.toml, and its
  // minor the k8sApiVersion of charts.yaml (x.y.0: `cdk8s import` has the types of a minor)
  readonly k8sVersion: string;
  // The recipients of .sops.yaml (age1... or ssh-ed25519 ...), with sops, each <name>=<key>
  // or the key only (recipient_<n>)
  readonly ageRecipients: readonly string[];
  // A classic age or ssh key accepted among them, as `secrets age add --allow-classic`: a
  // post-quantum one only otherwise
  readonly allowClassic?: boolean;
  readonly mise: boolean;
  // The workflows of the CI (and of Renovate, with it), for the Actions of `platform`
  readonly ci: boolean;
  readonly platform: Platform;
  readonly renovate: boolean;
  readonly sops: boolean;
  readonly hooks: boolean;
  // The settings of VS Code (.vscode/)
  readonly vscode: boolean;
  // With the CI and Renovate: on Gitea, the instance Renovate talks to (its API, git over
  // https); the account of the bot (its token: the Actions secret RENOVATE_TOKEN) and the git
  // email of its commits (the automerge merges a PR of these commits only)
  readonly giteaUrl?: string;
  readonly bot?: string;
  readonly botEmail?: string;
}

// The login of the Renovate bot on Gitea, unless --bot. None on GitHub, where renovate-bot is
// an account of its own: --bot and --bot-email are required there
export const DEFAULT_BOT = "renovate-bot";

// The arguments of `init` (parseArgs): --cluster and --age-recipient once per value, --no-gitea
// the name of --no-ci before GitHub
export const INIT_ARGS: ParseArgsOptionsConfig = {
  name: { type: "string" },
  "git-url": { type: "string" },
  cluster: { type: "string", multiple: true },
  "k8s-version": { type: "string" },
  "age-recipient": { type: "string", multiple: true },
  platform: { type: "string" },
  "gitea-url": { type: "string" },
  bot: { type: "string" },
  "bot-email": { type: "string" },
  "no-mise": { type: "boolean" },
  "no-ci": { type: "boolean" },
  "no-gitea": { type: "boolean" },
  "no-renovate": { type: "boolean" },
  "no-sops": { type: "boolean" },
  "no-hooks": { type: "boolean" },
  "no-vscode": { type: "boolean" },
  "allow-classic": { type: "boolean" }
};

// The options of `init <args>`, run in `root`: the name of the directory and the origin of
// its git repository by default
export function parseInitArgs(args: readonly string[], root: string): InitOptions {
  return initOptions(parseCommandArgs(args, INIT_ARGS).values, root);
}

// The options of the arguments of `init`, parsed (INIT_ARGS), run in `root`
export function initOptions(args: CommandArgs["values"], root: string): InitOptions {
  const values = args as Readonly<Record<string, string | undefined>>;
  const disabled = (option: string) => args[`no-${option}`] === true;
  const clusters = (args.cluster as string[] | undefined) ?? [];
  const gitUrl = values["git-url"] ?? originUrl(root);
  const ci = !disabled("ci") && !disabled("gitea");
  const renovate = !disabled("renovate");
  const platform = values.platform ?? platformOf(gitUrl);
  if (!isPlatform(platform)) {
    throw new Error(`invalid platform "${platform}": gitea or github (--platform)`);
  }
  // the Gitea instance, the bot: only for the workflow of Renovate and the automerge
  const bots = ci && renovate;
  const gitea = bots && platform === "gitea";
  const giteaUrl = gitea ? (values["gitea-url"] ?? giteaUrlOf(gitUrl)) : values["gitea-url"];
  const bot = values.bot ?? (gitea ? DEFAULT_BOT : undefined);
  const options: InitOptions = {
    name: values.name ?? path.basename(path.resolve(root)),
    gitUrl,
    clusters: clusters.length > 0 ? clusters : [DEFAULT_CLUSTER],
    k8sVersion: (values["k8s-version"] ?? DEFAULT_K8S_VERSION).replace(/^v/, ""),
    ageRecipients: (args["age-recipient"] as string[] | undefined) ?? [],
    allowClassic: args["allow-classic"] === true,
    mise: !disabled("mise"),
    ci,
    platform,
    renovate,
    sops: !disabled("sops"),
    hooks: !disabled("hooks"),
    vscode: !disabled("vscode"),
    giteaUrl,
    bot,
    // on Gitea, a default from the host of the instance, if it is a URL (else
    // validateInitOptions fails)
    botEmail:
      values["bot-email"] ?? (gitea ? hostname(giteaUrl, (h) => `renovate@${h}`) : undefined)
  };
  validateInitOptions(options);
  return options;
}

function originUrl(root: string): string {
  try {
    return gitLine(["remote", "get-url", "origin"], { cwd: root, quiet: true });
  } catch {
    throw new Error(
      "no origin remote: --git-url <url>, the repository the Flux of the cluster follows"
    );
  }
}

// f(the host name of an http(s) URL), undefined if there is none
function hostname(url: string | undefined, f: (host: string) => string): string | undefined {
  const host = /^https?:\/\/([^/:\s]+)/.exec(url ?? "")?.[1];
  return host === undefined ? undefined : f(host);
}

// The host of a git URL: of an https, ssh (ssh://git@host:2222/org/repo.git) or scp-like
// (git@host:org/repo.git) URL, with the port of an https one
function gitHost(gitUrl: string): string | undefined {
  return (
    /^https?:\/\/(?:[^@/]+@)?([^/]+)\//.exec(gitUrl)?.[1] ??
    /^ssh:\/\/(?:[^@/]+@)?([^/:]+)/.exec(gitUrl)?.[1] ??
    /^[^@/\s]+@([^:/\s]+):/.exec(gitUrl)?.[1]
  );
}

// The platform of a git URL: GitHub for github.com, else Gitea (a GitHub Enterprise Server:
// --platform github)
export function platformOf(gitUrl: string): Platform {
  return gitHost(gitUrl)?.toLowerCase() === "github.com" ? "github" : "gitea";
}

// The Gitea instance of a git URL of a repository on it: https://<host>
export function giteaUrlOf(gitUrl: string): string {
  const host = gitHost(gitUrl);
  if (host === undefined) {
    throw new Error(
      `no Gitea instance in the git URL "${gitUrl}": --gitea-url <https://...>, the Gitea ` +
        "Renovate talks to (or --no-renovate)"
    );
  }
  return `${/^http:\/\//.test(gitUrl) ? "http" : "https"}://${host}`;
}

// k8sApiVersion: the .0 of the minor of the cluster
export function k8sApiVersion(options: InitOptions): string {
  return `${/^\d+\.\d+/.exec(options.k8sVersion)?.[0]}.0`;
}

export function validateInitOptions(options: InitOptions): void {
  if (!/^[a-z0-9][a-z0-9._-]*$/.test(options.name)) {
    throw new Error(`invalid name "${options.name}": lowercase, e.g. kubernetes-mgmt (--name)`);
  }
  for (const cluster of options.clusters) {
    if (!/^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/.test(cluster)) {
      throw new Error(`invalid cluster "${cluster}": kebab-case, e.g. kubernetes-1 (--cluster)`);
    }
  }
  if (options.clusters.length === 0 || new Set(options.clusters).size < options.clusters.length) {
    throw new Error(`clusters: one at least, each once (${options.clusters.join(", ")})`);
  }
  if (!/^\d+\.\d+(\.\d+)?$/.test(options.k8sVersion)) {
    throw new Error(
      `invalid Kubernetes version "${options.k8sVersion}": x.y or x.y.z (--k8s-version)`
    );
  }
  if (!options.mise && (options.ci || options.renovate)) {
    throw new Error(
      "--no-mise: the CI and Renovate run the tasks of mise, add --no-ci --no-renovate"
    );
  }
  if (!PLATFORMS.includes(options.platform)) {
    throw new Error(`invalid platform "${options.platform}": gitea or github (--platform)`);
  }
  if (options.sops && options.ageRecipients.length === 0) {
    throw new Error(
      "sops: --age-recipient <age1...|ssh-ed25519 ...> (once per person), or --no-sops"
    );
  }
  if (options.ci && options.renovate) {
    if (options.platform === "gitea" && !/^https?:\/\/[^/\s]+$/.test(options.giteaUrl ?? "")) {
      throw new Error(`invalid Gitea URL "${options.giteaUrl}": https://<host> (--gitea-url)`);
    }
    if (options.platform === "github" && (!options.bot || !options.botEmail)) {
      throw new Error(
        "GitHub: --bot <login> --bot-email <email>, the account whose token is the Actions " +
          "secret RENOVATE_TOKEN and the git email of its commits (a GitHub App: " +
          "<app>[bot] and <id>+<app>[bot]@users.noreply.github.com), or --no-renovate"
      );
    }
    // a GitHub App: <app>[bot]
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*(\[bot\])?$/.test(options.bot ?? "")) {
      throw new Error(`invalid bot login "${options.bot}" (--bot)`);
    }
    if (!/^[^@\s]+@[^@\s]+$/.test(options.botEmail ?? "")) {
      throw new Error(`invalid bot email "${options.botEmail}" (--bot-email)`);
    }
  }
  ageRecipientKeys(options.ageRecipients, options);
}

// The keys of .sops.yaml of --age-recipient, [<name>=]<key> each: its anchor <name>, else
// recipient_<n>; an error if one is invalid, or classic without `allowClassic` (the rules of
// `secrets age add`)
export function ageRecipientKeys(
  recipients: readonly string[],
  { allowClassic = false }: { readonly allowClassic?: boolean } = {}
): Array<{ readonly name: string; readonly key: string }> {
  const keys = recipients.map((r, i) => parseNamedKey(r) ?? { name: `recipient_${i + 1}`, key: r });
  for (const { name, key } of keys) {
    try {
      validateKey(key, { allowClassic });
    } catch (err) {
      throw new Error(`--age-recipient: ${errorMessage(err)}`, { cause: err });
    }
    validatePersonName(name);
  }
  const names = keys.map((k) => k.name);
  const twice = names.find((n, i) => names.indexOf(n) !== i);
  if (twice !== undefined) {
    throw new Error(`age recipients: the name ${twice} twice (--age-recipient)`);
  }
  return keys;
}
