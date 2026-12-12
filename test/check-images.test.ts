import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
  bearerChallenge,
  checkImage,
  distImages,
  dockerAuths,
  findImages,
  parseImageRef
} from "../src/check-images";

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
      "registry.example/repo:v2: not found in registry.example, or private: credentials in the Docker config"
    );
  });

  test("unreachable registry", async () => {
    const fetchFn = (async () => {
      throw new Error("getaddrinfo ENOTFOUND");
    }) as typeof fetch;
    expect(await checkImage("registry.example/repo:v1", fetchFn)).toMatch(/cannot reach/);
  });

  test("a registry that does not answer: every request with a timeout", async () => {
    const signals: (AbortSignal | null | undefined)[] = [];
    const fetchFn = (async (_input: string | URL, init?: RequestInit) => {
      signals.push(init?.signal);
      throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
    }) as typeof fetch;
    expect(await checkImage("registry.example/repo:v1", fetchFn)).toBe(
      "registry.example/repo:v1: registry.example did not answer within 30 s"
    );
    expect(signals).toHaveLength(1);
    expect(signals[0]).toBeInstanceOf(AbortSignal);
  });

  test("the token request has a timeout too", async () => {
    const signals: (AbortSignal | null | undefined)[] = [];
    const { fetchFn } = registry();
    const spy = (async (input: string | URL, init?: RequestInit) => {
      signals.push(init?.signal);
      return fetchFn(input, init);
    }) as typeof fetch;
    await checkImage("registry.example/repo:v1", spy);
    // HEAD, the token, HEAD with it, GET (no Docker-Content-Digest)
    expect(signals).toHaveLength(4);
    signals.forEach((s) => expect(s).toBeInstanceOf(AbortSignal));
  });
});

describe("private registries", () => {
  const response = (status: number, headers: Record<string, string> = {}, body?: object) =>
    new Response(body ? JSON.stringify(body) : null, { status, headers });
  const basic = Buffer.from("bot:secret").toString("base64");

  // Gitea: two challenges, a token only with the credentials, `private:v1` only
  const fetchFn = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const auth = (init?.headers as Record<string, string> | undefined)?.Authorization;
    if (url.startsWith("https://git.example/v2/token")) {
      return auth === `Basic ${basic}` ? response(200, {}, { token: "t" }) : response(401);
    }
    if (auth !== "Bearer t") {
      return response(401, {
        "www-authenticate":
          'Bearer realm="https://git.example/v2/token",service="container_registry",scope="*", Basic realm="Gitea Container Registry"'
      });
    }
    return response(url.endsWith("/v2/org/private/manifests/v1") ? 200 : 404);
  }) as typeof fetch;

  test("the Bearer challenge, not the realm of the Basic one", () => {
    expect(
      bearerChallenge(
        'Bearer realm="https://git.example/v2/token",service="container_registry",scope="*", Basic realm="Gitea Container Registry"'
      )
    ).toEqual({ realm: "https://git.example/v2/token", service: "container_registry", scope: "*" });
    expect(bearerChallenge('Basic realm="x"')).toBeUndefined();
  });

  test("a private image, with the credentials of its registry", async () => {
    expect(await checkImage("git.example/org/private:v1", fetchFn, { "git.example": basic })).toBe(
      undefined
    );
    expect(await checkImage("git.example/org/private:v2", fetchFn, { "git.example": basic })).toBe(
      "git.example/org/private:v2: not found in git.example"
    );
  });

  test("without credentials: not found, or private", async () => {
    expect(await checkImage("git.example/org/private:v1", fetchFn)).toMatch(/or private/);
  });

  test("dockerAuths: the auths of the Docker config, by registry host", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "docker-test-"));
    fs.writeFileSync(
      path.join(dir, "config.json"),
      JSON.stringify({
        auths: {
          "git.example": { auth: basic },
          "https://index.docker.io/v1/": { username: "u", password: "p" },
          "ghcr.io": {}
        }
      })
    );
    expect(dockerAuths(dir)).toEqual({
      "git.example": basic,
      "registry-1.docker.io": Buffer.from("u:p").toString("base64")
    });
    expect(dockerAuths(path.join(dir, "missing"))).toEqual({});
  });
});
