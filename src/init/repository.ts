import { PACKAGE_REPOSITORY_URL, packageVersion, RENOVATE_PRESET } from "../renovate-preset";
import { fillTemplate, readTemplate } from "../templates";
import { GIT_SECRET, InitOptions, PROJECT_DIR } from "./options";

// The files of init at the root of the repository, around the cdk8s project: the README, the
// sops configuration, the git hooks, the configuration of Renovate.

// Where init writes them, where `upgrade` finds what a project has (paths of the repository)
export const SOPS_FILE = ".sops.yaml";
export const HOOKS_DIR = ".githooks";

// The git hooks and what they are for: the secrets checked before a commit
export const HOOK_NAMES = ["pre-commit", "pre-merge-commit"] as const;
export type HookName = (typeof HOOK_NAMES)[number];
export const HOOKS: Readonly<Record<HookName, string>> = {
  "pre-commit": "No secret in clear in a commit",
  "pre-merge-commit":
    "Same as pre-commit, for merge commits (a merge does not run the pre-commit hook)"
};

export function readme(o: InitOptions): string {
  const clusters = o.clusters.map((c) => `\`${c}\``).join(", ");
  const quickstart = fillTemplate(
    readTemplate(o.mise ? "init/readme/quickstart-mise.md" : "init/readme/quickstart-npm.md"),
    {
      projectDir: PROJECT_DIR,
      hooks: o.hooks
        ? o.mise
          ? ", and the git hooks"
          : ` && git config core.hooksPath ${HOOKS_DIR}`
        : ""
    }
  );
  const secrets = fillTemplate(readTemplate("init/readme/secrets.md"), {
    projectDir: PROJECT_DIR,
    packageUrl: PACKAGE_REPOSITORY_URL,
    secretNew: o.mise
      ? "`mise secret-new [generic|docker-registry|tls] <app>`"
      : "`npx cdk8s-gitops secrets new [generic|docker-registry|tls] <app>`",
    hookRefuses: o.hooks ? ": the pre-commit hook refuses it" : ""
  });
  return fillTemplate(readTemplate("init/README.md"), {
    name: o.name,
    clusters: o.clusters.length > 1 ? `the clusters ${clusters}` : `the cluster ${clusters}`,
    packageUrl: PACKAGE_REPOSITORY_URL,
    projectDir: PROJECT_DIR,
    quickstart,
    new: o.mise ? "mise new" : "npx cdk8s-gitops new",
    regenerate: o.mise ? "mise regenerate" : "npm run vendor",
    // a blank line before the next section
    secrets: o.sops ? `${secrets}\n` : "",
    gitUrl: o.gitUrl,
    gitSecret: GIT_SECRET,
    fluxSopsKey: o.sops ? readTemplate("init/readme/flux-sops-key.md") : "",
    applyStep: o.sops ? "4" : "3"
  });
}

export function sopsYaml(o: InitOptions): string {
  const anchors = o.ageRecipients.map((_, i) => `recipient_${i + 1}`);
  const recipients = anchors.map((a) => `*${a}`).join(", ");
  return fillTemplate(readTemplate("init/sops.yaml"), {
    keys: o.ageRecipients.map((r, i) => `  - &${anchors[i]} ${r}\n`).join(""),
    clusterRules: o.clusters
      .map(
        (c) =>
          `  - path_regex: cdk8s-secrets/${c}/.*\\.yaml$\n` +
          "    encrypted_regex: ^(data|stringData)$\n" +
          `    age: [${recipients}]\n`
      )
      .join(""),
    projectDir: PROJECT_DIR,
    recipients
  });
}

// The git hook `name` (HOOKS): with mise, its task pre-commit
export function hook(o: InitOptions, name: HookName): string {
  return fillTemplate(readTemplate(o.mise ? "init/hooks/mise.sh" : "init/hooks/npm.sh"), {
    purpose: HOOKS[name],
    name,
    projectDir: PROJECT_DIR
  });
}

export function renovateJson(): string {
  return (
    JSON.stringify(
      {
        $schema: "https://docs.renovatebot.com/renovate-schema.json",
        extends: ["config:recommended", `${RENOVATE_PRESET}#v${packageVersion()}`],
        schedule: ["before 9am on monday"],
        labels: ["dependencies"],
        customManagers: [],
        packageRules: []
      },
      null,
      2
    ) + "\n"
  );
}
