import type { ExtensionAPI, ProviderConfig } from "@earendil-works/pi-coding-agent";
import { DEFAULT_PROVIDER_ID, loadPluginConfig } from "./config";
import { DynamicModelSource } from "./source";
import type { PluginConfig } from "./types";

export default function aiProxyDynamicModels(pi: ExtensionAPI): void {
  let config: PluginConfig | undefined;
  let loadError: string | undefined;

  try {
    config = loadPluginConfig();
  } catch (error) {
    loadError = error instanceof Error ? error.message : String(error);
    console.error(`[ai-proxy-dynamic-models] ${loadError}`);
  }

  const providerId =
    config?.providerId ??
    (process.env.AI_PROXY_PROVIDER_ID?.trim() || DEFAULT_PROVIDER_ID);

  const source = config ? new DynamicModelSource(config) : undefined;

  if (config && source) {
    const initialModels = source.modelsForRegistration();
    const provider: ProviderConfig = {
      name: config.name,
      baseUrl: config.baseUrl,
      api: config.api,
      ...(config.apiKey ? { apiKey: config.apiKey } : {}),
      ...(config.headers ? { headers: config.headers } : {}),
      ...(initialModels.length > 0 ? { models: initialModels } : {}),
      refreshModels: (context) => source!.refresh(context),
    };

    try {
      pi.registerProvider(config.providerId, provider);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.error(
        `[ai-proxy-dynamic-models] registerProvider(${config.providerId}) に失敗しました: ${message}`,
      );
      loadError = message;
    }
  }

  pi.registerCommand("ai-proxy-models", {
    description: "ai-proxy のモデル一覧を今すぐ再取得します",
    handler: async (_args, ctx) => {
      if (!source) {
        ctx.ui.notify(
          `ai-proxy の設定を読み込めませんでした: ${loadError ?? "不明なエラー"}`,
          "error",
        );
        return;
      }

      const timeout = AbortSignal.timeout(20_000);
      try {
        const result = await ctx.modelRegistry.refresh({
          providers: [providerId],
          allowNetwork: true,
          force: true,
          signal: timeout,
        });
        const refreshError = result.errors.get(providerId);
        const status = source.statusSnapshot();

        if (refreshError) {
          ctx.ui.notify(
            `ai-proxy の更新に失敗しました: ${refreshError.message}`,
            "error",
          );
          return;
        }
        if (result.aborted) {
          ctx.ui.notify(
            "ai-proxy の更新がタイムアウトしました。前回の一覧を使用します。",
            "warning",
          );
          return;
        }
        if (status.error) {
          ctx.ui.notify(
            `ai-proxy の更新に失敗したため前回の一覧を使用します: ${status.error}`,
            "warning",
          );
          return;
        }

        ctx.ui.notify(
          `ai-proxy: ${status.count} 件のモデルを ${status.source === "network" ? "再取得" : "読み込み"}しました`,
        );
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        ctx.ui.notify(`ai-proxy の更新に失敗しました: ${message}`, "error");
      }
    },
  });
}
