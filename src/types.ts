import type {
  ProviderConfig,
  ProviderModelConfig,
} from "@earendil-works/pi-coding-agent";

/** ProviderModelConfig is a union; this narrows it to chat models. */
export type ChatModel = Extract<ProviderModelConfig, { type?: "chat" }>;
export type ModelCompat = NonNullable<ChatModel["compat"]>;
export type ModelCost = NonNullable<ChatModel["cost"]>;

/** Settings resolved from models.json and the environment. */
export interface PluginConfig {
  providerId: string;
  name: string;
  baseUrl: string;
  api: NonNullable<ProviderConfig["api"]>;
  apiKey?: string;
  headers?: Record<string, string>;
  compat: ModelCompat;
  staticModels: ChatModel[];
  ttlMs: number;
  agentDir: string;
}

/**
 * The subset of pi's RefreshModelsContext that this extension needs.
 * Using a structural type keeps the package independent of pi-ai internals.
 */
export interface RefreshContextLike {
  credential?: unknown;
  allowNetwork: boolean;
  force?: boolean;
  signal: AbortSignal;
}

export type RefreshSource = "network" | "cache" | "static";

export interface ModelSourceStatus {
  count: number;
  source: RefreshSource;
  fetchedAt?: number;
  /** Last network/credential error, if the previous refresh did not succeed. */
  error?: string;
}

export interface CachedCatalog {
  version: 1;
  providerId: string;
  baseUrl: string;
  fetchedAt: number;
  models: ChatModel[];
}

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;
