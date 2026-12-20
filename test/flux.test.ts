import * as fs from "fs";
import * as path from "path";
import { ApiObject, Testing } from "cdk8s";
import {
  conditionHealthCheck,
  FLUX_FORCE_ANNOTATION,
  FluxApp,
  FluxKustomizations,
  FluxKustomizationsProps,
  FLUX_PRUNE_ANNOTATION,
  PRUNE_ANNOTATION,
  disablePrune,
  fluxApps,
  forceJobs,
  secretsOf,
  secretUses
} from "../src/flux";
import { Chart } from "../src/app";
import { tmpDir } from "./helpers";

const app = (dir: string, extra: Partial<FluxApp> = {}): FluxApp => ({ dir, ...extra });

const PROPS = {
  name: "fluxcd-config",
  url: "https://git.example.com/org/cluster.git",
  ref: { branch: "main" },
  secretRef: "git-token",
  distPath: "cdk8s-dist/prod",
  secretsPath: "cdk8s-secrets/prod",
  fluxDir: "fluxcd-git"
} as const;

function synth(apps: FluxApp[], props: Partial<FluxKustomizationsProps> = {}) {
  return Testing.synth(new FluxKustomizations(Testing.app(), "flux", { ...PROPS, ...props, apps }));
}

function kustomizations(apps: FluxApp[], props: Partial<FluxKustomizationsProps> = {}) {
  return new Map(
    synth(apps, props)
      .filter((o) => o.kind === "Kustomization")
      .map((o) => [o.metadata.name, o.spec])
  );
}
const deps = (spec: any): string[] => (spec.dependsOn ?? []).map((d: any) => d.name);

