import { describe, expect, it, vi } from "vitest";
import {
  buildModelsUrl,
  fetchCatalog,
  mapCatalogItem,
  mapCatalogResponse,
} from "../src/catalog";
import { DEFAULT_COMPAT, DEFAULT_CONTEXT_WINDOW, DEFAULT_MAX_TOKENS } from "../src/normalize";

const actualCatalog = {
  object: "list",
  data: [
    {
      id: "deepseek-v4.1-flash",
      name: "DeepSeek V4.1 Flash 1017",
      type: "chat",
      capabilities: {
        reasoning: { supported: true, effort: ["low", "high"] },
        vision: true,
      },
      cost: {
        text: {
          input: { price: 0.15, cache: { read: 0.003 } },
          output: { price: 0.6 },
        },
      },
      limit: { context: 1_000_000, output: 384_000 },
      modalities: {
        input: ["text", "image/jpeg", "image/png"],
        output: ["text"],
      },
    },
    {
      id: "text-only",
      context_length: "128000",
      max_output_tokens: "8192",
      input: ["text"],
      capabilities: { reasoning: true },
      pricing: {
        prompt: "0.1",
        completion: 0.2,
        input_cache_read: 0.01,
        input_cache_write: 0.02,
      },
    },
    { id: "minimal" },
    { name: "no-id" },
    null,
    { id: "dup", name: "first" },
    { id: "dup", name: "second" },
  ],
};

describe("mapCatalogResponse", () => {
  it("maps the real ai-proxy/OpenCode catalog shape", () => {
    const { models, received } = mapCatalogResponse(actualCatalog);

    expect(received).toBe(7);
    expect(models.map((model) => model.id)).toEqual([
      "deepseek-v4.1-flash",
      "text-only",
      "minimal",
      "dup",
    ]);
    expect(models[3]?.name).toBe("first");
  });

  it("maps reasoning effort levels into thinkingLevelMap", () => {
    const { models } = mapCatalogResponse({
      data: [
        {
          id: "deepseek-v4.1-flash",
          type: "chat",
          capabilities: {
            reasoning: { supported: true, effort: ["low", "high", "max"] },
          },
        },
        {
          id: "gpt-6-luna",
          type: "chat",
          capabilities: {
            reasoning: {
              supported: true,
              effort: ["none", "low", "medium", "high", "xhigh", "max"],
            },
          },
        },
        {
          id: "mimo-v2.6-pro",
          type: "chat",
          capabilities: { reasoning: { supported: true } },
        },
      ],
    });
    expect(models[0]?.thinkingLevelMap).toEqual({
      off: null,
      minimal: null,
      low: "low",
      medium: null,
      high: "high",
      xhigh: null,
      max: "max",
    });
    expect(models[1]?.thinkingLevelMap).toEqual({
      off: "none",
      minimal: null,
      low: "low",
      medium: "medium",
      high: "high",
      xhigh: "xhigh",
      max: "max",
    });
    expect(models[2]?.thinkingLevelMap).toBeUndefined();
  });

  it("excludes non-chat catalog entries (embedding / decision)", () => {
    const { models, received } = mapCatalogResponse({
      data: [
        { id: "chat-model", type: "chat" },
        { id: "text-embedding-3-small", type: "embedding" },
        { id: "jev-1.14", type: "decision" },
        { id: "untyped-model" },
      ],
    });
    expect(received).toBe(4);
    expect(models.map((model) => model.id)).toEqual([
      "chat-model",
      "untyped-model",
    ]);
  });

  it("maps context, output limit, reasoning, vision and pricing", () => {
    const [deepseek, textOnly, minimal] = mapCatalogResponse(actualCatalog).models;

    expect(deepseek).toMatchObject({
      id: "deepseek-v4.1-flash",
      name: "DeepSeek V4.1 Flash 1017",
      reasoning: true,
      input: ["text", "image"],
      contextWindow: 1_000_000,
      maxTokens: 384_000,
      cost: { input: 0.15, output: 0.6, cacheRead: 0.003, cacheWrite: 0 },
    });
    expect(deepseek?.compat).toMatchObject(DEFAULT_COMPAT);

    expect(textOnly).toMatchObject({
      reasoning: true,
      input: ["text"],
      contextWindow: 128_000,
      maxTokens: 8192,
      cost: { input: 0.1, output: 0.2, cacheRead: 0.01, cacheWrite: 0.02 },
    });

    expect(minimal).toMatchObject({
      name: "minimal",
      reasoning: false,
      input: ["text"],
      contextWindow: DEFAULT_CONTEXT_WINDOW,
      maxTokens: DEFAULT_MAX_TOKENS,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    });
  });

  it("keeps models.json compat and lets an item override only its keys", () => {
    const providerCompat = {
      ...DEFAULT_COMPAT,
      supportsDeveloperRole: true,
      sendSessionAffinityHeaders: false,
    };
    const model = mapCatalogItem(
      {
        id: "compat",
        compat: { supportsDeveloperRole: false, maxTokensField: "max_tokens" },
      },
      providerCompat,
    );

    expect(model?.compat).toMatchObject({
      supportsDeveloperRole: false,
      sendSessionAffinityHeaders: false,
      sessionAffinityFormat: "openai-nosession",
      maxTokensField: "max_tokens",
    });
  });

  it("accepts a bare array and a models array", () => {
    expect(mapCatalogResponse([{ id: "a" }]).models).toHaveLength(1);
    expect(mapCatalogResponse({ models: [{ id: "b" }] }).models[0]?.id).toBe("b");
  });

  it("is defensive about wrong types", () => {
    const { models } = mapCatalogResponse({
      data: [
        {
          id: "  weird  ",
          name: 42,
          context_length: -1,
          max_tokens: "not-a-number",
          reasoning: "yes",
          pricing: { prompt: "nope" },
          modalities: { input: 7 },
        },
      ],
    });

    expect(models[0]).toMatchObject({
      id: "weird",
      name: "weird",
      reasoning: false,
      input: ["text"],
      contextWindow: DEFAULT_CONTEXT_WINDOW,
      maxTokens: DEFAULT_MAX_TOKENS,
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    });
  });

  it("reads image support from several common shapes", () => {
    expect(
      mapCatalogItem(
        { id: "a", modalities: { input: ["text", "image/webp"] } },
        DEFAULT_COMPAT,
      )?.input,
    ).toEqual(["text", "image"]);
    expect(
      mapCatalogItem(
        { id: "b", architecture: { input_modalities: ["image"] } },
        DEFAULT_COMPAT,
      )?.input,
    ).toEqual(["text", "image"]);
    expect(
      mapCatalogItem({ id: "c", supports_vision: true }, DEFAULT_COMPAT)?.input,
    ).toEqual(["text", "image"]);
  });
});

