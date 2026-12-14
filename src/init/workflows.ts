import { Platform } from "../automerge";
import { fillTemplate, readTemplate } from "../templates";
import { InitOptions, PROJECT_DIR } from "./options";
import { RENOVATE_VERSION } from "./versions";

// The workflows of init, for the Actions of the platform: the CI (and its automerge job of the
// Renovate PRs), the self-hosted Renovate.

// The directory of the workflows of each platform, in the repository
export const WORKFLOWS_DIR: Readonly<Record<Platform, string>> = {
  gitea: ".gitea/workflows",
  github: ".github/workflows"
};

// The CI workflow of `platform`: also the one `upgrade` brings up to date
export function ciWorkflowFile(platform: Platform): string {
  return `${WORKFLOWS_DIR[platform]}/ci.yaml`;
}

export function ciWorkflow(o: InitOptions): string {
  return fillTemplate(readTemplate("init/workflows/ci.yaml"), {
    // a blank line after it; the job token of Gitea has no permissions
    permissions:
      o.platform === "github"
        ? "# the job token reads only: the automerge merges with the token of the bot\n" +
          "permissions:\n  contents: read\n\n"
        : "",
    // after a blank line
    automerge: o.renovate ? `\n${automergeJob(o)}` : ""
  });
}

// The job of ciWorkflow merging a Renovate PR that deploys nothing, once the checks passed
// (cdk8s-gitops-automerge)
function automergeJob(o: InitOptions): string {
  return fillTemplate(readTemplate("init/workflows/automerge-job.yaml"), {
    projectDir: PROJECT_DIR,
    bot: o.bot!,
    botEmail: o.botEmail!,
    platform: o.platform === "github" ? "          --platform github" : ""
  });
}

// The parts of the workflow of Renovate (renovate.yaml) that differ between the platforms
type RenovatePart =
  | "about"
  | "settings"
  | "checkoutComment"
  | "miseComment"
  | "gitCredentials"
  | "platformEnv"
  | "githubComToken";

// On Gitea, the instance Renovate talks to (its API, git over https with the bot token in a
// header) and a github.com token; on GitHub, the API of the job (its token also reads
// github.com), one run at a time
const RENOVATE_PLATFORMS: Readonly<
  Record<Platform, (o: InitOptions) => Readonly<Record<RenovatePart, string>>>
> = {
  gitea: (o) => ({
    about: `# Self-hosted Renovate (renovate.json): a bump of ${PROJECT_DIR}/ regenerates the vendored sources and
# the manifests in its PR (mise run regenerate), which the hosted Renovate cannot do.
# Actions secrets: RENOVATE_TOKEN (a token of the bot account ${o.bot}), RENOVATE_GITHUB_COM_TOKEN
# (a github.com token without any permission: release lookups, changelogs, the preset).`,
    settings: "",
    checkoutComment:
      "          # the job token, left in .git/config, would be sent along with the bot token",
    miseComment: "",
    // a blank line after it
    gitCredentials: `${fillTemplate(readTemplate("init/workflows/renovate-git-credentials.yaml"), {
      giteaUrl: o.giteaUrl!,
      bot: o.bot!
    })}\n`,
    platformEnv: `          RENOVATE_PLATFORM: gitea
          RENOVATE_ENDPOINT: ${o.giteaUrl}/api/v1
          RENOVATE_GIT_URL: endpoint`,
    githubComToken: "          GITHUB_COM_TOKEN: ${{ secrets.RENOVATE_GITHUB_COM_TOKEN }}"
  }),
  github: (o) => ({
    about: `# Self-hosted Renovate (renovate.json): a bump of ${PROJECT_DIR}/ regenerates the vendored sources and
# the manifests in its PR (mise run regenerate), which the Renovate GitHub App cannot do.
# Actions secret RENOVATE_TOKEN: a token of ${o.bot}, e.g. a fine-grained personal access token
# with read and write on contents, pull requests, issues, workflows, actions (the automerge
# runs this workflow again) and commit statuses (renovate/stability-days: without it, Renovate
# aborts with "Repository has changed during renovation"), read on Dependabot alerts. Not the
# job token: the PRs it opens would not run the CI.`,
    // after a blank line
    settings: `
permissions:
  contents: read

# one run at a time: the automerge runs it again after each merge
concurrency:
  group: renovate`,
    checkoutComment: "",
    miseComment:
      "      # the tools of the post-upgrade tasks (helm...), at the versions pinned in mise.toml",
    gitCredentials: "",
    platformEnv: `          RENOVATE_PLATFORM: github
          RENOVATE_ENDPOINT: \${{ github.api_url }}`,
    githubComToken: ""
  })
};

export function renovateWorkflow(o: InitOptions): string {
  return fillTemplate(readTemplate("init/workflows/renovate.yaml"), {
    ...RENOVATE_PLATFORMS[o.platform](o),
    renovateVersion: RENOVATE_VERSION,
    botEmail: o.botEmail!
  });
}