describe("FluxKustomizations", () => {
  const k = kustomizations([
    app("namespaces", { prune: false }),
    app("cert-manager", { hasCrds: true }),
    app("victoria-metrics-operator", { hasCrds: true, dependsOn: ["cert-manager"] }),
    app("fluxcd", { hasCrds: true, prune: false })
  ]);

  test("the GitRepository: the environment and its secrets only", () => {
    const repo = synth([app("namespaces")]).find((o) => o.kind === "GitRepository");
    expect(repo).toEqual({
      apiVersion: "source.toolkit.fluxcd.io/v1",
      kind: "GitRepository",
      metadata: {
        name: "fluxcd-config",
        namespace: "flux-system",
        annotations: { [FLUX_PRUNE_ANNOTATION]: "disabled" }
      },
      spec: {
        interval: "1m0s",
        ref: { branch: "main" },
        secretRef: { name: "git-token" },
        sparseCheckout: ["cdk8s-dist/prod", "cdk8s-secrets/prod"],
        url: "https://git.example.com/org/cluster.git"
      }
    });
  });

  test("root: only the directory of the chart, pruned (removed apps)", () => {
    expect(k.get("fluxcd-config")).toEqual({
      interval: "30m0s",
      path: "./cdk8s-dist/prod/fluxcd-git",
      prune: true,
      deletionPolicy: "Orphan",
      sourceRef: { kind: "GitRepository", name: "fluxcd-config" }
    });
  });

  // A commit removing them would make the root delete itself and every app
  test.each(["GitRepository", "Kustomization"])("root: its %s is never pruned", (kind) => {
    const root = synth([app("namespaces")]).find(
      (o) => o.kind === kind && o.metadata.name === "fluxcd-config"
    );
    expect(root?.metadata.annotations).toEqual({ [FLUX_PRUNE_ANNOTATION]: "disabled" });
  });

  // Deleting the root by hand must not delete the apps; deleting an app, its resources
  test("only the root orphans its inventory when deleted", () => {
    for (const [name, spec] of k) {
      expect(spec.deletionPolicy).toBe(name === "fluxcd-config" ? "Orphan" : undefined);
    }
  });

  test("an app waits for the namespaces, its CRDs and its dependsOn", () => {
    expect(deps(k.get("victoria-metrics-operator"))).toEqual([
      "namespaces",
      "victoria-metrics-operator-crds",
      "cert-manager"
    ]);
    expect(deps(k.get("namespaces"))).toEqual([]);
    expect(k.get("cert-manager")).toEqual({
      interval: "30m0s",
      retryInterval: "1m0s",
      timeout: "5m0s",
      path: "./cdk8s-dist/prod/cert-manager",
      prune: true,
      wait: true,
      dependsOn: [{ name: "namespaces" }, { name: "cert-manager-crds" }],
      sourceRef: { kind: "GitRepository", name: "fluxcd-config" }
    });
  });

  test("CRDs: no dependency, never pruned", () => {
    expect(k.get("cert-manager-crds")).toMatchObject({
      path: "./cdk8s-dist/prod/cert-manager-crds",
      prune: false
    });
    expect(deps(k.get("cert-manager-crds"))).toEqual([]);
  });

  test("secrets: the only one decrypting, after the namespaces", () => {
    expect(k.get("secrets")).toMatchObject({
      path: "./cdk8s-secrets/prod",
      decryption: { provider: "sops", secretRef: { name: "sops-age" } }
    });
    expect(deps(k.get("secrets"))).toEqual(["namespaces"]);
    const decrypting = [...k].filter(([, spec]) => spec.decryption).map(([name]) => name);
    expect(decrypting).toEqual(["secrets"]);
  });

  test("timeout: 5 minutes, unless the app sets its own", () => {
    expect(k.get("cert-manager").timeout).toBe("5m0s");
    const slow = kustomizations([app("namespaces"), app("cilium", { timeout: "15m0s" })]);
    expect(slow.get("cilium").timeout).toBe("15m0s");
  });

  // the conditions of a custom resource that kstatus does not read: the Cluster of Cluster API
  test("an app can tell Flux when its custom resources are ready", () => {
    expect(k.get("cert-manager").healthCheckExprs).toBeUndefined();
    const check = conditionHealthCheck("cluster.x-k8s.io/v1beta2", "Cluster", "Available");
    const clusters = kustomizations([
      app("namespaces"),
      app("cluster", { healthCheckExprs: [check] })
    ]);
    expect(clusters.get("cluster").healthCheckExprs).toEqual([
      {
        apiVersion: "cluster.x-k8s.io/v1beta2",
        kind: "Cluster",
        current:
          "has(status.conditions) && status.conditions.exists(c, c.type == 'Available' && c.status == 'True')"
      }
    ]);
    expect(clusters.get("namespaces").healthCheckExprs).toBeUndefined();
  });

  test("an app can opt out of pruning (Flux itself)", () => {
    expect(k.get("fluxcd").prune).toBe(false);
    expect(k.get("namespaces").prune).toBe(false);
  });

  test("an unknown dependsOn is an error", () => {
    expect(() => kustomizations([app("namespaces"), app("a", { dependsOn: ["typo"] })])).toThrow(
      /unknown dependsOn "typo"/
    );
  });

  test("without secrets nor namespaces: no secrets Kustomization, no dependency on them", () => {
    const plain = kustomizations([app("a"), app("b", { dependsOn: ["a"] })], {
      secretsPath: undefined,
      secretRef: undefined
    });
    expect([...plain.keys()].sort()).toEqual(["a", "b", "fluxcd-config"]);
    expect(deps(plain.get("a"))).toEqual([]);
    expect(deps(plain.get("b"))).toEqual(["a"]);
    expect(() =>
      kustomizations([app("a", { dependsOn: ["secrets"] })], { secretsPath: undefined })
    ).toThrow(/unknown dependsOn "secrets"/);
    const repo = synth([app("a")], { secretsPath: undefined, secretRef: undefined }).find(
      (o) => o.kind === "GitRepository"
    );
    expect(repo.spec.sparseCheckout).toEqual(["cdk8s-dist/prod"]);
    expect(repo.spec.secretRef).toBeUndefined();
  });

  test("the namespace, the namespaces app and the sops Secret can be changed", () => {
    const objects = synth([app("ns"), app("a")], {
      namespace: "flux",
      namespacesDir: "ns",
      sopsSecret: "age-key"
    });
    expect(new Set(objects.map((o) => o.metadata.namespace))).toEqual(new Set(["flux"]));
    const specs = new Map(objects.map((o) => [o.metadata.name, o.spec]));
    expect(deps(specs.get("a"))).toEqual(["ns"]);
    expect(specs.get("secrets").decryption.secretRef.name).toBe("age-key");
  });

  test("its objects, for a patch (addJsonPatch); the labels of a chart", () => {
    const flux = new FluxKustomizations(Testing.app(), "flux", {
      ...PROPS,
      apps: [app("a", { hasCrds: true })],
      labels: { team: "infra" }
    });
    expect(flux.gitRepository?.kind).toBe("GitRepository");
    expect(flux.rootKustomization?.name).toBe("fluxcd-config");
    expect([...flux.kustomizations.keys()]).toEqual(["a-crds", "a", "secrets"]);
    for (const o of Testing.synth(flux)) {
      expect(o.metadata.labels).toEqual({ team: "infra" });
    }
  });
});

