import * as fs from "fs";
import * as path from "path";
import { Construct } from "constructs";
import {
  ApiObject,
  App,
  AppProps,
  Chart as BaseChart,
  ChartProps,
  Yaml,
  YamlOutputType
} from "cdk8s";
import { stringify } from "yaml";
import { loadConfig, projectPath } from "./config";
import { KubeObject } from "./files";
import { ImageLock, ImagePinResolver, readImageLock } from "./image-lock";
import { setProjectContext } from "./project";

// The charts and the apps of a project: names without hashes, one file per object (the
// collisions split, the CRDs apart), the images pinned by the lock of the project.

// A Chart naming its objects after their metadata.name, without the hash of cdk8s
export class Chart extends BaseChart {
  constructor(scope: Construct, id: string, props?: ChartProps) {
    super(scope, id, {
      ...props,
      disableResourceNameHashes: props?.disableResourceNameHashes ?? true
    });
  }

  public override generateObjectName(apiObject: ApiObject): string {
    let name = apiObject.metadata?.name ?? apiObject.node.id;

    name = name.toLowerCase();
    name = [...name].filter((c) => /[a-z0-9.-]/.test(c)).join("");

    const prefix = `${apiObject.kind.toLowerCase()}-`;
    if (name.startsWith(prefix)) {
      name = name.slice(prefix.length);
    }

    return name.slice(0, 63);
  }
}

export interface CustomAppProps extends AppProps {
  // The directory of the cdk8s project (its package.json, charts.yaml, lock file), read once:
  // default, the working directory. E.g. `path.join(__dirname, "..")` to synthesize from
  // anywhere (`outdir` stays relative to the working directory, as in cdk8s)
  readonly projectDir?: string;
  // The digests of the images (src/image-lock.ts): default, the lock file of the project
  // (imagesLockFile), if it exists; `null`: nothing pinned
  readonly imageLock?: ImageLock | null;
}

// An App writing one file per object, with the images pinned by the lock of the project
export class CustomApp extends App {
  // the lock its images are pinned with (CapiComponents too), undefined: none
  public readonly imageLock?: ImageLock;

  constructor(props?: CustomAppProps) {
    const config = loadConfig(props?.projectDir ?? ".");
    const imageLock =
      props?.imageLock === null
        ? undefined
        : (props?.imageLock ?? readImageLock(projectPath(config, config.imagesLockFile)));
    super({
      ...props,
      yamlOutputType: props?.yamlOutputType ?? YamlOutputType.FILE_PER_RESOURCE,
      resolvers: [
        ...(imageLock ? [new ImagePinResolver(imageLock)] : []),
        ...(props?.resolvers ?? [])
      ]
    });
    this.imageLock = imageLock;
    setProjectContext(this, { config, imageLock });
  }

  public override synth(): void {
    super.synth();
    if (this.yamlOutputType === YamlOutputType.FILE_PER_RESOURCE) {
      splitCollidingFiles(
        this.outdir,
        this.charts.flatMap((c) => Object.values(c.toJson()))
      );
    }
    moveCrds(this.outdir);
  }
}

// Same file name as cdk8s for YamlOutputType.FILE_PER_RESOURCE (without extension).
export function resourceFileName(obj: KubeObject, withNamespace = false): string {
  const parts = [obj.kind, withNamespace ? obj.metadata?.namespace : undefined, obj.metadata?.name];
  return parts
    .filter((p) => p !== undefined)
    .join(".")
    .replace(/[^0-9a-zA-Z-_.]/g, "");
}

// cdk8s names each file <Kind>.<name>: objects with the same kind and name in different
// namespaces (e.g. a SharedSecret) overwrite each other, silently. Rewrite those as
// <Kind>.<namespace>.<name>, other file names are left untouched.
export function splitCollidingFiles(outdir: string, objects: readonly KubeObject[]): void {
  const byFile = new Map<string, KubeObject[]>();
  for (const obj of objects.filter((o) => o !== undefined)) {
    const file = resourceFileName(obj);
    byFile.set(file, [...(byFile.get(file) ?? []), obj]);
  }

  for (const [file, objs] of byFile) {
    if (objs.length < 2) {
      continue;
    }
    const names = new Set(objs.map((o) => resourceFileName(o, true)));
    if (names.size < objs.length) {
      throw new Error(`Duplicate ${file} in the same namespace, in ${outdir}`);
    }
    fs.rmSync(path.join(outdir, `${file}.k8s.yaml`), { force: true });
    for (const obj of objs) {
      Yaml.save(path.join(outdir, `${resourceFileName(obj, true)}.k8s.yaml`), [obj]);
    }
  }
}

// Moves the `CustomResourceDefinition.*` files from `outdir` to
// `outdir-crds`, unless the output only contains CRDs (or none).
export function moveCrds(outdir: string): void {
  let files: string[];
  try {
    files = fs.readdirSync(outdir);
  } catch (err) {
    // no directory: the app synthesized nothing; any other error (a permission) is one
    if ((err as NodeJS.ErrnoException).code === "ENOENT") {
      return;
    }
    throw err;
  }

  const crds = files.filter((f) => f.startsWith("CustomResourceDefinition."));

  if (crds.length === 0 || crds.length === files.length) {
    return;
  }

  const crdsDir = `${outdir}-crds`;
  fs.mkdirSync(crdsDir, { recursive: true });

  for (const f of crds) {
    fs.renameSync(path.join(outdir, f), path.join(crdsDir, f));
  }
}

// Converts a plain TS object to a YAML string (the API schema only accepts
// string[] for strategic patches).
export function toYamlString(obj: object): string {
  return stringify(obj);
}
