import { describe, expect, it } from "vitest";
import {
  DEFAULT_COMPAT,
  asTokenCount,
  mergeCompat,
  normalizeCost,
  normalizeInput,
  normalizeReasoning,
  staticModelFromConfig,
} from "../src/normalize";

describe("normalizeInput", () => {
  it("handles arrays, modality objects and booleans", () => {
    expect(normalizeInput(["text"])).toEqual(["text"]);
    expect(normalizeInput({ input: ["text", "image/png"] })).toEqual([
      "text",
      "image",
    ]);
    expect(normalizeInput({ modalities: { input: ["text"] } })).toEqual([
      "text",
    ]);
    expect(normalizeInput({ vision: true })).toEqual(["text", "image"]);
    expect(normalizeInput(undefined, 42, { unknown: "image" })).toEqual([
      "text",
    ]);
  });
});

describe("normalizeReasoning", () => {
  it("handles booleans, supported flags and effort lists", () => {
    expect(normalizeReasoning(true)).toBe(true);
    expect(normalizeReasoning({ supported: true })).toBe(true);
    expect(normalizeReasoning({ supported: false })).toBe(false);
    expect(normalizeReasoning({ effort: ["low"] })).toBe(true);
    expect(normalizeReasoning(undefined, "yes")).toBe(false);
  });
});

describe("normalizeCost", () => {
  it("reads ai-proxy text pricing", () => {
    expect(
      normalizeCost({
        text: {
          input: { price: 3, cache: { read: 0.3, write: 3.75 } },
          output: { price: 15 },
        },
      }),
    ).toEqual({ input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 });
  });

  it("reads flat and pricing variants", () => {
    expect(
      normalizeCost({
        input: 1,
        output: "2",
        cacheRead: 0.1,
        cacheWrite: 1.25,
      }),
    ).toEqual({ input: 1, output: 2, cacheRead: 0.1, cacheWrite: 1.25 });

    expect(
      normalizeCost({
        pricing: {
          prompt: 1,
          completion: 2,
          input_cache_read: 0.1,
          input_cache_write: 0.2,
        },
      }),
    ).toEqual({ input: 1, output: 2, cacheRead: 0.1, cacheWrite: 0.2 });
  });

  it("zeroes missing or invalid prices", () => {
    expect(normalizeCost(undefined)).toEqual({
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
    });
    expect(normalizeCost({ input: "free", output: -5 })).toEqual({
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
    });
  });
});

describe("compat", () => {
  it("fills missing keys but keeps models.json overrides", () => {
    expect(
      mergeCompat(DEFAULT_COMPAT, {
        supportsDeveloperRole: true,
        sendSessionAffinityHeaders: false,
        customOption: "kept",
      }),
    ).toMatchObject({
      supportsDeveloperRole: true,
      sendSessionAffinityHeaders: false,
      sessionAffinityFormat: "openai-nosession",
      customOption: "kept",
    });
  });
});

describe("asTokenCount", () => {
  it("parses numbers and k/m suffixes", () => {
    expect(asTokenCount(128000)).toBe(128000);
    expect(asTokenCount("128k")).toBe(128000);
    expect(asTokenCount("1M")).toBe(1_000_000);
    expect(asTokenCount(" 8192 ")).toBe(8192);
    expect(asTokenCount(0)).toBeUndefined();
    expect(asTokenCount("-1")).toBeUndefined();
    expect(asTokenCount("lots")).toBeUndefined();
  });
});

describe("staticModelFromConfig", () => {
  it("preserves static model metadata and fills required fields", () => {
    const model = staticModelFromConfig(
      {
        id: "gpt-6-astra",
        name: "GPT-6 Astra (ai-proxy)",
        reasoning: true,
        contextWindow: 1_050_000,
        maxTokens: 65_536,
        input: ["text", "image"],
        cost: { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 },
        thinkingLevelMap: { low: "low", high: "high" },
        label: "flagship",
        rank: 2,
        compat: { supportsDeveloperRole: false },
      },
      DEFAULT_COMPAT,
    );

    expect(model).toMatchObject({
      id: "gpt-6-astra",
      name: "GPT-6 Astra (ai-proxy)",
      reasoning: true,
      contextWindow: 1_050_000,
      maxTokens: 65_536,
      input: ["text", "image"],
      cost: { input: 10, output: 50, cacheRead: 1, cacheWrite: 12.5 },
      thinkingLevelMap: { low: "low", high: "high" },
      label: "flagship",
      rank: 2,
      compat: {
        supportsDeveloperRole: false,
        sendSessionAffinityHeaders: true,
        sessionAffinityFormat: "openai-nosession",
      },
    });
  });

  it("drops entries without an id or non-chat types", () => {
    expect(staticModelFromConfig({ name: "no id" }, DEFAULT_COMPAT)).toBeUndefined();
    expect(
      staticModelFromConfig({ id: "img", type: "image" }, DEFAULT_COMPAT),
    ).toBeUndefined();
  });
});