describe("FluxKustomizations with an existing source (flux bootstrap)", () => {
  const objects = Testing.synth(
    new FluxKustomizations(Testing.app(), "flux", {
      existingSource: "flux-system",
      distPath: "cdk8s-dist/prod",
      apps: [
        { dir: "namespaces", prune: false },
        { dir: "a", hasCrds: true }
      ]
    })
  );

  test("no GitRepository nor root: the Kustomizations of the apps only", () => {
    expect(objects.map((o) => o.kind)).toEqual(Array(3).fill("Kustomization"));
    expect(objects.map((o) => o.metadata.name).sort()).toEqual(["a", "a-crds", "namespaces"]);
  });

  test("they take the repository from the existing GitRepository", () => {
    for (const o of objects) {
      expect(o.spec.sourceRef).toEqual({ kind: "GitRepository", name: "flux-system" });
    }
    const a = objects.find((o) => o.metadata.name === "a");
    expect(a.spec.path).toBe("./cdk8s-dist/prod/a");
    expect(deps(a.spec)).toEqual(["namespaces", "a-crds"]);
  });
});

describe("fluxApps", () => {
  test("hasCrds from the <dir>-crds directories of the synthesized environment", () => {
    const dist = tmpDir("flux-apps-");
    fs.mkdirSync(path.join(dist, "a"));
    fs.mkdirSync(path.join(dist, "a-crds"));
    fs.mkdirSync(path.join(dist, "b"));
    expect(fluxApps(dist, [app("a", { prune: false }), app("b")])).toEqual([
      { dir: "a", prune: false, hasCrds: true },
      { dir: "b", hasCrds: false }
    ]);
  });
});

describe("the apps whose CRDs an app uses", () => {
  const write = (file: string, object: object) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(object));
  };
  const crd = (group: string, kind: string) => ({
    apiVersion: "apiextensions.k8s.io/v1",
    kind: "CustomResourceDefinition",
    metadata: { name: `${kind.toLowerCase()}s.${group}` },
    spec: { group, names: { kind, plural: `${kind.toLowerCase()}s` } }
  });

  test("fluxApps: usesCrdsOf, the apps deploying the CRDs of its custom resources", () => {
    const dist = tmpDir("flux-apps-crds-");
    write(path.join(dist, "cert-manager-crds/a.yaml"), crd("cert-manager.io", "Certificate"));
    write(path.join(dist, "cert-manager-crds/b.yaml"), crd("cert-manager.io", "ClusterIssuer"));
    write(path.join(dist, "cert-manager/c.yaml"), {
      apiVersion: "cert-manager.io/v1",
      kind: "ClusterIssuer",
      metadata: { name: "own" }
    });
    write(path.join(dist, "podinfo/a.yaml"), {
      apiVersion: "cert-manager.io/v1",
      kind: "Certificate",
      metadata: { name: "podinfo" }
    });
    // the same kind name in another group
    write(path.join(dist, "hello/a.yaml"), {
      apiVersion: "example.com/v1",
      kind: "Certificate",
      metadata: { name: "x" }
    });
    expect(fluxApps(dist, [app("cert-manager"), app("podinfo"), app("hello")])).toEqual([
      { dir: "cert-manager", hasCrds: true },
      { dir: "podinfo", hasCrds: false, usesCrdsOf: ["cert-manager"] },
      { dir: "hello", hasCrds: false }
    ]);
  });

  test("FluxKustomizations: it waits for them, declared or not, once", () => {
    const k = kustomizations([
      app("cert-manager", { hasCrds: true }),
      app("a", { usesCrdsOf: ["cert-manager"] }),
      app("b", { usesCrdsOf: ["cert-manager"], dependsOn: ["cert-manager"] })
    ]);
    expect(deps(k.get("a"))).toEqual(["cert-manager"]);
    expect(deps(k.get("b"))).toEqual(["cert-manager"]);
  });

  test("an implicit dependency declared too: once", () => {
    const k = kustomizations([
      app("namespaces"),
      app("a", { hasCrds: true, dependsOn: ["namespaces", "a-crds", "namespaces"] })
    ]);
    expect(deps(k.get("a"))).toEqual(["namespaces", "a-crds"]);
  });

  test("Kustomizations depending on each other: an error naming the cycle", () => {
    expect(() =>
      synth([app("a", { usesCrdsOf: ["b"] }), app("b", { dependsOn: ["a"] })], {
        secretsPath: undefined
      })
    ).toThrow("Kustomizations depending on each other, never applied: a -> b -> a");
  });
});

