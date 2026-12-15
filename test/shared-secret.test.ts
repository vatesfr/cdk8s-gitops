import { Testing } from "cdk8s";
import { Chart } from "../src/app";
import { dockerConfigJson, RegistryPullSecret, SharedSecret } from "../src/shared-secret";

describe("SharedSecret", () => {
  test("one identical Secret per namespace, duplicates ignored", () => {
    const chart = new Chart(Testing.app(), "chart");
    const shared = new SharedSecret(chart, "token", {
      name: "token",
      namespaces: ["a", "b", "a"],
      stringData: { token: "x" }
    });

    const secrets = Testing.synth(chart);
    expect(secrets.map((s) => s.metadata.namespace)).toEqual(["a", "b"]);
    // its objects, for a patch
    expect(shared.secrets.map((s) => s.metadata.namespace)).toEqual(["a", "b"]);
    for (const s of secrets) {
      expect(s).toMatchObject({
        apiVersion: "v1",
        kind: "Secret",
        metadata: { name: "token" },
        stringData: { token: "x" }
      });
    }
  });
});

describe("dockerConfigJson", () => {
  test("auth is base64(username:password), one entry per registry", () => {
    const json = JSON.parse(
      dockerConfigJson([
        { registry: "ghcr.io", username: "bot", password: "tok" },
        { registry: "registry.example.com", username: "u", password: "p" }
      ])
    );
    expect(json.auths["ghcr.io"]).toEqual({
      username: "bot",
      password: "tok",
      auth: "Ym90OnRvaw=="
    });
    expect(Object.keys(json.auths)).toEqual(["ghcr.io", "registry.example.com"]);
  });
});

describe("RegistryPullSecret", () => {
  test("kubernetes.io/dockerconfigjson Secret in each namespace", () => {
    const chart = new Chart(Testing.app(), "chart");
    new RegistryPullSecret(chart, "pull", {
      name: "pull",
      namespaces: ["a", "b"],
      credentials: [{ registry: "ghcr.io", username: "bot", password: "tok" }]
    });

    const secrets = Testing.synth(chart);
    expect(secrets).toHaveLength(2);
    expect(secrets[0].type).toBe("kubernetes.io/dockerconfigjson");
    expect(JSON.parse(secrets[0].stringData[".dockerconfigjson"]).auths["ghcr.io"].username).toBe(
      "bot"
    );
  });
});
