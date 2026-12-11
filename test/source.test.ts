import { afterEach, describe, expect, it, vi } from "vitest";
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DynamicModelSource } from "../src/source";
import { DEFAULT_COMPAT } from "../src/normalize";
import type {
  ChatModel,
  FetchLike,
  ModelCompat,
  PluginConfig,
  RefreshContextLike,
} from "../src/types";

const directories: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "pi-ai-proxy-source-"));
  directories.push(dir);
  return dir;
}

afterEach(() => {
  while (directories.length > 0) {
    const dir = directories.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

const staticModel: ChatModel = {
  id: "static-model",
  name: "Static Model",
  reasoning: false,
  input: ["text"],
  cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
  contextWindow: 100_000,
  maxTokens: 8_000,
  compat: DEFAULT_COMPAT,
};

function makeConfig(overrides: Partial<PluginConfig> = {}): PluginConfig {
  return {
    providerId: "ai-proxy",
    name: "AI Proxy",
    baseUrl: "https://router.example/v1",
    api: "openai-completions" as PluginConfig["api"],
    apiKey: "literal-key",
    compat: DEFAULT_COMPAT,
    staticModels: [staticModel],
    ttlMs: 10 * 60 * 1000,
    agentDir: tempDir(),
    ...overrides,
  };
}

function context(
  overrides: Partial<RefreshContextLike> = {},
): RefreshContextLike {
  return {
    allowNetwork: true,
    signal: new AbortController().signal,
    ...overrides,
  };
}

function response(payload: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
  } as Response;
}

function catalog(ids: string[]): unknown {
  return {
    object: "list",
    data: ids.map((id) => ({
      id,
      name: id,
      limit: { context: 200_000, output: 32_000 },
      modalities: { input: ["text"] },
      capabilities: { reasoning: false },
      cost: { text: { input: { price: 1 }, output: { price: 2 } } },
    })),
  };
}

describe("DynamicModelSource", () => {
  it("fetches with the resolved credential and exposes the new catalog", async () => {
    let captured: RequestInit | undefined;
    const fetchImpl = vi.fn(async (_input: unknown, init?: RequestInit) => {
      captured = init;
      return response(catalog(["a", "b"]));
    });

    const source = new DynamicModelSource(makeConfig(), {
      fetchImpl: fetchImpl as unknown as FetchLike,
      cachePath: null,
    });

    expect(source.modelsForRegistration()).toEqual([staticModel]);
    const models = await source.refresh(
      context({ credential: { type: "api_key", key: "runtime-key" } }),
    );

    expect(models.map((model) => model.id)).toEqual(["a", "b"]);
    expect((captured?.headers as Record<string, string>).Authorization).toBe(
      "Bearer runtime-key",
    );
    expect(source.statusSnapshot()).toMatchObject({
      count: 2,
      source: "network",
    });
  });

  it("preserves custom provider compat on network models", async () => {
    const compat = {
      ...DEFAULT_COMPAT,
      supportsDeveloperRole: true,
      customFlag: "kept",
    } as unknown as ModelCompat;
    const source = new DynamicModelSource(makeConfig({ compat }), {
      fetchImpl: (async () => response(catalog(["a"]))) as FetchLike,
      cachePath: null,
    });

    const models = await source.refresh(context());

    expect(models[0]?.compat).toMatchObject({
      supportsDeveloperRole: true,
      sendSessionAffinityHeaders: true,
      sessionAffinityFormat: "openai-nosession",
      customFlag: "kept",
    });
  });

  it("preserves custom provider compat when loading the disk cache", () => {
    const agentDir = tempDir();
    const compat = {
      ...DEFAULT_COMPAT,
      supportsDeveloperRole: true,
      customFlag: "from-config",
    } as unknown as ModelCompat;
    const config = makeConfig({ agentDir, compat });
    const cacheDir = join(agentDir, "cache");
    mkdirSync(cacheDir, { recursive: true });
    writeFileSync(
      join(cacheDir, "ai-proxy-dynamic-models-ai-proxy.json"),
      JSON.stringify({
        version: 1,
        providerId: config.providerId,
        baseUrl: config.baseUrl,
        fetchedAt: Date.now(),
        models: [
          {
            ...staticModel,
            id: "cached",
            compat: {
              supportsDeveloperRole: false,
              sessionAffinityFormat: "raw-format",
            },
          },
        ],
      }),
    );

    const source = new DynamicModelSource(config, {
      fetchImpl: (async () => {
        throw new Error("offline");
      }) as FetchLike,
    });

    expect(source.modelsForRegistration()[0]?.compat).toMatchObject({
      supportsDeveloperRole: false,
      sendSessionAffinityHeaders: true,
      sessionAffinityFormat: "raw-format",
      customFlag: "from-config",
    });
  });

  it("fills discovery defaults from static metadata but keeps catalog values", async () => {
    const staticFallback: ChatModel = {
      ...staticModel,
      id: "hybrid",
      name: "Static Hybrid",
      reasoning: true,
      input: ["text", "image"],
      cost: { input: 3, output: 4, cacheRead: 5, cacheWrite: 6 },
      contextWindow: 64_000,
      maxTokens: 8_192,
    };
    const staticReal: ChatModel = {
      ...staticModel,
      id: "hybrid-real",
      name: "Static Real",
      reasoning: false,
      input: ["text"],
      cost: { input: 99, output: 99, cacheRead: 99, cacheWrite: 99 },
      contextWindow: 1_000,
      maxTokens: 1_000,
    };
    const source = new DynamicModelSource(
      makeConfig({ staticModels: [staticFallback, staticReal] }),
      {
        fetchImpl: (async () =>
          response({
            data: [
              { id: "hybrid" },
              {
                id: "hybrid-real",
                name: "Catalog Name",
                limit: { context: 256_000, output: 40_000 },
                modalities: { input: ["text", "image"] },
                capabilities: { reasoning: { supported: true } },
                cost: { text: { input: { price: 9 }, output: { price: 10 } } },
              },
            ],
          })) as FetchLike,
        cachePath: null,
      },
    );

    const models = await source.refresh(context());
    const fallback = models.find((model) => model.id === "hybrid");
    const real = models.find((model) => model.id === "hybrid-real");

    expect(fallback).toMatchObject({
      name: "Static Hybrid",
      reasoning: true,
      input: ["text", "image"],
      cost: { input: 3, output: 4, cacheRead: 5, cacheWrite: 6 },
      contextWindow: 64_000,
      maxTokens: 8_192,
    });
    expect(real).toMatchObject({
      name: "Catalog Name",
      reasoning: true,
      input: ["text", "image"],
      cost: { input: 9, output: 10, cacheRead: 0, cacheWrite: 0 },
      contextWindow: 256_000,
      maxTokens: 40_000,
    });
  });

  it("uses the TTL cache and lets force bypass it", async () => {
    let now = 1_000;
    const fetchImpl = vi.fn(async () => response(catalog(["a"])));
    const source = new DynamicModelSource(makeConfig(), {
      fetchImpl: fetchImpl as unknown as FetchLike,
      cachePath: null,
      now: () => now,
    });

    await source.refresh(context({ force: true }));
    now = 2_000;
    await source.refresh(context());

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(source.statusSnapshot()).toMatchObject({
      count: 1,
      source: "cache",
      fetchedAt: 1_000,
    });

    await source.refresh(context({ force: true }));
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("keeps the previous catalog when a later fetch fails", async () => {
    let now = 1_000;
    let fail = false;
    const fetchImpl = vi.fn(async () => {
      if (fail) throw new Error("network down");
      return response(catalog(["a", "b"]));
    });
    const source = new DynamicModelSource(makeConfig(), {
      fetchImpl: fetchImpl as unknown as FetchLike,
      cachePath: null,
      now: () => now,
    });

    await source.refresh(context());
    now = 1_000_000;
    fail = true;

    const models = await source.refresh(context());

    expect(models.map((model) => model.id)).toEqual(["a", "b"]);
    expect(source.statusSnapshot()).toMatchObject({
      count: 2,
      source: "network",
      error: "network down",
    });
  });

  it("falls back to models.json static models on the first failure", async () => {
    const fetchImpl = vi.fn(async () => {
      throw new Error("boom");
    });
    const source = new DynamicModelSource(makeConfig(), {
      fetchImpl: fetchImpl as unknown as FetchLike,
      cachePath: null,
    });

    const models = await source.refresh(context());

    expect(models).toEqual([staticModel]);
    expect(source.statusSnapshot()).toMatchObject({
      count: 1,
      source: "static",
      error: "boom",
    });
  });

  it("never overwrites a non-empty catalog with an empty response", async () => {
    let empty = false;
    const fetchImpl = vi.fn(async () =>
      response(empty ? { data: [] } : catalog(["a", "b"])),
    );
    const source = new DynamicModelSource(makeConfig(), {
      fetchImpl: fetchImpl as unknown as FetchLike,
      cachePath: null,
    });

    await source.refresh(context());
    empty = true;
    const models = await source.refresh(context({ force: true }));

    expect(models.map((model) => model.id)).toEqual(["a", "b"]);
    expect(source.statusSnapshot().error).toContain("モデルがありません");
  });

  it("does not touch the network when allowNetwork is false", async () => {
    const fetchImpl = vi.fn(async () => response(catalog(["a"])));
    const source = new DynamicModelSource(makeConfig(), {
      fetchImpl: fetchImpl as unknown as FetchLike,
      cachePath: null,
    });

    const models = await source.refresh(context({ allowNetwork: false }));

    expect(models).toEqual([staticModel]);
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(source.statusSnapshot().source).toBe("static");
  });

  it("resolves a $VAR key without a pi credential", async () => {
    const envName = "AI_PROXY_TEST_KEY_7391";
    process.env[envName] = "env-key";
    try {
      let captured: RequestInit | undefined;
      const fetchImpl = vi.fn(async (_input: unknown, init?: RequestInit) => {
        captured = init;
        return response(catalog(["a"]));
      });
      const source = new DynamicModelSource(
        makeConfig({ apiKey: `$${envName}` }),
        {
          fetchImpl: fetchImpl as unknown as FetchLike,
          cachePath: null,
        },
      );

      await source.refresh(context());

      expect((captured?.headers as Record<string, string>).Authorization).toBe(
        "Bearer env-key",
      );
    } finally {
      delete process.env[envName];
    }
  });

  it("does not execute a !command key without a pi credential", async () => {
    const fetchImpl = vi.fn(async () => response(catalog(["a"])));
    const source = new DynamicModelSource(
      makeConfig({ apiKey: "!echo should-not-run" }),
      {
        fetchImpl: fetchImpl as unknown as FetchLike,
        cachePath: null,
      },
    );

    const models = await source.refresh(context());

    expect(fetchImpl).not.toHaveBeenCalled();
    expect(models).toEqual([staticModel]);
    expect(source.statusSnapshot().error).toContain("!command");
  });

  it("persists the last catalog to disk and reuses it offline", async () => {
    const agentDir = tempDir();
    const config = makeConfig({ agentDir });
    const online = new DynamicModelSource(config, {
      fetchImpl: (async () => response(catalog(["a", "b"]))) as FetchLike,
    });

    await online.refresh(context());

    const cachePath = join(
      agentDir,
      "cache",
      "ai-proxy-dynamic-models-ai-proxy.json",
    );
    const cacheText = readFileSync(cachePath, "utf8");
    expect(cacheText).toContain('"a"');
    expect(cacheText).not.toContain("literal-key");

    const offline = new DynamicModelSource(config, {
      fetchImpl: (async () => {
        throw new Error("offline");
      }) as FetchLike,
    });

    expect(offline.statusSnapshot()).toMatchObject({
      count: 2,
      source: "cache",
    });
    const models = await offline.refresh(context({ allowNetwork: false }));
    expect(models.map((model) => model.id)).toEqual(["a", "b"]);
  });

  it("ignores a disk cache created for a different baseUrl", async () => {
    const agentDir = tempDir();
    const config = makeConfig({ agentDir });
    const sourceA = new DynamicModelSource(config, {
      fetchImpl: (async () => response(catalog(["a"]))) as FetchLike,
    });
    await sourceA.refresh(context());

    const sourceB = new DynamicModelSource(
      makeConfig({ agentDir, baseUrl: "https://other.example/v1" }),
      {
        fetchImpl: (async () => {
          throw new Error("offline");
        }) as FetchLike,
      },
    );

    expect(sourceB.modelsForRegistration()).toEqual([staticModel]);
    const models = await sourceB.refresh(context());
    expect(models).toEqual([staticModel]);
    expect(sourceB.statusSnapshot().source).toBe("static");
  });
});