describe("FluxKustomizations and the Secrets an app uses", () => {
  test("an app using a Secret of secretsPath waits for them, declared or not, once", () => {
    const k = kustomizations([
      app("a", { usesSecrets: true }),
      app("b", { usesSecrets: true, dependsOn: ["secrets"] }),
      app("c", { usesSecrets: false })
    ]);
    expect(deps(k.get("a"))).toEqual(["secrets"]);
    expect(deps(k.get("b"))).toEqual(["secrets"]);
    expect(deps(k.get("c"))).toEqual([]);
  });

  test("without secretsPath: no dependency", () => {
    const k = kustomizations([app("a", { usesSecrets: true })], { secretsPath: undefined });
    expect(deps(k.get("a"))).toEqual([]);
  });
});

describe("fluxApps with the Secrets of the environment", () => {
  const write = (file: string, objects: object[]) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, objects.map((o) => JSON.stringify(o)).join("\n---\n"));
  };
  const deployment = (namespace: string, spec: object) => ({
    apiVersion: "apps/v1",
    kind: "Deployment",
    metadata: { name: "web", namespace },
    spec: { template: { spec: { containers: [{ name: "web", image: "nginx" }], ...spec } } }
  });

  test("usesSecrets: an object of the app uses a Secret of the same namespace", () => {
    const dist = tmpDir("flux-apps-dist-");
    const secrets = tmpDir("flux-apps-secrets-");
    // as sops writes them: the data encrypted, the names in clear
    write(path.join(secrets, "registry/Secret.hello.registry.k8s.yaml"), [
      {
        apiVersion: "v1",
        kind: "Secret",
        metadata: { name: "registry", namespace: "hello" },
        data: { ".dockerconfigjson": "ENC[AES256_GCM,data:...]" },
        sops: { age: [] }
      }
    ]);
    write(path.join(dist, "hello/Deployment.hello.web.k8s.yaml"), [
      deployment("hello", { imagePullSecrets: [{ name: "registry" }] })
    ]);
    // the same name in another namespace: not this Secret (one created by hand)
    write(path.join(dist, "other/Deployment.other.web.k8s.yaml"), [
      deployment("other", { imagePullSecrets: [{ name: "registry" }] })
    ]);
    write(path.join(dist, "plain/Deployment.plain.web.k8s.yaml"), [deployment("plain", {})]);

    expect(
      fluxApps(dist, [app("hello"), app("other"), app("plain")], {
        secretsDir: secrets,
        externalSecrets: ["other/registry"]
      }).map((a) => [a.dir, a.usesSecrets])
    ).toEqual([
      ["hello", true],
      ["other", false],
      ["plain", false]
    ]);
  });

  test("an environment without Secrets yet: no app uses one", () => {
    const dist = tmpDir("flux-apps-dist-");
    write(path.join(dist, "a/Deployment.a.web.k8s.yaml"), [
      deployment("a", { imagePullSecrets: [{ name: "registry" }] })
    ]);
    expect(
      fluxApps(dist, [app("a")], {
        secretsDir: path.join(dist, "missing"),
        externalSecrets: ["a/registry"]
      })
    ).toEqual([{ dir: "a", hasCrds: false, usesSecrets: false }]);
  });

  describe("a Secret used that nothing creates", () => {
    const env = () => {
      const dist = tmpDir("flux-apps-dist-");
      const secrets = tmpDir("flux-apps-secrets-");
      write(path.join(secrets, "db/Secret.db.password.k8s.yaml"), [
        { apiVersion: "v1", kind: "Secret", metadata: { name: "password", namespace: "db" } }
      ]);
      return { dist, secrets };
    };
    const envFrom = (namespace: string, name: string, optional?: boolean) =>
      deployment(namespace, {
        containers: [{ name: "web", image: "nginx", envFrom: [{ secretRef: { name, optional } }] }]
      });

    test("fails the synth, every use listed", () => {
      const { dist, secrets } = env();
      write(path.join(dist, "web/objects.k8s.yaml"), [
        deployment("web", { imagePullSecrets: [{ name: "registry" }] }),
        envFrom("web", "password")
      ]);
      expect(() => fluxApps(dist, [app("web")], { secretsDir: secrets })).toThrow(
        [
          `Secrets used that nothing creates (neither ${secrets}, nor a Secret or a Certificate of ${dist}, nor externalSecrets):`,
          "  web: Deployment web/web uses web/registry",
          "  web: Deployment web/web uses web/password",
          "Removed (secrets remove) or misspelled: fix the code using it. Created by an operator " +
            'or by hand: add it to externalSecrets ("<namespace>/<name>")'
        ].join("\n")
      );
    });

    test("created by an app of the environment, a Certificate, by hand, or optional: ok", () => {
      const { dist, secrets } = env();
      // a Secret of a chart, in another app directory
      write(path.join(dist, "chart/Secret.web.chart.k8s.yaml"), [
        { apiVersion: "v1", kind: "Secret", metadata: { name: "chart", namespace: "web" } }
      ]);
      write(path.join(dist, "web/objects.k8s.yaml"), [
        {
          apiVersion: "cert-manager.io/v1",
          kind: "Certificate",
          metadata: { name: "web", namespace: "web" },
          spec: { secretName: "web-tls" }
        },
        deployment("web", {
          imagePullSecrets: [{ name: "chart" }, { name: "operator" }],
          volumes: [{ name: "tls", secret: { secretName: "web-tls" } }]
        }),
        envFrom("web", "maybe", true)
      ]);
      expect(
        fluxApps(dist, [app("web")], { secretsDir: secrets, externalSecrets: ["web/operator"] })
      ).toEqual([{ dir: "web", hasCrds: false, usesSecrets: false }]);
    });

    test("a Secret of another namespace does not count", () => {
      const { dist, secrets } = env();
      write(path.join(dist, "web/objects.k8s.yaml"), [envFrom("web", "password")]);
      expect(() => fluxApps(dist, [app("web")], { secretsDir: secrets })).toThrow(
        "web: Deployment web/web uses web/password"
      );
    });

    test("externalSecrets are <namespace>/<name>", () => {
      const { dist, secrets } = env();
      expect(() =>
        fluxApps(dist, [app("web")], { secretsDir: secrets, externalSecrets: ["operator"] })
      ).toThrow('externalSecrets: "operator" is not "<namespace>/<name>"');
    });
  });
});

