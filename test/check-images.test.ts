import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import { checkImage, distImages, findImages, parseImageRef } from "../src/check-images";

describe("parseImageRef", () => {
  test.each([
    ["nginx", "registry-1.docker.io", "library/nginx", "latest"],
    [
      "victoriametrics/vlagent:v1.53.0",
      "registry-1.docker.io",
      "victoriametrics/vlagent",
      "v1.53.0"
    ],
    [
      "docker.io/victoriametrics/vlagent:v1",
      "registry-1.docker.io",
      "victoriametrics/vlagent",
      "v1"
    ],
    ["ghcr.io/fluxcd/source-controller:v1.9.5", "ghcr.io", "fluxcd/source-controller", "v1.9.5"],
    ["localhost:5000/app:1", "localhost:5000", "app", "1"],
    ["quay.io/cilium/cilium:v1.20.2@sha256:abc", "quay.io", "cilium/cilium", "sha256:abc"],
    [
      "quay.io/jetstack/cert-manager-webhook@sha256:abc",
      "quay.io",
      "jetstack/cert-manager-webhook",
      "sha256:abc"
    ]
  ])("%s", (image, registry, repository, reference) => {
    expect(parseImageRef(image)).toEqual({ registry, repository, reference });
  });
});

describe("findImages", () => {
  test("container images and { repository, tag } of custom resources", () => {
    const deployment = {
      kind: "Deployment",
      spec: {
        template: {
          spec: { containers: [{ name: "a", image: "a:1" }], initContainers: [{ image: "b:2" }] }
        }
      }
    };
    const vlsingle = {
      kind: "VLSingle",
      spec: { image: { repository: "victoriametrics/victoria-logs", tag: "v1.53.0" } }
    };
    expect([...findImages([deployment, vlsingle])].sort()).toEqual([
      "a:1",
      "b:2",
      "victoriametrics/victoria-logs:v1.53.0"
    ]);
  });

  test("{ repository } without tag: the operator's default, not checked", () => {
    expect([...findImages({ spec: { image: { repository: "x" } } })]).toEqual([]);
  });
});

test("distImages: the images of the manifests, CRDs excepted", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "images-test-"));
  fs.mkdirSync(path.join(dir, "app"));
  fs.mkdirSync(path.join(dir, "app-crds"));
  fs.writeFileSync(
    path.join(dir, "app", "Deployment.web.k8s.yaml"),
    "kind: Deployment\nspec: { template: { spec: { containers: [{ image: nginx:1.27 }] } } }\n"
  );
  fs.writeFileSync(
    path.join(dir, "app-crds", "CustomResourceDefinition.x.k8s.yaml"),
    "kind: CustomResourceDefinition\nspec: { image: not-an-image }\n"
  );
  expect(distImages(dir)).toEqual(["nginx:1.27"]);
});

describe("checkImage", () => {
  const response = (status: number, headers: Record<string, string> = {}, body?: object) =>
    new Response(body ? JSON.stringify(body) : null, { status, headers });

  // A registry asking for an anonymous token, then knowing only `repo:v1`
  function registry(): { fetchFn: typeof fetch; calls: string[] } {
    const calls: string[] = [];
    const fetchFn = (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push(url);
      if (url.startsWith("https://auth.example/token")) {
        return response(200, {}, { token: "t" });
      }
      const auth = (init?.headers as Record<string, string>)?.Authorization;
      if (!auth) {
        return response(401, {
          "www-authenticate": 'Bearer realm="https://auth.example/token",service="registry.example"'
        });
      }
      return response(url.endsWith("/v2/repo/manifests/v1") ? 200 : 404);
    }) as typeof fetch;
    return { fetchFn, calls };
  }

  test("existing image: anonymous token, then HEAD of the manifest", async () => {
    const { fetchFn, calls } = registry();
    expect(await checkImage("registry.example/repo:v1", fetchFn)).toBeUndefined();
    expect(calls[1]).toBe(
      "https://auth.example/token?service=registry.example&scope=repository%3Arepo%3Apull"
    );
  });

  test("missing tag", async () => {
    const { fetchFn } = registry();
    expect(await checkImage("registry.example/repo:v2", fetchFn)).toBe(
      "registry.example/repo:v2: not found in registry.example (or private)"
    );
  });

  test("unreachable registry", async () => {
    const fetchFn = (async () => {
      throw new Error("getaddrinfo ENOTFOUND");
    }) as typeof fetch;
    expect(await checkImage("registry.example/repo:v1", fetchFn)).toMatch(/cannot reach/);
  });
});
