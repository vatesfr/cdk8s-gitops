#!/usr/bin/env node
import { checkImages } from "./check-images";
import { checkSynth, kubeconform } from "./checks";
import { loadConfig } from "./config";
import { updateImports } from "./imports";
import { vendor } from "./vendor";

// cdk8s-gitops <command>, run in the directory of the cdk8s project (its cdk8s.yaml)
const USAGE = `Usage: cdk8s-gitops <command>

  vendor [--force]  download what charts.yaml declares into the vendor directory, generate
                    the module of their paths and the types of the Helm values
  update-imports    write the imports of cdk8s.yaml (k8s, synthesized and vendored CRDs);
                    then run \`cdk8s import\`
  check-synth       fail if the synthesized manifests differ from a synth from scratch
  kubeconform       validate the synthesized manifests offline (needs kubeconform)
  check-images      fail if an image of the synthesized manifests is not in its registry

Paths: the "cdk8s-gitops" field of package.json (see README).`;

async function main(argv: string[]): Promise<number> {
  const [command, ...args] = argv;
  const config = loadConfig();
  switch (command) {
    case "vendor":
      await vendor(config, args.includes("--force"));
      return 0;
    case "update-imports":
      updateImports(config);
      return 0;
    case "check-synth": {
      const changes = checkSynth(config);
      if (changes.length > 0) {
        console.error(changes.join("\n"));
        console.error(`ERROR: ${config.distDir} is out of date: synth and commit the result.`);
        return 1;
      }
      console.log(`${config.distDir} is up to date`);
      return 0;
    }
    case "kubeconform":
      return kubeconform(config);
    case "check-images": {
      const { images, errors } = await checkImages(config.distDir);
      if (errors.length > 0) {
        console.error(errors.map((e) => `ERROR: ${e}`).join("\n"));
        console.error("Check the image name and version.");
        return 1;
      }
      console.log(`Images OK: ${images.length} images exist in their registries`);
      return 0;
    }
    default:
      console.error(USAGE);
      return command === undefined || command === "help" ? 0 : 1;
  }
}

main(process.argv.slice(2)).then(
  (code) => process.exit(code),
  (err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
  }
);
