# 4. An app in TypeScript (20 min)

## The app

```bash
mise new hello
```

```
No vendored chart "hello" (HELLO_CHART_DIR): plain Kubernetes resources
Created src/charts/hello.ts
Added NAMESPACES.hello to src/config.ts
Added hello to APPS of src/main.ts
```

`git diff` shows what `new` added:

- `hello: "hello"` in `NAMESPACES` (`config.ts`): the app `namespaces` creates it, at the level
  `restricted`;
- an entry of `APPS` (`main.ts`):
  `{ dir: "hello", name: "hello", build: (app, name) => new Hello(app, name) }`.

Open `cdk8s/src/charts/hello.ts`: a `KubeDeployment` (a non-root nginx) and a `KubeService`,
meeting the level `restricted` already. In the editor, hover the objects and type `spec.`:
**the whole Kubernetes 1.37 API is typed and completed**.

```bash
mise synth
git status
```

New files:

- `cdk8s-dist/prod/hello/Deployment.hello.k8s.yaml` and `Service.hello.k8s.yaml`;
- `cdk8s-dist/prod/namespaces/Namespace.hello.k8s.yaml`;
- `cdk8s-dist/prod/fluxcd-git/Kustomization.hello.k8s.yaml`: its Kustomization, after
  `namespaces`.

## What the CI catches (exercises, 10 min)

Commit the app first, without pushing: each exercise starts from this commit.

```bash
git add -A && git commit -m "feat(hello): the app"
```

Make each mistake, see it fail, then go back to the commit, the code and `cdk8s-dist/` together:

```bash
git restore --staged --worktree .
```

**a. A typo.** In `hello.ts`, `replica: 1` instead of `replicas: 1`, then `mise synth`:

```
src/charts/hello.ts(16,9): error TS2561: Object literal may only specify known properties,
but 'replica' does not exist in type 'DeploymentSpec'. Did you mean to write 'replicas'?
```

In YAML, the key would have been silently ignored.

**b. A Pod Security violation.** Delete the line `capabilities: { drop: ["ALL"] }`, then
`mise synth && git add -A && mise ci`:

```
FAIL test/clusters.test.ts
  ● prod › every pod meets the Pod Security level of its namespace
    + Array [
    +   "hello/Deployment/hello (restricted): hello: capabilities drop != ALL",
    + ]
ERROR: CI failed: test (...)
```

The test checks the rendered manifests against the level of their namespace, **before** the
admission of the cluster rejects the pods.

**c. No synth.** Set `replicas` to `2` **without** `mise synth`, then `git add -A && mise ci`:

```
=== check-synth: cdk8s-gitops check-synth
ERROR: ../cdk8s-dist is out of date: synth, then stage (git add) and commit the result.
```

`cdk8s-dist/` is always the render of the code: the promise of module 1 holds.

**d. A missing namespace.** In the `KubeService`, `metadata: { name: id }` without `namespace`,
then `mise synth && git add -A && mise ci`:

```
=== check-namespaces: cdk8s-gitops check-namespaces
cdk8s-dist/prod/hello/Service.hello.k8s.yaml: Service hello has no metadata.namespace
```

Flux would apply it in the namespace of its Kustomization, not in `hello`: the synth passes, the
check fails. It knows which kinds are namespaced, from the Kubernetes API and the CRDs of the
project.

## Deploy

Back to the commit, set `replicas: 2`, then:

```bash
mise synth && git add -A && mise ci
git commit -m "feat(hello): two replicas" && git push
flux reconcile source git fluxcd-config
flux get kustomizations              # hello: Ready
kubectl -n hello get pods
kubectl -n hello port-forward svc/hello 8080:80     # http://localhost:8080
```

## Going further (if time allows)

Serve your own page: a `KubeConfigMap` with an `index.html`, mounted on
`/usr/share/nginx/html`.

```ts
new k8s.KubeConfigMap(this, "html", {
  metadata: { name: `${id}-html`, namespace },
  data: { "index.html": "<h1>Deployed by Flux, from TypeScript</h1>" }
});
// in spec.template.spec:  volumes: [{ name: "html", configMap: { name: `${id}-html` } }]
// in the container:       volumeMounts: [{ name: "html", mountPath: "/usr/share/nginx/html" }]
```

Read the diff of `cdk8s-dist/` before committing: it is what a pull request review reads.

And it is code: a function `webApp(scope, name, html)` can create these three objects for ten
apps, with the same conventions everywhere.

Next: [5. A Helm chart](05-helm.md).
