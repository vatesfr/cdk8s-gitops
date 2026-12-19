import * as fs from "fs";
import * as path from "path";
import { ProjectConfig } from "../config";
import { withTempDir } from "../files";
import { git, nulSeparated, repositoryRoot } from "../git";
import { checkFile, SecretsLayout, secretsLayout, validateSopsConfig } from "../secrets-check";
import { checkSopsConfig } from "../sops-config";
import { projectDir, sopsConfigFile } from "./context";

// `secrets check`, no key needed: every tracked file, or the staged ones

// Every tracked file: the problems found, and the number of files checked; the warnings of
// .sops.yaml (a classic key, a key no rule uses)
export function checkSecrets(config: ProjectConfig): {
  errors: string[];
  warnings: string[];
  files: number;
} {
  const root = repositoryRoot(config.root);
  const layout = secretsLayout(config, projectDir(config, root));
  const sopsConfig = fs.readFileSync(sopsConfigFile(root), "utf8");
  // Regular files only: skip symlinks, submodules and files deleted in the working tree
  const files = nulSeparated(git(["ls-files", "-z"], { cwd: root })).filter((f) =>
    fs.lstatSync(path.join(root, f), { throwIfNoEntry: false })?.isFile()
  );

  const keys = checkSopsConfig(sopsConfig, layout);
  const errors = [
    ...validateSopsConfig(sopsConfigFile(root), root, layout),
    ...keys.errors,
    ...files.flatMap((f) =>
      checkFile(layout, f, fs.readFileSync(path.join(root, f), "utf8"), sopsConfig)
    )
  ];
  return { errors, warnings: keys.warnings, files: files.length };
}

// The staged content (index), not the working tree: that is what gets committed. Same for
// .sops.yaml, to check that encrypted files are readable by its recipients.
export function checkStagedSecrets(config: ProjectConfig): string[] {
  const root = repositoryRoot(config.root);
  const layout = secretsLayout(config, projectDir(config, root));
  // quiet: git show of a .sops.yaml not staged fails, expected
  const inRoot = (...args: string[]): Buffer => git(args, { cwd: root, quiet: true });

  // Added, copied, modified or renamed: the files whose content is going to be committed
  const staged = nulSeparated(
    inRoot("diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z")
  );

  // A change of .sops.yaml (recipients) concerns every encrypted file, staged or not
  if (staged.includes(".sops.yaml")) {
    const encrypted = nulSeparated(
      inRoot("ls-files", "-z", "--", layout.encryptedSources, layout.encryptedManifests)
    );
    staged.push(...encrypted.filter((f) => !staged.includes(f)));
  }

  let sopsConfig: string | undefined;
  try {
    sopsConfig = inRoot("show", ":.sops.yaml").toString();
  } catch {
    // no .sops.yaml staged: recipients not checked
  }
  const errors: string[] = [];

  // A staged .sops.yaml must be loadable by sops (validated from its staged content)
  if (sopsConfig !== undefined && staged.includes(".sops.yaml")) {
    const content = sopsConfig;
    withTempDir("staged-sops-", (tmp) => {
      const config = path.join(tmp, ".sops.yaml");
      fs.writeFileSync(config, content);
      errors.push(...validateSopsConfig(config, root, layout));
    });
    errors.push(...checkSopsConfig(content, layout).errors);
  }

  errors.push(
    ...staged.flatMap((f) => checkFile(layout, f, inRoot("show", `:${f}`).toString(), sopsConfig)),
    ...unstagedEncryptedFiles(inRoot, layout)
  );
  return errors;
}

// `secrets encrypt` writes the code and the Secrets of the clusters together: a commit of some
// of the encrypted files must have the others, or the code says a Secret exists that no cluster
// gets (e.g. a <app>.ts.sops committed without its cdk8s-secrets/<env>/<app>/: the Secret is
// never deployed). Only when the commit has an encrypted file: other commits are not concerned.
function unstagedEncryptedFiles(
  inRoot: (...args: string[]) => Buffer,
  layout: SecretsLayout
): string[] {
  const dirs = [layout.encryptedSources, layout.encryptedManifests].map((d) => d || ".");
  if (nulSeparated(inRoot("diff", "--cached", "--name-only", "-z", "--", ...dirs)).length === 0) {
    return [];
  }
  // "XY <path>" (a rename or copy: then its old path); Y, the working tree against the index
  const entries = nulSeparated(
    inRoot("status", "--porcelain", "-z", "--untracked-files=all", "--", ...dirs)
  );
  const errors: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const [x, y, file] = [entries[i][0], entries[i][1], entries[i].slice(3)];
    if (x === "R" || x === "C") {
      i++;
    }
    if (y === "?") {
      errors.push(`${file}: encrypted with the staged files, not staged (git add it)`);
    } else if (y === "D") {
      errors.push(`${file}: deleted with the staged files, not staged (git rm it)`);
    } else if (y !== " ") {
      errors.push(`${file}: encrypted again with the staged files, not staged (git add it)`);
    }
  }
  return errors;
}
