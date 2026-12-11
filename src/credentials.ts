import { isRecord } from "./normalize";

export interface ApiKeyResolution {
  key?: string;
  error?: string;
}

export function apiKeyFromCredential(credential: unknown): string | undefined {
  if (!isRecord(credential)) return undefined;
  return typeof credential.key === "string" && credential.key.length > 0
    ? credential.key
    : undefined;
}

/**
 * Resolve a models.json apiKey without ever executing a shell command.
 * pi resolves `!command` keys before calling refreshModels and exposes the
 * result as context.credential; that value is preferred when present.
 */
export function resolveApiKey(
  configured: string | undefined,
  credential: unknown,
  env: NodeJS.ProcessEnv = process.env,
): ApiKeyResolution {
  const fromCredential = apiKeyFromCredential(credential);
  if (fromCredential !== undefined) return { key: fromCredential };

  if (configured === undefined || configured === "") return {};

  if (configured.startsWith("$$")) {
    return { key: configured.slice(1) };
  }
  if (configured.startsWith("$!")) {
    return { key: `!${configured.slice(2)}` };
  }
  if (configured.startsWith("!")) {
    return {
      error:
        "apiKey が !command 形式ですが、pi から解決済み credential が渡されませんでした",
    };
  }

  const match = /^\$(?:\{([A-Za-z_][A-Za-z0-9_]*)\}|([A-Za-z_][A-Za-z0-9_]*))$/.exec(
    configured,
  );
  if (!match) return { key: configured };

  const name = match[1] ?? match[2];
  const value = name ? env[name] : undefined;
  if (!value) {
    return { error: `apiKey の環境変数 ${name ?? ""} が設定されていません` };
  }
  return { key: value };
}