describe("secretUses", () => {
  test("every way a pod uses a Secret, at any depth, in the namespace of the object", () => {
    const container = {
      name: "c",
      env: [
        { name: "A", valueFrom: { secretKeyRef: { name: "env", key: "a" } } },
        { name: "B", valueFrom: { configMapKeyRef: { name: "not-a-secret", key: "b" } } },
        { name: "C", value: "plain" }
      ],
      envFrom: [{ secretRef: { name: "env-from" } }, { configMapRef: { name: "not-a-secret" } }]
    };
    const cronJob = {
      apiVersion: "batch/v1",
      kind: "CronJob",
      metadata: { name: "backup", namespace: "db" },
      spec: {
        jobTemplate: {
          spec: {
            template: {
              spec: {
                imagePullSecrets: [{ name: "pull" }],
                initContainers: [{ name: "init", envFrom: [{ secretRef: { name: "init" } }] }],
                containers: [container],
                volumes: [
                  { name: "v", secret: { secretName: "volume" } },
                  {
                    name: "p",
                    projected: {
                      sources: [{ secret: { name: "projected" } }, { configMap: { name: "x" } }]
                    }
                  }
                ]
              }
            }
          }
        }
      }
    };
    const serviceAccount = {
      apiVersion: "v1",
      kind: "ServiceAccount",
      metadata: { name: "sa", namespace: "db" },
      imagePullSecrets: [{ name: "sa-pull" }]
    };
    // no namespace: the default one
    const pod = {
      apiVersion: "v1",
      kind: "Pod",
      metadata: { name: "p" },
      spec: { containers: [{ name: "c", envFrom: [{ secretRef: { name: "pod" } }] }] }
    };
    expect(
      [...new Set(secretUses([cronJob, serviceAccount, pod]).map((u) => u.secret))].sort()
    ).toEqual([
      "db/env",
      "db/env-from",
      "db/init",
      "db/projected",
      "db/pull",
      "db/sa-pull",
      "db/volume",
      "default/pod"
    ]);
  });

  test("the object using it, and whether it is optional", () => {
    const pod = {
      apiVersion: "v1",
      kind: "Pod",
      metadata: { name: "p", namespace: "a" },
      spec: {
        containers: [
          {
            name: "c",
            env: [
              { name: "A", valueFrom: { secretKeyRef: { name: "s", key: "a", optional: true } } }
            ]
          }
        ],
        volumes: [{ name: "v", secret: { secretName: "t" } }]
      }
    };
    expect(secretUses([pod])).toEqual([
      { secret: "a/s", object: "Pod a/p", optional: true },
      { secret: "a/t", object: "Pod a/p", optional: false }
    ]);
  });

  test("secretsOf: the Secrets only", () => {
    expect(
      secretsOf([
        { apiVersion: "v1", kind: "Secret", metadata: { name: "s", namespace: "a" } },
        { apiVersion: "v1", kind: "ConfigMap", metadata: { name: "c", namespace: "a" } }
      ])
    ).toEqual(new Set(["a/s"]));
  });
});

