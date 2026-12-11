# pi-ai-proxy-dynamic-models

[pi](https://pi.dev/) の `ai-proxy` プロバイダのモデル一覧を、`GET {baseUrl}/models`（OpenAI 互換）から動的に取得する拡張です。

`~/.pi/agent/models.json` に静的に並べたモデル一覧を、ai-proxy（上流の OpenCode Go カタログ）の中継結果で更新します。モデル一覧は頻繁に変わるため、pi の起動時やモデル選択時に自動で再取得し、取得結果を TTL 付きでキャッシュします。

- プロバイダ ID は既定で `ai-proxy` のまま（既存のモデル選択・セッションと互換）
- 取得に失敗した場合は前回の一覧を保持
- 初回起動時はディスクキャッシュ → `models.json` の静的モデル → ネットワーク取得の順でフォールバック
- 空のモデル一覧で既存の一覧を上書きしない
- `compat`（`supportsDeveloperRole: false` など）を全モデルに保持
- 手動更新コマンド `/ai-proxy-models`

## 必要環境

- pi 1.9.x（API は 1.9.0 の型定義・実装で確認）
- Node.js 20 以上（pi に同梱されるランタイムでも可）

## 前提: models.json の ai-proxy 宣言

`~/.pi/agent/models.json`（`PI_CODING_AGENT_DIR` を設定している場合はその配下）に `providers.ai-proxy` が必要です。最低限、`baseUrl` と `api` を用意してください。

```json
{
  "providers": {
    "ai-proxy": {
      "name": "AI Proxy",
      "baseUrl": "https://your-ai-proxy.example/v1",
      "api": "openai-completions",
      "apiKey": "$AI_PROXY_API_KEY",
      "compat": {
        "supportsDeveloperRole": false,
        "sendSessionAffinityHeaders": true,
        "sessionAffinityFormat": "openai-nosession"
      },
      "models": [
        {
          "id": "deepseek-v4.1-flash",
          "name": "DeepSeek V4.1 Flash"
        }
      ]
    }
  }
}
```

`models` は初回起動時のフォールバックとして使われます。空でも、ディスクキャッシュがあるか、ネットワーク取得に成功すればモデルが登録されます。初回インストール直後でキャッシュも静的モデルも無い場合は、`/ai-proxy-models` を一度実行してください。

`compat` は省略可能です。省略した項目は次の既定値で補われます。`models.json` 側の値が優先され、未知のキーもそのまま保持されます。

```json
{
  "supportsDeveloperRole": false,
  "sendSessionAffinityHeaders": true,
  "sessionAffinityFormat": "openai-nosession"
}
```

## インストール

```sh
pi install git:github.com/5seg/pi-ai-proxy-dynamic-models
```

インストール後、pi を再起動してください。`pi list` で導入済みパッケージを確認できます。

更新:

```sh
pi update git:github.com/5seg/pi-ai-proxy-dynamic-models
```

## 使い方

通常は何もしません。pi がモデル一覧を更新するタイミング（起動時、モデル選択時など）に `refreshModels` が呼ばれ、TTL の範囲内ならキャッシュを返します。

手動で今すぐ再取得する場合:

```text
/ai-proxy-models
```

このコマンドは TTL を無視して強制更新します。成功・失敗・タイムアウトは pi の通知に表示されます。失敗しても、それまで使えていた一覧は保持されます。

## 設定（環境変数）

| 変数 | 既定値 | 説明 |
| --- | --- | --- |
| `AI_PROXY_PROVIDER_ID` | `ai-proxy` | `models.json` から読み取るプロバイダ ID。変更すると既存のモデル選択とは互換になりません。 |
| `AI_PROXY_MODELS_TTL_MS` | `600000`（10 分） | 取得結果を再利用する時間（ミリ秒）。`0` で毎回取得。負数・不正値は既定値。 |
| `AI_PROXY_BASE_URL` | `models.json` の `baseUrl` | 接続先の上書き。末尾の `/` は除去されます。 |
| `PI_CODING_AGENT_DIR` | `~/.pi/agent` | `models.json` とキャッシュの親ディレクトリ。 |

例:

```sh
AI_PROXY_MODELS_TTL_MS=60000 pi
```

## 仕組み

1. 起動時に `models.json` の `providers.<providerId>` を読み、`baseUrl` / `api` / `apiKey` / `headers` / `compat` を引き継ぎます。
2. ディスクキャッシュがあればそれを使い、無ければ `models.json` の静的 `models` を使います。
3. `pi.registerProvider` でプロバイダを登録し、`refreshModels` を渡します。
4. pi が更新を要求すると `GET {baseUrl}/models` を呼びます。`Authorization: Bearer <apiKey>` はキーが解決できた場合だけ付与します。
5. 応答の `data[]`（または配列 / `models[]`）を pi のモデル形式へ変換します。同じ ID の静的モデルがあり、カタログ側が既定値のままの項目は静的側のメタデータで補います。その後、TTL キャッシュとして保存します。
6. 失敗時は前回の一覧を維持します。空の一覧が返った場合も上書きしません。

### キャッシュ

```text
~/.pi/agent/cache/ai-proxy-dynamic-models-<providerId>.json
```

- API キーは保存しません（モデル定義のみ）。
- パーミッションは `0600`、一時ファイル + rename で書き込みます。
- `providerId` と `baseUrl` が一致しないキャッシュは無視します。
- `baseUrl` を変更した場合、古いキャッシュは使われません。次回取得で新しいキャッシュに置き換わります。
- 書き込みに失敗しても（読み取り専用ディレクトリなど）、モデル更新自体は継続します。

### モデル変換

| pi のフィールド | 取得元（優先順） | 既定値 |
| --- | --- | --- |
| `id` | `id`（空・非文字列は除外） | 必須 |
| `name` | `name` | `id` |
| `contextWindow` | `limit.context` → `context_length` → `context_window` → `contextWindow` → `max_context_length` | `128000` |
| `maxTokens` | `limit.output` → `max_output_tokens` → `max_tokens` → `max_completion_tokens` | `16384` |
| `input` | `modalities.input` / `input` / `architecture.input_modalities` に画像があれば `["text", "image"]` | `["text"]` |
| `reasoning` | `capabilities.reasoning.supported` → `capabilities.reasoning` → `reasoning` → `supports_reasoning` など | `false` |
| `cost` | `cost.text.input.price` / `cost.text.output.price` / `cost.text.input.cache.read` / `cost.text.input.cache.write`、または `pricing.*`、フラットな `cost.*` | 0 |

- トークン数は `128000` のような数値のほか、`"128k"` / `"1M"` のような文字列も解釈します。
- `cost` は 100 万トークンあたりの単価として扱います（OpenCode カタログの形式）。
- 型が想定と違う値は無視して次の候補・既定値へ進みます。1 件の壊れたモデルで全体が落ちることはありません。
- カタログが `id` だけを返す場合、同じ ID の静的モデルがあれば `name` / `contextWindow` / `maxTokens` / `reasoning` / `input` / `cost` の既定値を静的側の値で補います。カタログが実値を返した項目はそちらを優先します。
- 動的取得したモデルは chat モデルとして登録されます。

### apiKey の解決

`models.json` の `apiKey` は次の形式に対応します。

| 形式 | 例 | 動作 |
| --- | --- | --- |
| リテラル | `sk-...` | そのまま使用 |
| 環境変数 | `$AI_PROXY_API_KEY` / `${AI_PROXY_API_KEY}` | 拡張が環境変数から解決 |
| コマンド | `!secret-tool get ai-proxy` | pi が `refreshModels` の前に解決した `context.credential` を使用 |
| エスケープ | `$$foo` / `$!foo` | リテラルの `$foo` / `!foo` |

`!command` は **この拡張が実行することはありません**。pi 1.9.0 の credential 解決を通じて渡されたキーだけを使います。解決済みの credential が渡されなかった場合は、取得をスキップして前回の一覧を保持し、エラーを記録します。pi のバージョンや設定によっては `!command` が使えない場合があります。その場合は `$VAR` かリテラルを使用してください。

> `models.json` にリテラルの API キーを書くとファイルに秘密情報が残ります。`$VAR` または `!command`（対応している場合）を推奨します。このリポジトリ自体にはキーを保存していません。

## 制限・注意

- **`!command` キー**: pi が解決済み credential を渡す場合のみ動作します。拡張単体ではコマンドを実行しません。
- **メタデータ欠落時**: 同じ ID の静的モデルが無い場合、`contextWindow` は 128000、`maxTokens` は 16384、画像入力なし、reasoning なし、cost 0 になります。上流が値を返さず、静的モデルにも値が無い場合は pi 側の表示もこれらの既定値になります。
- **価格**: 100 万トークン単価として変換します。上流が別の単位を返す場合は値がずれます。
- **モデル種別**: 動的に取得したモデルは chat として登録されます。画像生成・classifier などは対象外です。`models.json` の静的モデルのうち chat 以外は引き継ぎません。
- **compat**: `models.json` の provider 単位 `compat` を、ネットワーク取得モデルとディスクキャッシュ読込モデルの両方に適用します。モデル単位の `compat` がある場合はそちらが優先されます。pi 1.9.0 では拡張モデル定義の `compat` がそのまま使われる実装ですが、将来の pi で仕様が変わる可能性があります。
- **TTL とディスクキャッシュ**: TTL はメモリ上の取得時刻に対して判定します。pi 再起動後はディスクキャッシュを即座に使い、TTL 経過後の更新要求でネットワークへ行きます。古いキャッシュを消したい場合は下記のファイルを削除してください。
- **`/ai-proxy-models`**: pi の `modelRegistry.refresh` を呼びます。pi 側の実装変更により、将来はコマンドの挙動が変わる可能性があります。
- **認証なし**: `apiKey` が無い場合は `Authorization` ヘッダを付けません。上流が認証を要求する場合は 401 となり、前回の一覧が保持されます。

## アンインストール

```sh
pi remove git:github.com/5seg/pi-ai-proxy-dynamic-models
```

pi を再起動してください。`models.json` は変更されません。キャッシュも不要なら削除します。

```sh
rm -f ~/.pi/agent/cache/ai-proxy-dynamic-models-ai-proxy.json
```

`AI_PROXY_PROVIDER_ID` を変更している場合は、ファイル名の `ai-proxy` 部分がその ID になります。

## 開発

```sh
npm install
npm run check
```

- `npm run typecheck` — TypeScript の型チェック
- `npm test` — 変換・フォールバック・compat・credential・キャッシュのテスト
- `npm run check` — 上記 2 つ

`package.json` の `pi.extensions` が `./src/index.ts` を指しています。ビルド成果物は不要です。

### ファイル構成

| パス | 役割 |
| --- | --- |
| `src/index.ts` | 拡張のエントリポイント。プロバイダ登録と `/ai-proxy-models` コマンド。 |
| `src/config.ts` | `models.json` と環境変数の読み込み・検証。 |
| `src/catalog.ts` | `GET /models` の呼び出しとモデル一覧の変換。 |
| `src/normalize.ts` | 防御的な値の正規化、`compat` のマージ、静的モデルの変換。 |
| `src/credentials.ts` | `apiKey` の解決（`!command` は実行しない）。 |
| `src/source.ts` | TTL・ディスクキャッシュ・フォールバックを含むモデルソース。 |
| `src/types.ts` | 内部型定義。 |
| `test/*.test.ts` | Vitest によるテスト。 |

## トラブルシューティング

- **モデルが 1 つも出ない**: `models.json` の `providers.ai-proxy` と `baseUrl` を確認し、`/ai-proxy-models` を実行してください。設定エラーは pi のログに `[ai-proxy-dynamic-models] ...` として出ます。
- **更新に失敗する**: `/ai-proxy-models` の通知、またはキャッシュファイルの有無を確認してください。失敗時は前回の一覧が使われます。
- **モデル一覧が古い**: TTL（既定 10 分）内はキャッシュを返します。`/ai-proxy-models` で強制更新するか、`AI_PROXY_MODELS_TTL_MS` を短くしてください。
- **`!command` のエラーが出る**: pi が解決済み credential を渡していません。`$VAR` に切り替えてください。

## ライセンス

MIT。詳細は [LICENSE](./LICENSE) を参照してください。
