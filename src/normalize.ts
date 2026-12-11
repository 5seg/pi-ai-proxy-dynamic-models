import type {
  ChatModel,
  ModelCompat,
  ModelCost,
} from "./types";

export const DEFAULT_CONTEXT_WINDOW = 128_000;
export const DEFAULT_MAX_TOKENS = 16_384;

export const DEFAULT_COMPAT: ModelCompat = {
  supportsDeveloperRole: false,
  sendSessionAffinityHeaders: true,
  sessionAffinityFormat: "openai-nosession",
};

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function asString(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function asBoolean(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

export function asFiniteNumber(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  return undefined;
}

/** Parse integers such as 128000, "128000", "128k", or "1M". */
export function asTokenCount(value: unknown): number | undefined {
  if (typeof value === "number") {
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : undefined;
  }
  if (typeof value !== "string") return undefined;
  const match = /^([0-9]+(?:\.[0-9]+)?)\s*([kKmM])?$/.exec(value.trim());
  if (!match) return undefined;
  const base = Number(match[1]);
  if (!Number.isFinite(base) || base <= 0) return undefined;
  const suffix = match[2]?.toLowerCase();
  const multiplier = suffix === "k" ? 1_000 : suffix === "m" ? 1_000_000 : 1;
  return Math.floor(base * multiplier);
}

export function firstTokenCount(...values: unknown[]): number | undefined {
  for (const value of values) {
    const parsed = asTokenCount(value);
    if (parsed !== undefined) return parsed;
  }
  return undefined;
}

function addInputs(target: Set<string>, value: unknown): void {
  if (typeof value === "string") {
    target.add(value.toLowerCase());
    return;
  }
  if (value === true) {
    target.add("image");
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) addInputs(target, item);
    return;
  }
  if (!isRecord(value)) return;

  for (const key of ["input", "modalities", "input_modalities", "supported"]) {
    if (key in value) addInputs(target, value[key]);
  }
  for (const key of [
    "image",
    "vision",
    "image_input",
    "supports_vision",
    "supports_image",
    "supports_image_input",
  ]) {
    if (value[key] === true) target.add("image");
  }
}

/** Convert the many catalog spellings of input modalities into pi's shape. */
export function normalizeInput(...values: unknown[]): ("text" | "image")[] {
  const found = new Set<string>();
  for (const value of values) addInputs(found, value);
  const supportsImage = [...found].some(
    (item) => item === "image" || item === "vision" || item.startsWith("image/"),
  );
  return supportsImage ? ["text", "image"] : ["text"];
}

export function normalizeReasoning(...values: unknown[]): boolean {
  for (const value of values) {
    if (typeof value === "boolean") return value;
    if (!isRecord(value)) continue;

    if (typeof value.supported === "boolean") return value.supported;
    if (typeof value.enabled === "boolean") return value.enabled;
    if (Array.isArray(value.effort) && value.effort.length > 0) return true;
    if (value.effort === true) return true;
    if (typeof value.type === "string" && value.type !== "none") return true;
  }
  return false;
}

const THINKING_LEVELS = [
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;

/**
 * Convert a catalog reasoning capability (capabilities.reasoning.effort,
 * e.g. ["low", "high", "max"]) into pi's thinkingLevelMap. Without this,
 * clients that derive effort choices from the map only offer "none".
 * Levels the catalog does not list map to null (unsupported); "off" maps
 * to "none" only when the catalog lists it, otherwise thinking cannot be
 * turned off. Returns undefined when no effort list is declared, so pi
 * falls back to its default levels.
 */
export function normalizeThinkingLevelMap(
  ...values: unknown[]
): ChatModel["thinkingLevelMap"] {
  for (const value of values) {
    if (!isRecord(value)) continue;
    if (Array.isArray(value.effort)) {
      const efforts = new Set(
        value.effort.filter(
          (effort): effort is string => typeof effort === "string",
        ),
      );
      if (efforts.size === 0) continue;
      const map: Record<string, string | null> = {
        off: efforts.has("none") ? "none" : null,
      };
      for (const level of THINKING_LEVELS) {
        map[level] = efforts.has(level) ? level : null;
      }
      return map as ChatModel["thinkingLevelMap"];
    }
  }
  return undefined;
}

function priceOf(value: unknown): number | undefined {
  const direct = asFiniteNumber(value);
  if (direct !== undefined) return Math.max(0, direct);
  if (!isRecord(value)) return undefined;
  const nested = asFiniteNumber(value.price);
  return nested !== undefined ? Math.max(0, nested) : undefined;
}

/**
 * Convert a catalog cost object into per-million-token rates.
 * Supports both `cost.text.input.price` (ai-proxy/OpenCode catalog) and
 * common `pricing.prompt` / `cost.input` variants.
 */
export function normalizeCost(value: unknown): ModelCost {
  const root = isRecord(value) ? value : {};
  const text = isRecord(root.text) ? root.text : undefined;
  const textInput = isRecord(text?.input) ? text.input : undefined;
  const textOutput = isRecord(text?.output) ? text.output : undefined;
  const pricing = isRecord(root.pricing) ? root.pricing : undefined;
  const cache =
    (isRecord(textInput?.cache) && textInput.cache) ||
    (isRecord(root.cache) && root.cache) ||
    undefined;

  return {
    input:
      priceOf(textInput) ??
      priceOf(root.input) ??
      priceOf(root.prompt) ??
      priceOf(pricing?.input) ??
      priceOf(pricing?.prompt) ??
      0,
    output:
      priceOf(textOutput) ??
      priceOf(root.output) ??
      priceOf(root.completion) ??
      priceOf(pricing?.completion) ??
      priceOf(pricing?.output) ??
      0,
    cacheRead:
      priceOf(cache?.read) ??
      priceOf(root.cacheRead) ??
      priceOf(root.cache_read) ??
      priceOf(root.input_cache_read) ??
      priceOf(pricing?.cache_read) ??
      priceOf(pricing?.input_cache_read) ??
      0,
    cacheWrite:
      priceOf(cache?.write) ??
      priceOf(root.cacheWrite) ??
      priceOf(root.cache_write) ??
      priceOf(root.input_cache_write) ??
      priceOf(pricing?.cache_write) ??
      priceOf(pricing?.input_cache_write) ??
      0,
  };
}

/**
 * models.json compat wins over the defaults; unspecified keys are filled in.
 * Unknown keys are preserved so a newer pi version's compat options survive.
 */
export function mergeCompat(
  base: ModelCompat,
  ...overrides: unknown[]
): ModelCompat {
  const merged: Record<string, unknown> = { ...base };
  for (const override of overrides) {
    if (!isRecord(override)) continue;
    for (const [key, value] of Object.entries(override)) {
      if (value !== undefined) merged[key] = value;
    }
  }
  return merged as ModelCompat;
}

function isDefaultInput(input: ChatModel["input"]): boolean {
  return input.length === 1 && input[0] === "text";
}

function isZeroCost(cost: ModelCost): boolean {
  return (
    cost.input === 0 &&
    cost.output === 0 &&
    cost.cacheRead === 0 &&
    cost.cacheWrite === 0
  );
}

/**
 * A bare `/models` entry (often only `{ id }`) would otherwise replace useful
 * metadata declared for the same id in models.json with defaults. Fill only the
 * fields that still hold discovery defaults; explicit catalog values always win.
 */
export function mergeStaticMetadata(
  discovered: ChatModel,
  staticModel: ChatModel | undefined,
): ChatModel {
  if (!staticModel || staticModel.id !== discovered.id) return discovered;

  return {
    ...discovered,
    name:
      discovered.name === discovered.id ? staticModel.name : discovered.name,
    reasoning:
      discovered.reasoning === false
        ? staticModel.reasoning
        : discovered.reasoning,
    thinkingLevelMap:
      discovered.thinkingLevelMap ?? staticModel.thinkingLevelMap,
    input: isDefaultInput(discovered.input)
      ? staticModel.input
      : discovered.input,
    cost: isZeroCost(discovered.cost) ? staticModel.cost : discovered.cost,
    contextWindow:
      discovered.contextWindow === DEFAULT_CONTEXT_WINDOW
        ? staticModel.contextWindow
        : discovered.contextWindow,
    maxTokens:
      discovered.maxTokens === DEFAULT_MAX_TOKENS
        ? staticModel.maxTokens
        : discovered.maxTokens,
  };
}

function stringRecord(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const result: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") result[key] = item;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

/**
 * Convert one models.json model entry into pi's required model shape.
 * This is used for the initial registration and for offline fallback.
 */
export function staticModelFromConfig(
  value: unknown,
  providerCompat: ModelCompat,
): ChatModel | undefined {
  if (!isRecord(value)) return undefined;
  const id = asString(value.id);
  if (!id) return undefined;

  const declaredType = asString(value.type);
  if (declaredType && declaredType !== "chat") return undefined;

  const limit = isRecord(value.limit) ? value.limit : undefined;
  const limits = isRecord(value.limits) ? value.limits : undefined;
  const architecture = isRecord(value.architecture)
    ? value.architecture
    : undefined;
  const capabilities = isRecord(value.capabilities)
    ? value.capabilities
    : undefined;

  const model: ChatModel = {
    id,
    name: asString(value.name) ?? id,
    reasoning: normalizeReasoning(
      capabilities?.reasoning,
      value.reasoning,
      value.supports_reasoning,
      capabilities?.thinking,
    ),
    input: normalizeInput(
      value.input,
      value.modalities,
      architecture?.input_modalities,
      capabilities?.vision,
    ),
    cost: normalizeCost(value.cost ?? value.pricing),
    contextWindow:
      firstTokenCount(
        value.contextWindow,
        value.context_window,
        value.context_length,
        limit?.context,
        limits?.context,
        architecture?.context_window,
      ) ?? DEFAULT_CONTEXT_WINDOW,
    maxTokens:
      firstTokenCount(
        value.maxTokens,
        value.max_tokens,
        value.max_output_tokens,
        limit?.output,
        limits?.output,
      ) ?? DEFAULT_MAX_TOKENS,
    compat: mergeCompat(providerCompat, value.compat),
  };

  const api = asString(value.api);
  if (api) model.api = api as NonNullable<ChatModel["api"]>;

  const baseUrl = asString(value.baseUrl);
  if (baseUrl) model.baseUrl = baseUrl;

  const headers = stringRecord(value.headers);
  if (headers) model.headers = headers;

  if (typeof value.label === "string") model.label = value.label;
  if (typeof value.rank === "number" && Number.isFinite(value.rank)) {
    model.rank = value.rank;
  }
  if (isRecord(value.thinkingLevelMap)) {
    model.thinkingLevelMap =
      value.thinkingLevelMap as ChatModel["thinkingLevelMap"];
  } else {
    model.thinkingLevelMap = normalizeThinkingLevelMap(
      capabilities?.reasoning,
    );
  }
  if (isRecord(value.promptCache)) {
    model.promptCache = value.promptCache as ChatModel["promptCache"];
  }
  if (isRecord(value.samplingParams)) {
    model.samplingParams =
      value.samplingParams as ChatModel["samplingParams"];
  }
  if (isRecord(value.samplingParamsByThinkingLevel)) {
    model.samplingParamsByThinkingLevel =
      value.samplingParamsByThinkingLevel as ChatModel["samplingParamsByThinkingLevel"];
  }
  if (isRecord(value.inputLimits)) {
    model.inputLimits = value.inputLimits as ChatModel["inputLimits"];
  }

  return model;
}