describe("disablePrune", () => {
  // an app of two charts: the kinds are looked for in every chart of the scope
  function app() {
    const scope = Testing.app();
    const db = new Chart(scope, "db");
    const capi = new Chart(scope, "capi");
    return {
      scope,
      cnpg: new ApiObject(db, "cnpg", { apiVersion: "postgresql.cnpg.io/v1", kind: "Cluster" }),
      pvc: new ApiObject(db, "pvc", { apiVersion: "v1", kind: "PersistentVolumeClaim" }),
      deploy: new ApiObject(db, "deploy", { apiVersion: "apps/v1", kind: "Deployment" }),
      capi: new ApiObject(capi, "capi", { apiVersion: "cluster.x-k8s.io/v1beta2", kind: "Cluster" })
    };
  }
  const CNPG_CLUSTER = { group: "postgresql.cnpg.io", kind: "Cluster" };
  const annotations = (obj: ApiObject) => obj.toJson().metadata.annotations;

  test("the objects of the kinds (group and kind, any version) only", () => {
    const { scope, cnpg, pvc, deploy, capi } = app();
    const kinds = [CNPG_CLUSTER, { group: "", kind: "PersistentVolumeClaim" }];
    expect(disablePrune(scope, kinds)).toEqual([cnpg, pvc]);
    expect(annotations(cnpg)).toEqual({ [FLUX_PRUNE_ANNOTATION]: "disabled" });
    expect(annotations(pvc)).toEqual({ [FLUX_PRUNE_ANNOTATION]: "disabled" });
    expect(annotations(deploy)).toBeUndefined();
    // the same kind in another group
    expect(annotations(capi)).toBeUndefined();
  });

  test("the other annotations are kept", () => {
    const { scope, cnpg } = app();
    cnpg.metadata.addAnnotation("a", "b");
    disablePrune(scope, [CNPG_CLUSTER]);
    expect(annotations(cnpg)).toEqual({ a: "b", [FLUX_PRUNE_ANNOTATION]: "disabled" });
  });
});

test("PRUNE_ANNOTATION, the old name of FLUX_PRUNE_ANNOTATION", () => {
  expect(PRUNE_ANNOTATION).toBe(FLUX_PRUNE_ANNOTATION);
});

describe("forceJobs", () => {
  test("the Jobs of every chart of the scope, recreated by Flux; nothing else", () => {
    const scope = Testing.app();
    const a = new Chart(scope, "a");
    const b = new Chart(scope, "b");
    const job = new ApiObject(a, "job", { apiVersion: "batch/v1", kind: "Job" });
    const other = new ApiObject(b, "job", { apiVersion: "batch/v1", kind: "Job" });
    const cron = new ApiObject(b, "cron", { apiVersion: "batch/v1", kind: "CronJob" });
    // a custom resource named Job, of another group
    const custom = new ApiObject(b, "custom", { apiVersion: "example.com/v1", kind: "Job" });

    expect(forceJobs(scope)).toEqual([job, other]);
    expect(job.toJson().metadata.annotations).toEqual({ [FLUX_FORCE_ANNOTATION]: "enabled" });
    expect(cron.toJson().metadata.annotations).toBeUndefined();
    expect(custom.toJson().metadata.annotations).toBeUndefined();
  });
});
