import type { ChatModel, FetchLike, ModelCompat } from "./types";
import {
  DEFAULT_COMPAT,
  DEFAULT_CONTEXT_WINDOW,
  DEFAULT_MAX_TOKENS,
  asString,
  firstTokenCount,
  isRecord,
  mergeCompat,
  normalizeCost,
  normalizeInput,
  normalizeReasoning,
  normalizeThinkingLevelMap,
} from "./normalize";

export interface CatalogFetchResult {
  models: ChatModel[];
  /** Number of entries received before validation/deduplication. */
  received: number;
}

export interface FetchCatalogOptions {
  baseUrl: string;
  apiKey?: string;
  /** Provider-level compat from models.json, merged below per-model compat. */
  providerCompat?: ModelCompat;
  signal?: AbortSignal;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

export function buildModelsUrl(baseUrl: string): string {
  const trimmed = baseUrl.trim().replace(/\/+$/, "");
  if (!trimmed) throw new Error("ai-proxy の baseUrl が空です");
  return /\/models$/i.test(trimmed) ? trimmed : `${trimmed}/models`;
}

function extractItems(payload: unknown): unknown[] {
  if (Array.isArray(payload)) return payload;
  if (!isRecord(payload)) return [];
  if (Array.isArray(payload.data)) return payload.data;
  if (Array.isArray(payload.models)) return payload.models;
  return [];
}

/** Convert one OpenAI-compatible catalog entry into a pi chat model. */
export function mapCatalogItem(
  value: unknown,
  providerCompat: ModelCompat,
): ChatModel | undefined {
  if (!isRecord(value)) return undefined;
  const id = asString(value.id);
  if (!id) return undefined;
  // The upstream catalog also lists embedding/decision models; pi chat
  // providers must not offer them. Entries without a type are kept.
  const declaredType = asString(value.type);
  if (declaredType && declaredType !== "chat") return undefined;

  const limit = isRecord(value.limit) ? value.limit : undefined;
  const limits = isRecord(value.limits) ? value.limits : undefined;
  const topProvider = isRecord(value.top_provider)
    ? value.top_provider
    : undefined;
  const architecture = isRecord(value.architecture)
    ? value.architecture
    : undefined;
  const capabilities = isRecord(value.capabilities)
    ? value.capabilities
    : undefined;

  return {
    id,
    name: asString(value.name) ?? asString(value.display_name) ?? id,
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
      capabilities?.image_input,
      value.supports_vision,
      value.supports_image_input,
    ),
    cost: normalizeCost(value.cost ?? value.pricing),
    contextWindow:
      firstTokenCount(
        value.contextWindow,
        value.context_length,
        value.context_window,
        limit?.context,
        limits?.context,
        topProvider?.context_length,
        architecture?.context_window,
      ) ?? DEFAULT_CONTEXT_WINDOW,
    maxTokens:
      firstTokenCount(
        value.maxTokens,
        value.max_tokens,
        value.max_output_tokens,
        limit?.output,
        limits?.output,
        topProvider?.max_completion_tokens,
      ) ?? DEFAULT_MAX_TOKENS,
    compat: mergeCompat(
      providerCompat,
      value.compat,
      isRecord(value.compatibility) ? value.compatibility : undefined,
    ),
    thinkingLevelMap: isRecord(value.thinkingLevelMap)
      ? (value.thinkingLevelMap as ChatModel["thinkingLevelMap"])
      : normalizeThinkingLevelMap(capabilities?.reasoning),
  };
}

/**
 * Validate and deduplicate a `/models` response. Entries without a string id
 * are dropped; duplicate ids keep the first occurrence.
 */
export function mapCatalogResponse(
  payload: unknown,
  providerCompat: ModelCompat = DEFAULT_COMPAT,
): CatalogFetchResult {
  const items = extractItems(payload);
  const seen = new Set<string>();
  const models: ChatModel[] = [];

  for (const item of items) {
    const model = mapCatalogItem(item, providerCompat);
    if (!model || seen.has(model.id)) continue;
    seen.add(model.id);
    models.push(model);
  }

  return { models, received: items.length };
}

function combineSignals(
  signal: AbortSignal | undefined,
  timeoutMs: number,
): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([signal, timeout]) : timeout;
}

export async function fetchCatalog(
  options: FetchCatalogOptions,
): Promise<CatalogFetchResult> {
  const url = buildModelsUrl(options.baseUrl);
  const headers: Record<string, string> = {
    Accept: "application/json",
  };
  if (options.apiKey) headers.Authorization = `Bearer ${options.apiKey}`;

  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchImpl !== "function") {
    throw new Error("この環境では fetch が利用できません");
  }

  const response = await fetchImpl(url, {
    method: "GET",
    headers,
    signal: combineSignals(options.signal, options.timeoutMs ?? 15_000),
  });

  if (response.ok === false) {
    throw new Error(`GET ${url} が HTTP ${response.status} を返しました`);
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`GET ${url} の応答が JSON ではありません: ${detail}`);
  }

  return mapCatalogResponse(payload, options.providerCompat);
}