describe("buildModelsUrl", () => {
  it("appends /models and avoids a duplicate suffix", () => {
    expect(buildModelsUrl("https://example.test/v1/")).toBe(
      "https://example.test/v1/models",
    );
    expect(buildModelsUrl("https://example.test/v1/models/")).toBe(
      "https://example.test/v1/models",
    );
  });

  it("rejects an empty base URL", () => {
    expect(() => buildModelsUrl("  ")).toThrow();
  });
});

describe("fetchCatalog", () => {
  it("sends Bearer auth and parses JSON", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const fetchImpl = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), init });
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [{ id: "one" }] }),
      } as Response;
    });

    const result = await fetchCatalog({
      baseUrl: "https://example.test/v1",
      apiKey: "secret",
      fetchImpl,
    });

    expect(result.models).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://example.test/v1/models");
    expect(calls[0]?.init?.headers).toMatchObject({
      Authorization: "Bearer secret",
      Accept: "application/json",
    });
  });

  it("omits Authorization when no key is configured", async () => {
    const fetchImpl = vi.fn(
      async (_input: unknown, _init?: RequestInit) =>
        ({
          ok: true,
          status: 200,
          json: async () => ({ data: [] }),
        }) as Response,
    );

    await fetchCatalog({ baseUrl: "https://example.test/v1", fetchImpl });

    const headers = (fetchImpl.mock.calls[0]?.[1] as RequestInit | undefined)
      ?.headers as Record<string, string>;
    expect(headers.Authorization).toBeUndefined();
  });

  it("rejects HTTP errors with the status line", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: false,
      status: 401,
      json: async () => ({}),
    }) as Response);

    await expect(
      fetchCatalog({ baseUrl: "https://example.test/v1", fetchImpl }),
    ).rejects.toThrow("HTTP 401");
  });

  it("rejects non-JSON responses", async () => {
    const fetchImpl = vi.fn(async () => ({
      ok: true,
      status: 200,
      json: async () => {
        throw new Error("Unexpected token <");
      },
    }) as unknown as Response);

    await expect(
      fetchCatalog({ baseUrl: "https://example.test/v1", fetchImpl }),
    ).rejects.toThrow("JSON ではありません");
  });
});
