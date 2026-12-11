import {
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import type {
  CachedCatalog,
  ChatModel,
  FetchLike,
  ModelSourceStatus,
  PluginConfig,
  RefreshContextLike,
} from "./types";
import {
  asFiniteNumber,
  isRecord,
  mergeCompat,
  mergeStaticMetadata,
} from "./normalize";
import { fetchCatalog } from "./catalog";
import { resolveApiKey } from "./credentials";

export interface DynamicModelSourceOptions {
  fetchImpl?: FetchLike;
  now?: () => number;
  /** Explicit cache path, or null to disable disk caching. */
  cachePath?: string | null;
}

function isCachedModel(value: unknown): value is ChatModel {
  if (!isRecord(value)) return false;
  if (typeof value.id !== "string" || value.id.length === 0) return false;
  if (typeof value.name !== "string") return false;
  if (typeof value.reasoning !== "boolean") return false;
  if (
    !Array.isArray(value.input) ||
    !value.input.includes("text") ||
    value.input.some((item) => item !== "text" && item !== "image")
  ) {
    return false;
  }
  if (!isRecord(value.cost)) return false;
  for (const key of ["input", "output", "cacheRead", "cacheWrite"]) {
    if (asFiniteNumber(value.cost[key]) === undefined) return false;
  }
  const contextWindow = asFiniteNumber(value.contextWindow);
  const maxTokens = asFiniteNumber(value.maxTokens);
  return (
    contextWindow !== undefined &&
    contextWindow > 0 &&
    maxTokens !== undefined &&
    maxTokens > 0
  );
}

function cacheFileName(providerId: string): string {
  const safe = providerId.replace(/[^A-Za-z0-9._-]+/g, "_");
  return `ai-proxy-dynamic-models-${safe}.json`;
}

/**
 * Owns the in-memory and on-disk catalog.
 *
 * - A successful fetch is cached for ttlMs (default 10 minutes).
 * - A failed fetch keeps the previous catalog.
 * - At startup (or offline) the last disk cache is used, then models.json's
 *   static models.
 * - An empty upstream catalog never replaces a non-empty one.
 */
export class DynamicModelSource {
  readonly config: PluginConfig;
  private readonly fetchImpl: FetchLike;
  private readonly now: () => number;
  private readonly cachePath: string | null;
  private models: ChatModel[];
  private fetchedAt: number | undefined;
  private status: ModelSourceStatus;
  private inflight: Promise<ChatModel[]> | undefined;

  constructor(
    config: PluginConfig,
    options: DynamicModelSourceOptions = {},
  ) {
    this.config = config;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch;
    this.now = options.now ?? Date.now;
    this.cachePath =
      options.cachePath === undefined
        ? join(config.agentDir, "cache", cacheFileName(config.providerId))
        : options.cachePath;

    const cached = this.readDiskCache();
    this.models = cached?.models ?? config.staticModels;
    this.fetchedAt = cached?.fetchedAt;
    this.status = {
      count: this.models.length,
      source: cached ? "cache" : "static",
      ...(this.fetchedAt !== undefined ? { fetchedAt: this.fetchedAt } : {}),
    };
  }

  /** Initial list passed to registerProvider (cache first, then static models). */
  modelsForRegistration(): ChatModel[] {
    return this.models;
  }

  statusSnapshot(): ModelSourceStatus {
    return { ...this.status };
  }

  async refresh(context: RefreshContextLike): Promise<ChatModel[]> {
    if (!context.allowNetwork || context.signal?.aborted) {
      this.status = { ...this.status, count: this.models.length };
      return this.models;
    }

    const now = this.now();
    const isFresh =
      this.fetchedAt !== undefined &&
      now - this.fetchedAt >= 0 &&
      now - this.fetchedAt < this.config.ttlMs;

    if (!context.force && isFresh) {
      this.status = {
        count: this.models.length,
        source: "cache",
        fetchedAt: this.fetchedAt,
      };
      return this.models;
    }

    if (this.inflight) return this.inflight;

    this.inflight = this.refreshFromNetwork(context).finally(() => {
      this.inflight = undefined;
    });
    return this.inflight;
  }

  private async refreshFromNetwork(
    context: RefreshContextLike,
  ): Promise<ChatModel[]> {
    const key = resolveApiKey(
      this.config.apiKey,
      context.credential,
      process.env,
    );
    if (key.error) {
      this.recordError(key.error);
      return this.models;
    }

    try {
      const result = await fetchCatalog({
        baseUrl: this.config.baseUrl,
        ...(key.key ? { apiKey: key.key } : {}),
        providerCompat: this.config.compat,
        signal: context.signal,
        fetchImpl: this.fetchImpl,
      });

      if (context.signal?.aborted) return this.models;

      if (result.models.length === 0) {
        this.recordError(
          result.received === 0
            ? "GET /models の応答にモデルがありませんでした"
            : "GET /models の応答に有効なモデルがありませんでした (id 欠落など)",
        );
        return this.models;
      }

      const staticById = new Map(
        this.config.staticModels.map((model) => [model.id, model]),
      );
      this.models = result.models.map((model) =>
        mergeStaticMetadata(model, staticById.get(model.id)),
      );
      this.fetchedAt = this.now();
      this.status = {
        count: this.models.length,
        source: "network",
        fetchedAt: this.fetchedAt,
      };
      this.writeDiskCache();
      return this.models;
    } catch (error) {
      this.recordError(error instanceof Error ? error.message : String(error));
      return this.models;
    }
  }

  private recordError(message: string): void {
    this.status = {
      count: this.models.length,
      source: this.status.source,
      ...(this.fetchedAt !== undefined ? { fetchedAt: this.fetchedAt } : {}),
      error: message,
    };
  }

  private readDiskCache():
    | { models: ChatModel[]; fetchedAt: number }
    | undefined {
    if (!this.cachePath) return undefined;

    let parsed: unknown;
    try {
      parsed = JSON.parse(readFileSync(this.cachePath, "utf8"));
    } catch {
      return undefined;
    }
    if (!isRecord(parsed) || parsed.version !== 1) return undefined;
    if (parsed.providerId !== this.config.providerId) return undefined;
    if (parsed.baseUrl !== this.config.baseUrl) return undefined;
    if (!Array.isArray(parsed.models)) return undefined;

    const models: ChatModel[] = [];
    for (const raw of parsed.models) {
      if (!isCachedModel(raw)) continue;
      models.push({
        ...raw,
        compat: mergeCompat(this.config.compat, raw.compat),
      });
    }
    if (models.length === 0) return undefined;

    const fetchedAt = asFiniteNumber(parsed.fetchedAt);
    if (fetchedAt === undefined || fetchedAt < 0) return undefined;
    return { models, fetchedAt };
  }

  private writeDiskCache(): void {
    if (!this.cachePath || this.fetchedAt === undefined) return;

    const payload: CachedCatalog = {
      version: 1,
      providerId: this.config.providerId,
      baseUrl: this.config.baseUrl,
      fetchedAt: this.fetchedAt,
      models: this.models,
    };

    try {
      mkdirSync(dirname(this.cachePath), { recursive: true });
      const temporary = `${this.cachePath}.${process.pid}.tmp`;
      writeFileSync(temporary, `${JSON.stringify(payload, null, 2)}\n`, {
        encoding: "utf8",
        mode: 0o600,
      });
      renameSync(temporary, this.cachePath);
    } catch {
      // A read-only agent directory must not break model refresh.
    }
  }
}
