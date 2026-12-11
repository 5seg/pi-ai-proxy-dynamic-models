import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { ChatModel, PluginConfig } from "./types";
import {
  DEFAULT_COMPAT,
  asFiniteNumber,
  asString,
  isRecord,
  mergeCompat,
  staticModelFromConfig,
} from "./normalize";

export const DEFAULT_PROVIDER_ID = "ai-proxy";
export const DEFAULT_TTL_MS = 10 * 60 * 1000;

export interface LoadConfigOptions {
  /** Defaults to process.env. */
  env?: NodeJS.ProcessEnv;
  /** Defaults to PI_CODING_AGENT_DIR or ~/.pi/agent. */
  agentDir?: string;
  /** Mainly for tests. Defaults to <agentDir>/models.json. */
  modelsPath?: string;
}

function expandHome(value: string): string {
  if (value === "~") return homedir();
  if (value.startsWith("~/") || value.startsWith("~\\")) {
    return join(homedir(), value.slice(2));
  }
  return value;
}

export function resolveAgentDir(
  env: NodeJS.ProcessEnv = process.env,
): string {
  const configured = asString(env.PI_CODING_AGENT_DIR);
  return configured
    ? resolve(expandHome(configured))
    : join(homedir(), ".pi", "agent");
}

export function parseTtlMs(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === "") return DEFAULT_TTL_MS;
  const parsed = asFiniteNumber(raw);
  if (parsed === undefined || parsed < 0) return DEFAULT_TTL_MS;
  return Math.floor(parsed);
}

function stringRecord(value: unknown): Record<string, string> | undefined {
  if (!isRecord(value)) return undefined;
  const result: Record<string, string> = {};
  for (const [key, item] of Object.entries(value)) {
    if (typeof item === "string") result[key] = item;
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

function readModelsJson(path: string): Record<string, unknown> {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`models.json を読み込めません (${path}): ${detail}`);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`models.json の JSON が不正です (${path}): ${detail}`);
  }
  if (!isRecord(parsed)) {
    throw new Error(`models.json のルートがオブジェクトではありません (${path})`);
  }
  return parsed;
}

/**
 * Resolve the ai-proxy provider declaration and environment overrides.
 * Throws with an actionable message when models.json cannot provide a baseUrl;
 * the extension catches this and stays inert instead of breaking pi startup.
 */
export function loadPluginConfig(
  options: LoadConfigOptions = {},
): PluginConfig {
  const env = options.env ?? process.env;
  const agentDir = options.agentDir
    ? resolve(expandHome(options.agentDir))
    : resolveAgentDir(env);
  const providerId =
    asString(env.AI_PROXY_PROVIDER_ID) ?? DEFAULT_PROVIDER_ID;
  const modelsPath = options.modelsPath ?? join(agentDir, "models.json");
  const root = readModelsJson(modelsPath);
  const providers = isRecord(root.providers) ? root.providers : undefined;
  const provider = providers && isRecord(providers[providerId])
    ? providers[providerId]
    : undefined;

  if (!provider) {
    throw new Error(
      `models.json に providers.${providerId} がありません (${modelsPath})`,
    );
  }

  const baseUrl = (
    asString(env.AI_PROXY_BASE_URL) ??
    asString(provider.baseUrl) ??
    ""
  ).replace(/\/+$/, "");
  if (!baseUrl) {
    throw new Error(
      `providers.${providerId}.baseUrl が空です。AI_PROXY_BASE_URL でも指定できます`,
    );
  }

  const compat = mergeCompat(DEFAULT_COMPAT, provider.compat);
  const rawModels = Array.isArray(provider.models) ? provider.models : [];
  const staticModels: ChatModel[] = [];
  for (const raw of rawModels) {
    const model = staticModelFromConfig(raw, compat);
    if (model) staticModels.push(model);
  }

  const apiKey = asString(provider.apiKey);
  const headers = stringRecord(provider.headers);
  const api = (asString(provider.api) ?? "openai-completions") as PluginConfig["api"];

  return {
    providerId,
    name: asString(provider.name) ?? "AI Proxy",
    baseUrl,
    api,
    ...(apiKey ? { apiKey } : {}),
    ...(headers ? { headers } : {}),
    compat,
    staticModels,
    ttlMs: parseTtlMs(env.AI_PROXY_MODELS_TTL_MS),
    agentDir,
  };
}
