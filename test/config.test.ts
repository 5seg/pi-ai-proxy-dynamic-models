import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  DEFAULT_TTL_MS,
  loadPluginConfig,
  parseTtlMs,
  resolveAgentDir,
} from "../src/config";

const directories: string[] = [];

function fixture(modelsJson: unknown): string {
  const dir = mkdtempSync(join(tmpdir(), "pi-ai-proxy-dynamic-models-"));
  directories.push(dir);
  writeFileSync(join(dir, "models.json"), JSON.stringify(modelsJson), "utf8");
  return dir;
}

afterEach(() => {
  while (directories.length > 0) {
    const dir = directories.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

const modelsJson = {
  providers: {
    "ai-proxy": {
      name: "AI Proxy",
      baseUrl: "https://router.example/v1/",
      api: "openai-completions",
      apiKey: "$AI_PROXY_TOKEN",
      headers: { "X-Test": "yes", ignored: 3 },
      compat: {
        supportsDeveloperRole: true,
        sendSessionAffinityHeaders: false,
      },
      models: [
        {
          id: "model-a",
          name: "Model A",
          reasoning: true,
          contextWindow: 200000,
          maxTokens: 32000,
          input: ["text", "image"],
          cost: { input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1.2 },
          compat: { maxTokensField: "max_tokens" },
        },
        { id: "no-type-is-chat" },
        { id: "image-model", type: "image" },
        { name: "missing-id" },
      ],
    },
    custom: {
      baseUrl: "https://custom.example/v1",
      api: "openai-completions",
      models: [],
    },
  },
};

describe("loadPluginConfig", () => {
  it("inherits baseUrl, api and apiKey without expanding secrets", () => {
    const cfg = loadPluginConfig({ agentDir: fixture(modelsJson), env: {} });

    expect(cfg.providerId).toBe("ai-proxy");
    expect(cfg.name).toBe("AI Proxy");
    expect(cfg.baseUrl).toBe("https://router.example/v1");
    expect(cfg.api).toBe("openai-completions");
    expect(cfg.apiKey).toBe("$AI_PROXY_TOKEN");
    expect(cfg.headers).toEqual({ "X-Test": "yes" });
    expect(cfg.ttlMs).toBe(DEFAULT_TTL_MS);
  });

  it("merges provider compat and static model compat", () => {
    const cfg = loadPluginConfig({ agentDir: fixture(modelsJson), env: {} });

    expect(cfg.compat).toMatchObject({
      supportsDeveloperRole: true,
      sendSessionAffinityHeaders: false,
      sessionAffinityFormat: "openai-nosession",
    });
    expect(cfg.staticModels).toHaveLength(2);
    expect(cfg.staticModels[0]?.compat).toMatchObject({
      supportsDeveloperRole: true,
      sendSessionAffinityHeaders: false,
      sessionAffinityFormat: "openai-nosession",
      maxTokensField: "max_tokens",
    });
    expect(cfg.staticModels[1]?.contextWindow).toBe(128000);
    expect(cfg.staticModels[1]?.maxTokens).toBe(16384);
  });

  it("applies provider id, baseUrl and TTL environment overrides", () => {
    const cfg = loadPluginConfig({
      agentDir: fixture(modelsJson),
      env: {
        AI_PROXY_PROVIDER_ID: "custom",
        AI_PROXY_BASE_URL: "https://override.example/v1///",
        AI_PROXY_MODELS_TTL_MS: "1500",
      },
    });

    expect(cfg.providerId).toBe("custom");
    expect(cfg.baseUrl).toBe("https://override.example/v1");
    expect(cfg.ttlMs).toBe(1500);
    // No models.json apiKey for "custom": the extension must not borrow it.
    expect(cfg.apiKey).toBeUndefined();
  });

  it("fails with a clear message when the provider is missing", () => {
    expect(() =>
      loadPluginConfig({
        agentDir: fixture(modelsJson),
        env: { AI_PROXY_PROVIDER_ID: "does-not-exist" },
      }),
    ).toThrow("providers.does-not-exist");
  });

  it("fails when models.json is absent", () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-ai-proxy-dynamic-models-"));
    directories.push(dir);
    expect(() => loadPluginConfig({ agentDir: dir, env: {} })).toThrow(
      "models.json を読み込めません",
    );
  });
});

describe("parseTtlMs", () => {
  it("accepts zero and positive values, otherwise uses the default", () => {
    expect(parseTtlMs(undefined)).toBe(DEFAULT_TTL_MS);
    expect(parseTtlMs("")).toBe(DEFAULT_TTL_MS);
    expect(parseTtlMs("0")).toBe(0);
    expect(parseTtlMs("9000")).toBe(9000);
    expect(parseTtlMs("-1")).toBe(DEFAULT_TTL_MS);
    expect(parseTtlMs("abc")).toBe(DEFAULT_TTL_MS);
  });
});

describe("resolveAgentDir", () => {
  it("honors PI_CODING_AGENT_DIR", () => {
    expect(resolveAgentDir({ PI_CODING_AGENT_DIR: "/tmp/agent" })).toBe(
      "/tmp/agent",
    );
  });
});
