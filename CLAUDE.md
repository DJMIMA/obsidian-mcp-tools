# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## このフォークの位置づけ

- 上流 `jacksteamdev/obsidian-mcp-tools` は archive 済み（README 冒頭に告知あり）。このリポジトリは個人フォークで、メンテは自分ひとり。
- 上流への PR、上流との同期は行わない。CONTRIBUTING.md / SECURITY.md / `.github/` のテンプレート類は上流の遺物で、この fork の運用には関係ない。
- 優先順位は「自分の vault で動くこと」。互換性や汎用性より、実機で通ることを優先する。
- remote は `origin` = `https://github.com/DJMIMA/obsidian-mcp-tools.git`（このフォーク、`main` の追跡先）、`upstream` = `https://github.com/jacksteamdev/obsidian-mcp-tools.git`（archive 済み）。`scripts/version.ts` の `git push` / `git push origin <tag>` はどちらも `origin` に入るので、そのまま使ってよい。`upstream` へは push しない。

## アーキテクチャ

Bun workspace のモノレポ（`packages/mcp-server` / `obsidian-plugin` / `shared`）。上流にあった `packages/test-site`（`fetch` ツールを手で試すためのダミーのブログ記事ページ、SvelteKit）は、どこからも参照されず依存と脆弱性の大半を占めていたので 2026-10-27 に削除した。

### 2 つのコンポーネントと通信経路

| コンポーネント | エントリポイント | 成果物 |
|---|---|---|
| Obsidian プラグイン | `packages/obsidian-plugin/src/main.ts` (`McpToolsPlugin`) | `bun.config.ts` がリポジトリ直下に `main.js` を出力（`outdir: "../.."`, cjs, `obsidian` 等は external）。`manifest.json` もリポジトリ直下 |
| MCP サーバ | `packages/mcp-server/src/index.ts` → `features/core/index.ts` (`ObsidianMcpServer`) | `bun build --compile` で単一バイナリ (`dist/mcp-server-{windows,linux,macos-arm64,macos-x64}`)。stdio transport |
| 共有 | `packages/shared/src/` | arktype スキーマ（Local REST API のレスポンス型、prompt 型）、ファイルロガー |

プラグインとサーバは**直接通信しない**。プラグインがサーバを子プロセスとして起動することもない。

1. バイナリは自前でビルドして `{vault}/.obsidian/plugins/mcp-tools/bin/mcp-server.exe`（Windows。`constants/index.ts` の `BINARY_NAME`）へ手で置く（後述）。上流にあった「Install Server」/「Update」ボタン（`services/install.ts` が上流 jacksteamdev の GitHub Releases からハッシュ検証なしでダウンロードし、設定画面を開くたびに実行していた）は 2026-11-04 に削除した。ビルド時マクロ `constants/bundle-time.ts` と、プラグインのビルドに必須だった環境変数 `GITHUB_DOWNLOAD_URL` / `GITHUB_REF_NAME` もなくなった。設定画面 (`features/mcp-server-install/components/McpServerInstallSettings.svelte`) はバイナリの有無と版を表示し、置き場所と手順を示す。
2. 設定画面の「Register in Claude Desktop」で `services/config.ts` が Claude Desktop の設定ファイル（Windows: `%APPDATA%\Claude\claude_desktop_config.json`）に `mcpServers["obsidian-mcp-tools"] = { command: <バイナリの絶対パス>, env: { OBSIDIAN_API_KEY } }` を書き込む。API キーは Local REST API プラグインの設定から読む (`main.ts` の `getLocalRestApiKey()` → `app.plugins.plugins["obsidian-local-rest-api"].settings.apiKey`)。
3. 実行時は Claude Desktop 等の MCP クライアントがバイナリを起動し、バイナリが HTTP(S) で Local REST API に接続する。
4. プラグイン側は Local REST API の `getAPI(...).addRoute()` で 3 本のルートを Local REST API 上に追加している (`main.ts`)：`POST /search/smart`（本プラグインの埋め込み索引による意味検索。後述）、`POST /templates/execute`（Templater 実行）、`GET /mcp-tools/protected-folders`（MCP が書き込めないフォルダの一覧。「Templater が実行するフォルダは MCP から書き込めない」の節）。どれも Local REST API 本体ではなく本プラグインが Obsidian 内で処理している。`addRoute` のルートは Local REST API 自身のルートと同じく API キーが要る（`obsidian-local-rest-api` の `publicApi.d.ts` に明記。キーなしで開けるのは `addPublicRoute`）。実機でも `/mcp-tools/protected-folders` はキーなしで 401 だった（2026-11-04）。
5. 「Uninstall」は `services/uninstall.ts` がバイナリを消し、設定画面が `removeFromClaudeConfig()`（`CLAUDE_CONFIG_PATH` で各 OS のパスを組む）で Claude 設定のエントリを消す。`uninstall.ts` にあった macOS 固定パスでの重複処理は削除した。

### Local REST API への HTTP クライアント層

クライアントは `packages/mcp-server/src/shared/makeRequest.ts` の `makeRequest(schema, path, init)` 1 本に集約されている。

- ベース URL: `getBaseUrl()` が**呼び出しのたびに**環境変数から組み立てる。既定は `https://127.0.0.1:27124`。`OBSIDIAN_USE_HTTP=true` で `http://...:27123`、`OBSIDIAN_HOST` でホスト、`OBSIDIAN_PORT` でポートを変更できる（`OBSIDIAN_PORT` は 2026-09-08 に追加。テストがローカルのスタブサーバへ向けるために使う）。
- 自己署名証明書対策で、`makeRequest` の `fetch` にだけ `tls: { rejectUnauthorized: false }`（Bun の拡張）を渡す。以前は `process.env.NODE_TLS_REJECT_UNAUTHORIZED = "0"` をモジュール読み込み時に設定しており、Bun ではプロセス内のすべての `fetch`（`fetch` ツールのインターネット取得も）の証明書検証が止まっていた（2026-11-04 に実機で確認して修正）。
- ヘッダ: `Authorization: Bearer ${OBSIDIAN_API_KEY}`、`Content-Type: text/markdown` を既定で付与し、`init.headers` で上書き可能。
- URL は `` `${BASE_URL}${path}` `` の単純結合。**`makeRequest` 自体はパスのエンコードを一切行わない**。エンコードは呼び出し側（ツールごと）の責任になっている。
- 失敗はすべて `ObsidianApiError`（`shared/describeApiError.ts`）で投げる。`description` に人間/LLM 向けの説明、`status` に HTTP ステータス。詳細は「ツールの失敗は `isError` 付きのツール結果として理由を返す」の節。
- レスポンスは Content-Type が json なら `json()`、それ以外は `text()` で読み、arktype スキーマで検証。204 は `undefined`。スキーマ不一致も `ObsidianApiError` になり、どのエンドポイントの応答が想定外だったかを含む。
- `OBSIDIAN_REQUEST_TIMEOUT_MS` を設定するとその ms で `AbortSignal.timeout` を張る。**既定は無制限**（Templater 実行や意味検索が長時間かかりうるため）。

パスの組み立ては各ツールに書かれているが、vault 内パスはすべて `shared/encodeVaultPath.ts` を通す（理由は「vault パスはセグメント単位でエンコードする」の節）。`encodeVaultPath` はエンコードの前に `assertVaultPath` でパスを検査し、`..`・ドットで始まるフォルダ・`\` などを拒否する（「vault パスの `..` と隠しフォルダは拒否する」の節）。現状の内訳：

| 組み立て方 | 該当箇所 |
|---|---|
| `encodeVaultPath` | `get_vault_file`, `create_vault_file`, `append_to_vault_file`, `patch_vault_file`, `delete_vault_file`（`/vault/${encodeVaultPath(args.filename)}`）、`show_file_in_obsidian`（`/open/...`）、`list_vault_files`（`/vault/<encoded>/`）、`features/templates`（`/vault/${encodeVaultPath(args.name)}`）、`features/prompts`（`/vault/${encodeVaultPath("Prompts/<file>")}`）、アクティブファイルへの書き込み 4 ツール（`GET /active/` で得たパスを `/vault/<encoded>` に。後述） |
| 固定パス | `get_active_file`（`/active/`）、`search_vault`（`/search/`）、`search_vault_smart`（`/search/smart`）、prompts の一覧（`/vault/Prompts/`）、`/mcp-tools/protected-folders` |
| クエリ文字列 | `search_vault_simple` は `URLSearchParams` |

### MCP ツール定義

- 登録機構は `packages/mcp-server/src/shared/ToolRegistry.ts`。`tools.register(schema, handler)` の `schema` は arktype の `type({ name: '"tool_name"', arguments: {...} }).describe("説明")`。`name` のリテラルがツール名、`.describe()` が description、`arguments` が `toJsonSchema()` を通って inputSchema になる。つまり**入力スキーマはツール定義と同じ場所に書く**。`dispatch` は `schema.assert` で検証し、MCP クライアントが文字列で送ってくる `"true"/"false"` を boolean に矯正する。
- 登録の呼び出し元は `features/core/index.ts` の `setupHandlers()`：`registerFetchTool`, `registerLocalRestApiTools`, `registerSemanticSearchTools`, `registerTemplaterTools`, `setupObsidianPrompts`。
- ツールの実体：
  - `features/local-rest-api/index.ts`: `get_server_info`, `get_active_file`, `update_active_file`, `append_to_active_file`, `patch_active_file`, `delete_active_file`, `show_file_in_obsidian`, `search_vault`, `search_vault_simple`, `list_vault_files`, `get_vault_file`, `create_vault_file`, `append_to_vault_file`, `patch_vault_file`, `delete_vault_file`
  - `features/semantic-search/index.ts`: `search_vault_smart`
  - `features/templates/index.ts`: `execute_template`
  - `features/fetch/index.ts`: `fetch`（Web ページ取得。Local REST API とは無関係）
  - `features/prompts/index.ts`: ツールではなく MCP prompts。vault の `Prompts/` 直下でタグ `mcp-tools-prompt` を持つ `.md` を列挙・実行する。
- レスポンス型や共有の引数型（`ApiPatchParameters`, `ApiTemplateExecutionParams` など）は `packages/shared/src/types/plugin-local-rest-api.ts`。
- PATCH 系 2 ツールは引数をそのまま送らず、`packages/mcp-server/src/shared/buildPatchInstruction.ts` で markdown-patch 2.0 の JSON instruction に変換してから送る（詳細は「現行仕様とその理由」）。

ツールを 1 つ追加・修正するとき触るファイル（依存関係から）：

1. ツール本体: 既存の `features/<feature>/index.ts`、または新規 `features/<name>/index.ts` を作って `features/core/index.ts` の `setupHandlers()` に登録を追加。
2. 新しいエンドポイントのレスポンス型が要るなら `packages/shared/src/types/plugin-local-rest-api.ts`。
3. そのエンドポイントを本プラグインが提供するもの（`/search/smart`, `/templates/execute` の類）なら `packages/obsidian-plugin/src/main.ts` のルート登録とハンドラも。
4. パスを URL に埋め込むなら後述の規約に従う。
5. vault に書き込む（作成・変更・削除する）ツールは、送る前に `assertWritable(<vault パス>)`（`shared/writeGuard.ts`）を呼ぶ。アクティブファイルに書くなら `/active/` に送らず、`activeFilePath()` で得たパスを検査してから `/vault/<path>` に送る。

## 現行仕様とその理由（過去の不具合から）

### vault パスはセグメント単位でエンコードする

症状: `get_vault_file` / `create_vault_file` / `append_to_vault_file` / `patch_vault_file` / `delete_vault_file` は vault ルート直下のファイルでは成功し、`/` を含むパス（`folder/note.md`）では失敗していた。修正前のバイナリで `GET /vault/Daily%20log%2F... 404` を実機再現済み。

修正: `packages/mcp-server/src/shared/encodeVaultPath.ts`（`/` で分割 → 各セグメントを `encodeURIComponent` → `/` で結合）を追加し、上記 5 ツール、`show_file_in_obsidian`、`list_vault_files`、`features/templates`、`features/prompts` のパス結合をすべてこれに置き換えた。`list_vault_files` は呼び出し側の末尾 `/` を落としてから 1 つ付け直す。単体テストは `encodeVaultPath.test.ts`。実機では後述の `bun run verify:paths` で 5 パターン × get/create/append/list/delete がすべて通ることを確認した（Local REST API 5.1.0）。

原因（コードで確認済み）:

- 本リポジトリ側: 上記 5 ツールは `` `/vault/${encodeURIComponent(args.filename)}` `` でパス全体をエンコードしているため、`/` が `%2F` になる (`features/local-rest-api/index.ts`)。
- Local REST API 側（上流 `coddingtonbear/obsidian-local-rest-api` main ブランチ、manifest 5.1.0、2026-09-03 確認）: `requestHandler.ts` の `extractVaultPath()` は `req.path` を**生の `/` で分割してからセグメントごとに `decodeURIComponent`** する。続く `wholeFilePath()` は「セグメント内に `/` を含む（= `%2F` をデコードした）ものはファイル名になり得ない」として `null` を返し、`folder%2Fnote.md` をファイルパスとして扱わない。ソースコメントに `folder%2Fnote.md` がまさにこのケースとして明記されている。
- 自分の vault にインストールされている Local REST API のバージョンでの挙動は未確認。ただし上流の現行実装で確定的に失敗する構造なので、修正方針は変わらない。
- `/open/*`（`show_file_in_obsidian`）は上流では残り全体を一括デコードするので現状でも通るが、セグメント単位エンコードでも同じ結果になる。統一してよい。

### PATCH は markdown-patch 2.0 の JSON instruction で送る（Local REST API 5.x 前提）

`verify:paths` の実行で判明。パスに関係なくルート直下でも失敗していた。Local REST API 5.x は PATCH の既定を markdown-patch 2.0（JSON instruction body）に変え、旧来の `Operation` / `Target-Type` / `Target` ヘッダ形式（1.x）は `Markdown-Patch-Version: 1` を付けたときだけ受け付ける（deprecated、6.0 で削除予定）。本リポジトリは 1.x 形式をヘッダなしで送っていたので `PatchHeaderTargetingRequiresExplicitVersion` で拒否されていた。さらに `Target` ヘッダを生で送っていたため、日本語見出しは HTTP ヘッダに載らず壊れていた。

対応: ヘッダ形式は捨て、**2.0 の JSON instruction body に移行した**（コミット履歴: まず `Markdown-Patch-Version: 1` で応急処置 → 2.0 へ）。

- 変換は `packages/mcp-server/src/shared/buildPatchInstruction.ts`（単体テスト付き）。ツール引数 → `{ targetType, target, operation, scope?, within?, content | value, createTargetIfMissing?, rejectIfContentPreexists? }` を組み立て、`Content-Type: application/json` で `PATCH /vault/<path>` または `PATCH /active/` に送る。応答は 200 で本文がパッチ後の文書（`ApiContentResponse`）。
- **ツール引数は後方互換**（`packages/shared/src/types/plugin-local-rest-api.ts` の `ApiPatchParameters`）。`target: "A::B"` + `targetDelimiter` は内部で配列に分割する。`contentType: application/json` は `JSON.parse` して `value` に載せる。frontmatter への文字列は常に `value`（上流の raw-content mode と同じ扱い）。`trimTargetWhitespace` は文字列 target の各セグメントを trim するだけ。`createTargetIfMissing` は**既定 false**（2026-09-03 に変更。理由は次節）。
- 追加した引数: `target` に配列、`operation: delete`、`scope`（content / marker / markerAndContent）、`within`、`createTargetIfMissing`、`rejectIfContentPreexists`。`content` は `delete` のとき不要になったので optional。見出しの移動（`scope: parent` + `destination`）と `ifMatch` は露出していない。
- 2.0 の挙動差: 見出し配下への `append` / `prepend` は必ず新しいブロックになり、前後の空行はエンジンが管理する（`content` の先頭末尾の空行は無視される）。既存の段落やリストを続けたいときは `within` でブロックを指定する。`scope: marker` での見出しリネームは `#` を付けない（付けると見出し文字列の一部になる）。
- 上流の `Markdown-Patch-Warnings` 応答ヘッダ（h6 超えなどの警告）は `makeRequest` がヘッダを返さないため拾っていない。
- 2.0 の JSON body は Local REST API 5.x 前提。それより古い版との互換は捨てた（この fork の方針どおり）。

### 見出し target は document map で完全パスに解決してから送り、既定では作らない

症状: `target: "Plain"`（`## Plain`）や `"📝 本日の振り返り（事実）::AB"` のように**先頭の H1 を省いたパス**を渡すと 404 になり、既定の `createTargetIfMissing: true` によって `# Plain` のような新しい見出しツリーが EOF に追加されて「成功」と返っていた。実 vault のノートを壊した。

原因（実機で確認済み）: markdown-patch 2.0 のエンジンは正しく任意の深さを解決する。`["Title", "Plain"]` や `Title::📝 本日の振り返り（事実）::個人/家族` は絵文字・全角括弧・`/` を含んでも通る。エンジンのバグではなく、**heading target は必ずトップレベルからの完全パス**という仕様で、`["Plain"]` は「`# Plain` という H1」の意味になる。存在しないので create にフォールバックしていた。

対応:

- `packages/mcp-server/src/shared/applyPatch.ts` が両 PATCH ツールの共通実装。heading target のときは先に document map（`GET /vault/<path>` または `GET /active/` に `Accept: application/vnd.olrapi.document-map+json`、レスポンス型は `LocalRestAPI.ApiDocumentMapResponse`）を取り、`resolveHeadingTarget.ts` の `resolveHeadingPath` で解決する。完全一致 → そのまま。部分パス（葉の見出しだけ、または末尾数段）が既存パスの**末尾に一意に一致** → 完全パスに広げて送る。複数一致 → `InvalidParams` で候補を列挙し**書き込まない**。一致なし → `createTargetIfMissing: true` のときだけ送る（与えたパスがトップレベルから作られる）。それ以外は既存見出し一覧を付けたエラーで**書き込まない**。
- document map の `version` を instruction の `ifMatch` に載せるので、map 取得と PATCH の間にファイルが変わっていればエンジンが拒否する。
- `createTargetIfMissing` の既定を false にした（`buildPatchInstruction.ts`）。frontmatter の新規キー作成も明示が必要になった。
- 成功時のレスポンスに `Matched heading: A::B` / `Resolved heading X to A::B::X` / `Heading X does not exist; creating it` の 1 行を含める。呼び出し側はファイルを読み直さずに何に当たったか分かる。
- 見出しテキストの照合は完全一致（大文字小文字・空白・絵文字を区別）。`trimTargetWhitespace` は送信前に各セグメントを trim するだけ。
- 単体テストは `resolveHeadingTarget.test.ts`。実機は `verify:paths` の第 2 フェーズ（葉・部分・完全パス、`/`・絵文字・全角括弧を含む見出し、同名見出しの曖昧性、不在見出しの拒否と作成、`scope: markerAndContent` の H3 兄弟挿入、`patch_active_file` の葉解決）。

### ツールの失敗は `isError` 付きのツール結果として理由を返す

症状: 存在しないファイルを `get_vault_file` に渡すと、MCP クライアント側の表示が `Tool execution failed` だけになり、「ファイルが無い」「パス形式が不正」「API キーが違う」「Obsidian が起動していない」を区別できなかった。原因の切り分けに `get_server_info` / `list_vault_files` / 別ファイルの読み取りと 4〜5 回の追加呼び出しが必要だった。

原因は 2 つ。(1) `makeRequest` が HTTP ステータスを `<METHOD> <path> <status>: <body>` に潰していた。(2) `ToolRegistry.dispatch` が例外を `McpError` として**送出**していたため JSON-RPC エラーになり、クライアントが汎用文言に丸めていた。

対応:

- **失敗はツール結果として返す**。`dispatch` は登録済みツールのハンドラ内で起きた失敗（引数検証も含む）を捕捉し、`toolErrorResult()` で `{ isError: true, content: [{ type: "text", text: <理由> }] }` を返す。JSON-RPC エラーのまま投げるのは**未知のツール名だけ**。MCP 仕様上「引数不正」は本来プロトコルエラーだが、クライアントが文言を潰すので LLM が自力で直せるようあえて結果として返している。
- **HTTP / ネットワークの説明は 1 か所に集約**。`packages/mcp-server/src/shared/describeApiError.ts` の `describeHttpError(info, status, body)` と `describeNetworkError(info, error)`。ツールごとに書き分けない。`makeRequest` だけが呼ぶので、Local REST API を叩く全ツール（`features/local-rest-api` / `templates` / `prompts` / `semantic-search`）に自動的に効く。`features/fetch` は Local REST API を使わないが、`dispatch` 経由で `isError` にはなる。
- 対応表: 404 → `File not found: <パス>` / `Directory not found: <パス>`（`/active/` なら「開いているファイルが無い」）、401・403 → `Authentication failed` + `OBSIDIAN_API_KEY` の確認を促す、400 → `Bad request` + API が返した `errorCode` / `message` をそのまま透過、405 → `Method not allowed`、409・412 → 事前条件の不一致（`ifMatch`）、5xx → ステータスと本文、接続不能 → `Cannot reach Obsidian Local REST API at <baseUrl>`、TLS → 証明書の再生成か `OBSIDIAN_USE_HTTP=true` を案内、DNS → `OBSIDIAN_HOST` の確認、タイムアウト → `OBSIDIAN_REQUEST_TIMEOUT_MS` の値付きで報告。どれも `Request: <METHOD> <URL>` の行を必ず含める。
- ネットワークエラーは `cause` を最大 10 段たどって `code` / `name` / `message` を集める。Node 系（`ECONNREFUSED` を `TypeError: fetch failed` が包む）と Bun 系（`ConnectionRefused` / `FailedToOpenSocket`）の両方を見る。
- **API キーは出力に載せない**。`redactSecrets()` が `process.env.OBSIDIAN_API_KEY` の出現をすべて `***` に置換する。`describeHttpError` / `describeNetworkError` / `describeToolError` の返り値は必ずこれを通っている。
- `McpError` の `message` は SDK が `MCP error -32603: ` を前置するので、`describeToolError` がこの接頭辞を落としてから表示する。`applyPatch` が投げる見出し曖昧・不在のメッセージ（候補一覧付き）はそのまま LLM に届く。
- `list_vault_files` は `formatVaultListing()`（`features/local-rest-api/formatVaultListing.ts`）で `{ count, files }` を返す。一覧が途中で切れたのか全件なのかを呼び出し側が判別できなかったため。Local REST API 側に上限は無いので `truncated` やカーソルは持たない。単一ファイル応答はそのまま。
- 単体テストは `describeApiError.test.ts` / `toolErrorResult.test.ts` / `ToolRegistry.test.ts` / `formatVaultListing.test.ts`、および `makeRequest.test.ts`（`Bun.serve` で立てたスタブ Local REST API に `OBSIDIAN_PORT` で向ける実通信テスト）。実機は `verify:paths` の第 3 フェーズ。

### note JSON の frontmatter は型を仮定しない

症状: `get_active_file` / `get_vault_file` の `format: "json"` が、`tags: ["#文献キュー"]` のような frontmatter を持つ実ノートで `frontmatter.tags must be a string (was an object)` になっていた（Local REST API 5.2.0、2026-09-24）。`ApiNoteJson.frontmatter` が `Record<string, string>` だったため。同じ応答を読む `ApiVaultFileResponse`（`execute_template` と MCP prompts、`list_vault_files` の union）は逆に `frontmatter.tags: string[]` を必須にしていて、タグの無いテンプレートやプロンプトを弾いていた。

対応: `ApiNoteJson.frontmatter` を `Record<string, unknown>` にし、`ApiVaultFileResponse` は `ApiNoteJson` の別名にした。Local REST API の `getFileMetadataObject` は Obsidian のパース結果から `position` を消したものをそのまま返す（frontmatter が無ければ `{}`）ので、値はリスト・数値・真偽値・null・入れ子オブジェクトになりうる。常にあるのは `content` / `frontmatter` / `path` / `stat` / `tags`（frontmatter のリスト tags とインラインタグを `#` を外して合わせたもの）。frontmatter の値を読む側は型を確かめる（`prompts/index.ts` の `description`）。単体テストは `features/local-rest-api/noteJson.test.ts` と `makeRequest.test.ts`。

### `search_vault` は JsonLogic のみ（Dataview DQL は廃止）

症状: `search_vault` の `queryType: "dataview"` が `Bad request` + `40012: Unknown or invalid Content-Type` で必ず失敗していた（Local REST API 5.4.0、2026-10-23）。同じ DQL を `curl` で `/search/` に直接送っても同じ応答。

原因: Local REST API 4.0.0 が Dataview DQL 検索を削除した。インストール済み 5.4.0 の `main.js` の `searchQueryPost` は `application/vnd.olrapi.jsonlogic+json` のハンドラしか持たず、それ以外の Content-Type は 40012 で返す。DQL を処理するコードは本体に残っていない。

対応: `search_vault` から dataview を外した。`queryType` は `"jsonlogic"` だけを受け付ける省略可能な引数として残し（既存の呼び出し方を壊さないため）、常に JsonLogic として送る。`"dataview"` を渡すと引数検証で `isError` になる。`packages/obsidian-plugin/docs/openapi.yaml`（Local REST API の仕様の写し）からも DQL の記述を消した。DQL が要るなら、本プラグインに `/search/smart` と同じ要領で Dataview API を呼ぶルートを足す必要がある（未実装）。

### 意味検索は自前の埋め込み索引で行う（Smart Connections は使わない）

背景: Smart Connections で任意の埋め込みモデル（API）を使うには Pro（年 299 ドル）が要り、無料のローカルモデル（multilingual-e5-small、512 トークン、ノート全体の埋め込みは実質冒頭数百字）では日本語の検索が弱かった。2026-10 に置き換えた。設計は `docs/superpowers/specs/2026-10-03-semantic-search-design.md`、実装計画は `docs/superpowers/plans/2026-10-03-semantic-search.md`。

- 実体は `packages/obsidian-plugin/src/features/semantic-search/`。見出しごとの節（最大 `maxChunkChars` 字、既定 4000）を `ノート名 > H1 > H2` の前置き付きで埋め込み、`.obsidian/plugins/mcp-tools/semantic-index/` の 32 個の shard（`MCPIDX01` 形式、Float32、正規化済み）と `manifest.json` に保存する。検索は全件の内積の総当たり（2 万節 × 1024 次元で十数 ms）。
- プロバイダは Cohere（`embed-v5.0-fast` 既定、`input_type` で検索語と文書を区別）と OpenAI 互換 `/embeddings`（前置き文字列で区別）。API キーは Obsidian の `SecretStorage` に置き、`data.json` には ID だけを書く。MCP サーバにはキーを渡さない。
- モデルの識別子（プロバイダ・モデル・次元・前置き・節の上限・`CHUNKER_VERSION`）が変わったら索引を捨てて作り直す。分割規則を変えたら `chunker.ts` の `CHUNKER_VERSION` を上げる。
- 長い箇条書きは最上位の項目で分割する（2026-12-24、issue #52、`CHUNKER_VERSION` 2）。日誌の「今日の記録」のように話題の違う項目が並ぶ節は、該当する 1 項目が他の話題に薄められて順位が下がり、`text` は節の先頭から切るので該当箇所も見えなかった。`chunker.ts` の `splitListItems` が、800 字（`LIST_SPLIT_CHARS`）を超え最上位の項目が 2 つ以上ある節を項目の境界で分け、そのあと `splitText`（`maxChunkChars`）をかける。子項目と続きの段落は親と一緒、見出しと前書きは最初の項目と一緒にし、200 字（`LIST_PART_MIN_CHARS`）に達するまで隣の項目とまとめる。200 字は抜粋の既定 300 字より短くしてあり、まとめた項目の書き出しがどれも抜粋に入る。コードブロックの中の `- ` は項目と数えない。架空の日誌（8 項目、1,148 字）を実機で測ると、該当項目のベクトルの `score` は節のままで 0.32 / 0.07、項目ごとに分けて 0.65 / 0.44、`rerankScore` は 0.78 / 0.29 → 0.84 / 0.53。実 vault の索引では 482 節が 1,881 に分かれ、全体は 14,571 → 15,970 節（+9.6%）。`maxPerNote` は分割後の数で数えるが、1 ノートが上位を占めないための上限なので既定 2 のままにした。箇条書きでない長い段落の抜粋は今も先頭から切る（一致箇所の周辺を切り出す案は採っていない）。
- 索引の識別子が変わると、プラグインは読み込み時に古い索引を消すだけで、自動では作り直さない。`CHUNKER_VERSION` を上げた版を配置したら、設定画面の "Build index" を押すまで検索は 503 になる。
- 最初の索引作りは設定画面のボタンを押したときだけ始まる（vault 全体をクラウドに送るので）。以後は `metadataCache` の `changed` と vault の `delete` / `rename` を 10 秒まとめて差分更新し、送る文字列のハッシュが同じ節は前のベクトルを使い回す。
- 設定画面の "Last full build" は全体構築（初回・Rebuild）の完了時刻（manifest の `completedAt`）で、差分更新では変わらない。以前は "Last completed" という表示で、10/3 のまま動かないため差分更新が止まっているように見えた（2026-12-01）。差分更新の時刻は "Last update"（manifest の `updatedAt`、`Indexer.markUpdated`）で、全体構築中以外にノートを埋め込み直した・索引から外した・失敗として記録したときに更新する。中身が同じ保存（`touch`）では変わらない。`updatedAt` の無い古い manifest では、次に差分更新が起きるまで表示されない。
- 失敗: 401/403 は停止して Notice、429/5xx/通信エラーは 2・8・30 秒で再試行してから停止し 5 分後に再開、400 はノート単位に送り直して原因のノートだけ「失敗」として記録する（更新されるまで再送しない）。
- `/search/smart` は未設定・空なら 503、検索語の埋め込み失敗は 502（本文 `{ message }`）。応答に `index`（状態）が付き、MCP ツールは `ready` 以外なら先頭に警告を 1 行付ける。`limit` は 1〜50 の整数、既定 20。1 ノートから返す節は `maxPerNote`（既定 2）まで。上限なしだと長いノートの節が上位 20 件の 17 件を占めるなどして、ほかの関連ノートが押し出されていた（2026-10-03 の評価。偏りの大きかった 3 語で判定し直すと、上位 20 件の関連ノート数の平均は上限なし 3.0 件、上限 2 で 8.7 件、Smart Connections 6.7 件）。
- 応答の `text` は既定で 300 字に切る（初めは 500 字だったが、実 vault の 200 節の測定で 500 字だと本文の 69% が残るだけだったため 300 字にした。中央値 163 字、p90 753 字）（2026-10-05）。見出しの少ない OneNote 由来のノートは 1 節が全文（約 6,000 字）になり、論文の `# Related` 節も約 3,000 字で、`limit: 20` の 1 回の検索がサブエージェントで大量のトークンを使っていた。設定は `resultMaxChars`（設定画面 "Max characters per search result"、0 で全文）。索引の識別子に入らないので変更しても再構築しない。リクエストの `filter.maxTextChars`（0〜20000、0 は全文）が設定より優先される。切った結果には `truncated: true` と節全体の長さ `fullChars` が付き、本文末尾は `…`。切る処理は `searchHandler.ts` の `truncateText`（サロゲートペアを割らない）。全文が要るときは `get_vault_file` か `maxTextChars` で取り直す。
- 見出しで節を結果から外せる（2026-12-15、issue #44）。論文ノートの `# 3 Related`（wikilink と短い抄録の羅列）が多くの論文の話題を少しずつ含むため、どの検索語にも中程度に似て上位に出ていた。「IEC-HS CAR-T後のHLH様症候群 carHLH」（`maxPerNote: 1`）で 1 位が別論文の `3 Related`、主題を扱う学習メモの節は 8 位で、`maxPerNote: 1` ではノートの代表に一覧節が選ばれて本題の節が消えていた。設定画面の "Excluded headings"（`excludeHeadings`、1 行 1 つ）とリクエストの `filter.excludeHeadings` の和で除外する。照合は見出しの前方一致で大文字小文字を区別せず、その見出しの下の節（`3 Related > 小見出し`）も外れる。見出しの先頭の章番号は無視する（2026-12-26、issue #54。`See also` が `9. See also` や `1.2 See also` に当たる。番号はノートごとに違い列挙できないため）。見出しそのままでも照合するので、`3 Related` のように番号込みの指定はその番号だけに当たる。番号とみなすのは後ろに空白があるものだけ（`3D culture` は対象外）で、区切り記号の無い番号は年（`2024 results`）と区別するため 2 桁まで（`SECTION_NUMBER`）。ノート名と最初の見出しより前の本文には当たらない（`indexStore.ts` の `headingExcluded`）。除外は検索時に `maxPerNote` の前で行うので、外した節の代わりに同じノートの別の節が出る。索引からは外さない（埋め込みは続く）ので、設定を変えても再構築しない。wikilink の比率でスコアを下げる案（issue の提案 3）は採らなかった。
- 検索語だけ別のモデルで埋め込める（2026-12-15）。設定の "Query model"（`cohere.queryModel` / `openaiCompatible.queryModel`、空なら Model と同じ）。Cohere の Embed 5 は Pro と Fast が同じ埋め込み空間を共有し、Cohere 自身が「Pro で索引、Fast で検索」を勧めている（docs.cohere.com の Embed 5 の changelog）。保存しているベクトルは Model だけから作るので、Query model は索引の識別子に入らず、変えても再構築しない。Model を `embed-v5.0-pro` に変えると再構築になる。次元は両方に同じ `dimension` を渡す。"Test connection" は文書と検索語の両方を埋め込み、次元が違えばエラーにする。状態表示と `/search/smart` の `index.model` は `cohere/embed-v5.0-pro@1024 (queries: embed-v5.0-fast)` の形。OpenAI 互換でも同じ設定が使えるが、埋め込み空間を共有するモデルの組でなければ意味がない。
- Rerank（2026-12-15、既定は無効）。設定の "Rerank" を有効にすると、ベクトル検索の上位を Cohere `/v2/rerank`（既定 `rerank-v5.0-fast`。Rerank 5 は日本語を含む多言語で、0〜1 の較正済みスコアを返す）で並べ替える。流れ: ベクトル検索で `max(candidates, limit)` 節（既定 50、上限 200）を、1 ノート `maxPerNote × 3` 節までの緩い上限で取る → 埋め込んだときと同じ「breadcrumbs、空行、本文」を送る → rerank の順に並べ、`maxPerNote` と `limit` をかける。候補の段階で `maxPerNote` をそのままかけると、ノートの代表節をベクトルの順で選んだあとになり、rerank が同じノートの別の節を選べない（issue #44 の一覧節の問題がそのまま残る）。結果には `rerankScore` が付き、`score` はベクトルの類似度のまま。応答に `rerank: { model }` が付く。rerank が失敗（HTTP エラー、20 秒のタイムアウト `RERANK_TIMEOUT_MS`）したら検索は失敗させず、ベクトルの順で返して `rerank.error` に理由を入れ、MCP ツールはそれを先頭の警告行に出す。リクエストの `rerank: false` で 1 回だけ止められ、`rerank: true` なのに未設定なら `rerank.error` で知らせる。API キーは rerank 用の SecretStorage の ID、空なら Cohere の埋め込み用キーを使う。rerank は検索時だけなので再構築しない。実装は `providers/rerank.ts`、`searchHandler.ts` の `rerankHits`。Cohere の課金は検索単位で、長い節は複数の文書として数えられうる。
- 設定画面の "Build index" / "Rebuild" は、見積もり（vault の全ノートを読むので数秒かかる）からダイアログを閉じるまで `busy` にして二重に押せないようにする（2026-12-31、`SemanticSearchSettings.svelte` の `build()`）。以前は見積もり中もボタンが押せて表示も変わらず、押した回数だけ確認ダイアログが重なり、Start を押しても閉じないように見えた。"Rebuild" では 2 枚目の Start で作りかけの索引を捨ててやり直していた。
- 単体テストは `packages/obsidian-plugin/src/features/semantic-search/**/*.test.ts`。実機は `bun run verify:semantic`（後述）。

### コーディング規約: パスを URL に埋め込むときはセグメント単位でエンコードする

vault 内パスを URL パスに埋め込む処理を書く・直すときは、必ず `/` で分割してから各セグメントを `encodeURIComponent` し、`/` で再結合する。パス全体に `encodeURIComponent` をかけてはならない（`/` が `%2F` になり Local REST API がファイルとして解決しない）。エンコードなしで埋め込むのも不可（スペース・`#`・`?`・`%` で壊れる）。`makeRequest` はエンコードしないので、呼び出し側でヘルパーを通す。ヘルパー（`encodeVaultPath`）はエンコードの前に `..`・隠しフォルダ・`\` を拒否するので、自前で `split("/").map(encodeURIComponent)` を書かずに必ずこれを使う。URL に載らないパス（`execute_template` の `targetPath` など）は `assertVaultPath` で同じ検査をかける。

## セキュリティ上の前提と対策（2026-11-04 の監査から）

脅威として想定するのは、LLM に届く文章によるプロンプトインジェクション。`fetch` で読んだ Web ページ、Web クリップや他人から受け取ったノート、意味検索で拾った節に「〜して」と書かれていれば、LLM はそれに従ってツールを呼びうる。Claude Desktop でツールを「常に許可」にしていると人が止める機会はない。以下はどれも、そうして呼ばれたツールが vault の外やコード実行に届かないようにするためのもの。監査時の実機（Local REST API 5.5.2、Templater 2.26.0）で、下の 1〜3 は修正前のコードで再現を確認した。

### vault パスの `..` と隠しフォルダは拒否する

症状: `encodeVaultPath` は `..` を素通しし、`fetch` が URL のドットセグメントを送信前に解決するので、`append_to_vault_file("../commands/app:reload")` は `POST /commands/app%3Areload`（Obsidian の任意のコマンド実行）として届いた。`delete_vault_file("../active/")` は `DELETE /active/`、prompts の `Prompts/../x.md` は `/vault/x.md` になった（`Bun.serve` のスタブで確認）。

対応: `packages/shared/src/vaultPath.ts` の `vaultPathProblem()` が理由を返し、MCP サーバでは `encodeVaultPath` の中の `assertVaultPath` が `InvalidParams` で拒否する（何も送らない）。拒否するもの:

- `.` / `..` のセグメント。
- ドットで始まるセグメント（`.obsidian`、`.git`、`.claude` など）。Local REST API 5.5.2 は `.obsidian`（設定フォルダ）を既定で拒否するが（`ConfigDirAccessNotAllowed`、設定で解除できる）、それ以外の隠しフォルダは通す。自分の vault には `.git`（obsidian-git が使う。フックを書かれるとコミット時に実行される）と `.claude` / `.codex` / `.agents`（エージェントの設定・フック）がある。Obsidian は隠しフォルダを表示しないので、ノートがそこにあることはない。
- `\`（Windows では区切り文字として扱われ、上の検査をすり抜ける）、`:`、制御文字、Windows の 8.3 短縮名に見える名前（`TEMPLA~1` は `Templates` を指しうる）。

単体テストは `encodeVaultPath.test.ts` と `vaultPath.test.ts`。

### Templater が実行するフォルダは MCP から書き込めない

症状: `execute_template` の `name` には vault 内の任意のファイルを渡せた。`create_vault_file` で `<%* ... %>` を書いたノートを作り、それを `execute_template` に渡せば、Templater がその JS を Obsidian（Electron）の中でプラグインと同じ権限で実行する（`<% %>` の式も JS として評価される）。テンプレートを書き換えておけば、ユーザーが次にそれを使ったときにも実行される。

対応（2 段構え）:

- プラグイン（`main.ts` の `handleTemplateExecution`、判定は `features/templates/policy.ts`）: 実行するのは Templater のテンプレートフォルダ（`templates_folder`）か `Prompts/` の中のファイルだけ。それ以外は 403 と理由。`createFile` の `targetPath` も検査し、`..`・隠しフォルダ・保護フォルダへの保存は 403。テンプレートフォルダが未設定かルートなら `Prompts/` だけを実行する。Templater の `functions_generator.generate_object` の差し替えは `finally` で必ず戻し、実行は 1 本ずつ直列にする（以前は例外で差し替えが残り、並行実行で引数が混ざりえた）。
- MCP サーバ（`shared/writeGuard.ts`）: 書き込み系ツール（`create_vault_file` / `append_to_vault_file` / `patch_vault_file` / `delete_vault_file`、アクティブファイル版の 4 つ、`execute_template` の `targetPath`）は、プラグインの `GET /mcp-tools/protected-folders` が返すフォルダ（テンプレート、Templater のユーザースクリプト、`Prompts`）の中なら拒否する。一覧は 30 秒キャッシュする。比較は大文字小文字・NFC・末尾の `.` と空白を無視する（Windows ではどれも同じフォルダになる）。ルートが 404（プラグインが無効・古い）なら**書き込まない**（fail closed）。アクティブファイルに書く 4 ツールは `GET /active/`（note+json）でパスを得て検査し、`/active/` ではなく `/vault/<path>` に送る（検査と書き込みの間に開いているファイルが変わっても、検査したファイルにしか書かない）。成功時の応答にそのパスを含める。
- MCP サーバとプラグインは同じコミットからビルドして配置すること。新しいサーバと古いプラグインの組み合わせでは、書き込みがすべて 404 で拒否される。
- 残る穴: Templater の `tp.file.include` で保護フォルダの外のノートを読み込むテンプレートは、そのノートの中身も実行する。Templater の「Trigger Templater on new file creation」を有効にすると、新しく作られたファイルの中のコマンドが実行されるので、MCP で作ったノートでも動く。自分の vault では無効（既定のまま）。有効にしないこと。

単体テストは `features/templates/policy.test.ts`（プラグイン）と `writeGuard.test.ts`（サーバ）。

### `fetch` ツールは公開 Web の http(s) だけを読む

症状: URL の検査がなく、Bun の `fetch` は `file://` を読むので、`file:///C:/Users/<you>/AppData/Roaming/Claude/claude_desktop_config.json`（API キー）などローカルファイルを LLM が読めた（実機で確認）。`http://127.0.0.1:27123/` や LAN の機器にも届いた。応答の大きさにも上限がなかった。

対応: `features/fetch/safeFetch.ts` の `fetchPage()`。`http:` / `https:` 以外は拒否。ホストを DNS で引き、ループバック・プライベート・リンクローカル（169.254.169.254 を含む）・CGNAT・マルチキャスト・予約済み、IPv6 に埋め込まれた IPv4（`::ffff:127.0.0.1`、NAT64、6to4）のどれかに当たれば拒否。リダイレクトは `redirect: "manual"` で 1 ホップずつ同じ検査をかけ、最大 5 回。本文は 5 MB で打ち切り（`truncated` を付けて先頭だけ返す）、全体で 30 秒のタイムアウト。LAN のページを読みたいときは MCP サーバの env に `OBSIDIAN_MCP_FETCH_ALLOW_PRIVATE=true`。検査と接続で DNS を別々に引くので、その間に答えが変わる DNS rebinding は防げない。単体テストは `safeFetch.test.ts`（`Bun.serve` で実際にリダイレクトや大きな応答を返す）。

### ログにノートの中身を書かない

症状: `features/core/index.ts` が全ツール呼び出しの引数と応答を `debug` で記録していた。ログレベルは `NODE_ENV === "production"` のときだけ INFO だったが、`build:windows` も Claude Desktop も `NODE_ENV` を設定しないので、配布バイナリは常に DEBUG だった。監査時、ログは 13.7 MB、応答 2,628 件分（2025-06-09 以降）のノート本文を平文で含んでいた（API キーは 0 件）。

対応: `shared/logger.ts` の既定を INFO にし、`OBSIDIAN_MCP_LOG_LEVEL`（`DEBUG` / `INFO` / `WARN` / `ERROR` / `FATAL`）で変えられるようにした。DEBUG でもツール名・所要時間・`isError` だけを記録する。`ToolRegistry.dispatch` の失敗ログは引数の値ではなく引数名だけ、`makeRequest` のスキーマ不一致のログは応答本文を含めない。`parseTemplateParameters` はタグのコードを記録しない。既存のログファイルは自動では消えないので、手で削除する。

### 依存の取得と CI

- プラグインの「Install Server」/「Update」は削除した（「2 つのコンポーネントと通信経路」の 1）。
- `status.ts` の `--version` 実行は `execFile`（シェルを通さない）に、`openFolder.ts` は Electron の `shell.openPath` にした。以前は `exec` にパスを文字列で埋め込んでおり、cmd は引用符の中でも `%VAR%` を展開し、macOS/Linux の sh は `$(...)` を実行する。
- 意味検索の OpenAI 互換 Base URL が他のマシンへの平文 http なら、設定画面に警告を出す（`settings.ts` の `isInsecureRemoteUrl`。localhost / 127.x / ::1 は対象外）。
- CI と release の action はコミット SHA で固定し、`actions/checkout` は `persist-credentials: false`。Bun は `1.4.4` に固定（「CI」の節）。
- バイナリは vault の `.obsidian/plugins/mcp-tools/bin/` に置く。自分の vault は git 管理だが `.gitignore` が `.obsidian/` を除外しているので、同期経由で差し替えられることはない。`.obsidian/` を同期対象に入れる場合は `bin/` を外すこと。

## 開発フロー

### 前提ツール

- ランタイム/バンドラは Bun のみ（`mise.toml`: `bun = "latest"`、README は v1.1.42 以上）。Node は使わない。
- このマシンの bun は 1.4.0（2026-10-27 確認）。CI と release は 2026-11-04 から `1.4.4` に固定（それまでは `latest`）。`bun.lock` の GitHub 依存 3 件の integrity ハッシュはすでに lock に入っていて、`bun install` で中身の差分は出ない（以前は 1.4 が毎回追記していた）。`git status` に `bun.lock` が出ても改行コードの違いだけのことがあり、そのときは `git checkout -- bun.lock` で戻す。
- `.claude/worktrees/` 下の worktree には `node_modules` が無く、そのままだと `shared` がリポジトリ本体の `node_modules/shared`（本体の `packages/shared` への junction）に解決される。worktree で `packages/shared` を変えても `bun run check` / `bun test` / ビルドは本体の古い `shared` を見て通ってしまう。worktree ではまず `bun install` し（`bun.lock` の差分は `git checkout -- bun.lock` で戻す）、`node_modules/shared` が worktree 側を指すことを確かめる。
- TypeScript は 2 系統ある（2026-11-06 から）。型チェックの `tsc` は TypeScript 7（Go 製のネイティブ版）で、`packages/*` の devDependencies の `typescript: ^7`（各パッケージの `node_modules/typescript` に入る）。TS 7.0 には従来の JS API が無く（`typescript` を `require` しても `version` しか返らない）、API を使う typescript-eslint（peer `<6.1.0`）と svelte-preprocess（`.svelte` の `<script lang="ts">` の変換。peer `^5 || ^6`）は TS 6 が要る。そのためルートの devDependencies に `"typescript": "npm:@typescript/typescript6@^6.0.2"`（TS 6 の API を再 export する互換パッケージ。bin は `tsc6`）を置き、ルートの `node_modules/typescript` を TS 6 にしている。これを外すと、bun が peer 用に lock の古い版を黙って入れ子にする。TS 6 で変わった既定に合わせ、各 `tsconfig.json` に `types`（`["bun"]`、プラグインは `["bun", "node"]`）を書いた（TS 6 から既定が `[]` で、`@types/*` は自動では読まれない）。プラグインの `baseUrl` も消した（TS 7 で削除）。`src/...` で始まっていた import は `$/...`（`paths`）にした。Bun のバンドラも `baseUrl` で解決していたので、`src/...` の import を書くとビルドで壊れる。移行の前後で `main.js` のハッシュは同一。typescript-eslint と svelte-preprocess が TS 7 の API に対応したらルートの `typescript` を外す。
- Windows で `link` スクリプトを使う場合、`symlinkSync(..., "dir")` はシンボリックリンク作成権限が要る。権限がなければ後述のコピー方式にする。

### ルートの scripts（`package.json`）

`check` / `dev` / `release` / `zip` はすべて `bun --filter '*' <script>` で各パッケージへ委譲。`lint` だけはルートで `eslint` を 1 回走らせる（設定はルートの `eslint.config.mjs`。後述）。ルートに `build` と `test` は**存在しない**（README の `bun run build` はルートでは動かない）。パッケージ単位で実行する。

### ビルド

```bash
bun install
```

Obsidian プラグイン（`packages/obsidian-plugin`）:

```bash
cd packages/obsidian-plugin && bun run build
```

`build` = `bun run check && bun bun.config.ts --prod`。型チェック後、リポジトリ直下に `main.js` が出る。`dev` は watch。以前必須だった環境変数 `GITHUB_DOWNLOAD_URL` / `GITHUB_REF_NAME` は、ダウンロード機能と一緒に 2026-11-04 に不要になった。`bun.config.ts` の Svelte の `dev` フラグが逆（`dev: isProd`）で本番ビルドが開発モードになっていたのも同日に直した（`main.js` は約 0.47 MB）。

MCP サーバ（`packages/mcp-server`）:

```bash
cd packages/mcp-server && bun run build:windows
```

`dist/mcp-server-windows.exe` が出る（`--compile --minify --target=bun-windows-x64-baseline`）。`build` はホスト向け `dist/mcp-server`、`dev` はリポジトリ直下 `bin/mcp-server` へ watch ビルド（`bin/` は gitignore 済み）。

### テスト・型チェック

```bash
cd packages/mcp-server && bun test
```

テストは `packages/mcp-server`（`src/shared/*.test.ts` と `src/features/**/*.test.ts`。`packages/shared` のテストもここに置く）と `packages/obsidian-plugin`（`src/features/**/*.test.ts`、`cd packages/obsidian-plugin && bun test src`）にある。単一ファイルは `bun test src/shared/parseTemplateParameters.test.ts`。型チェックはルートで `bun run check`（全パッケージの `tsc --noEmit`。tsc は TypeScript 7。「前提ツール」の節）。obsidian-plugin の `tsconfig.json` は 2026-10-27 まで `include` が `src/*.ts`（サブディレクトリを含まない）で、`.svelte` からしか読まれない `.ts`（`openFolder.ts`、`confirmIndexing.ts`）とテストが型チェックから漏れていた。`src/**/*.ts` に広げ、そのとき出たテストの型エラー 2 件を直した。`makeRequest.test.ts` は `Bun.serve` でスタブ API を立て `OBSIDIAN_PORT` でそこへ向けるので、Obsidian が起動していなくても動く。

現状 mcp-server は 184 件（18 ファイル）、obsidian-plugin は 111 件（13 ファイル）がすべて通る（2026-11-04 確認。MCP SDK 1.32.2 / arktype 2.2.9）。以前は `parseTemplateParameters.test.ts` の 4 件が失敗していた。原因は 2 つ: (1) テストが古い関数名 `tp.user.promptArg(...)` のままで、実装と `main.ts` が Templater に注入する `tp.mcpTools.prompt(...)` に合っていなかった（テストを直した）。(2) `parseTemplateParameters.ts` の `TEMPLATER_END_TAG` が `g` フラグ付きで、ループ内の `.test()` が `lastIndex` を持ち越すため、1 つのノートに複数の Templater タグがあると 2 つ目以降の `tp.mcpTools.prompt` が拾われなかった（実装のバグ。`g` を外した）。

### CI（`.github/workflows/ci.yml`）

`main` への push、PR、手動実行（`workflow_dispatch`）で走る。`.md` と `docs/` だけの変更では、push は `paths-ignore` でワークフローごと走らず、PR は `changes` ジョブ（PR の変更ファイルを `gh api` で見る）が判定して `audit` / `linux` / `windows` を `if` で skip する。`main` の ruleset「require CI」が `linux` と `windows` を必須チェックにしているので、PR でワークフローごと止めるとチェックが報告されず、ドキュメントだけの PR が「Expected — Waiting for status」のままマージできなかった（2026-12-01、PR #33）。`if` で skip したジョブは必須チェックを満たす。Bun は `release.yml` と同じく `1.4.4` に固定。action はタグではなくコミット SHA で固定し（タグは付け替えられるため。行末のコメントが版）、Dependabot が SHA ごと更新する。`actions/checkout` は `persist-credentials: false`（後続のステップに `GITHUB_TOKEN` を残さない）。3 ジョブ：

- `audit`（ubuntu）: `bun audit` を回し、1 件でもあれば `::error::` を出して失敗する（2026-10-27 に報告だけから切り替えた）。全文はジョブの Summary に出る。新しい advisory で落ちても型チェックやテストの結果が見えるよう、別ジョブにしてある。`bun audit` は `bun.lock` だけを読むので `bun install` はしない。advisory は時間とともに増えるので、コードを変えていない PR（Dependabot など）でもこのジョブだけ落ちることがある。
- `linux`（ubuntu）: `bun install --frozen-lockfile` → `bun run check` → `bun run lint` → 両パッケージの `bun test` → プラグインのビルド → `build:linux` して `--version` がルート `package.json` の版と一致するか確認。
- `windows`: 両パッケージの `bun test` → プラグインのビルド → `build:windows` して `--version` を確認 → `main.js` / `manifest.json` / `packages/mcp-server/dist/mcp-server-windows.exe` を artifact `mcp-tools-windows-<sha>`（14 日保持）に上げる。vault へ手で置くときはここから取ってよい（exe は `bin/mcp-server.exe` にリネーム）。

`release.yml`（タグの push で走る）は、型チェックと両パッケージのテストが通ってから `bun run release`（全プラットフォームのバイナリ、プラグインの `main.js` と zip）→ Linux バイナリの `--version` がタグと一致するか確認 → attestation → `softprops/action-gh-release` で Release を作って成果物を上げる。Release の本文は、そのタグの `CHANGELOG.md` へのリンクと attestation の案内に、GitHub が自動生成する PR 一覧（`generate_release_notes`）が続く。0.3.0 は本文に CHANGELOG へのリンクが無かったので、公開後に `gh release edit` で破壊的変更とインストール手順を先頭に足した。リリースを切る前に `CHANGELOG.md` に項を足すこと。以前は最初に空の Release を作り、テストなしでビルドし、本文の取得と再アップロードに `actions/github-script` と `ncipollo/release-action` も使っていた（書き込み権限を持つサードパーティ action を 1 つに減らした）。mcp-server のテストは `bun run test`（シェルの `**` 展開に依存）ではなく `bun test` を直接呼ぶ。`verify:paths` / `verify:semantic` は実機の Obsidian と API キーが要るので CI では回さない。

### 依存と脆弱性

- `bun audit`（CI の `audit` ジョブ。1 件でもあれば失敗）: 導入時（2026-10-27）は 135 件（critical 2、high 60、moderate 55、low 18）。PR #7 の minor / patch 更新で 131 件、test-site の削除で 75 件（critical 2、high 41、moderate 26、low 6）、`obsidian-local-rest-api` を 5.3.0 に上げて 51 件（critical 2、high 31、moderate 14、low 4）、次の対応で 0 件になった（2026-10-27）。0 件になったので CI を失敗扱いに切り替えた。
  - 51 件はどれも配布物（`main.js` と mcp-server の exe）に入っていなかった。経路は、obsidian-plugin の `express` 4（型しか使っていない）、MCP SDK → express 5（mcp-server は `server/index.js`・`server/stdio.js`・`types.js` しか import せず express を読まない）、使っていない ESLint（`@typescript-eslint/*` 5.29.0 → eslint 8）、`archiver`（`bun run zip` 用）、`npm-run-all`（`release` の `run-s`）→ `shell-quote`。
  - `bun audit fix` で範囲内の版に上げた（44 件）。obsidian-plugin の `dependencies` から `express` を外し、devDependencies に `@types/express@^4.17.25` を入れた（`Request` / `Response` の `import type` にしか使っていない。外す前後で `main.js` のハッシュは同一）。`bun update shell-quote` で 1.12.0 にした（`audit fix` は 1.9.0 を選ぶが、1.9.0 には別の critical（< 1.11.0）が残る）。
  - `@types/express` は 4 のまま（2026-11-06、PR #14 を閉じた）。Local REST API は実行時に Express 4 で動き（vault の 5.5.2 の `main.js` に Express 4 にしかない `lazyrouter` がある）、npm パッケージ `obsidian-local-rest-api` 5.3.0 の peer も `@types/express ^4`。`addRoute()` が返す `IRoute` は peer 側の Express 4 の型なので、こちらを 5 にすると `main.ts` でハンドラの `Request` の型が合わない。`.github/dependabot.yml` で `@types/express` の major 更新を無視している。`obsidian-local-rest-api` の peer が ^5 になったら外す。
  - `bun audit` は依存に入っているパッケージの全版を並べるので、該当範囲外の版（例: proxy-addr 2.0.8、qs 6.17.0）も表示に混ざる。
  - 2026-10-30 公開の 2 件（moderate）で 2026-11-04 に `audit` が落ちた（PR #18）: `minimatch` < 11.0.1 の DoS（GHSA-g3hv-75wg-m249）と `glob` 9.0.0〜14.0.1 の AbortSignal 無視（GHSA-3g3m-2fjr-6pw4）。経路は ESLint（`@eslint/eslintrc` → minimatch 3）、typescript-eslint（minimatch 10）、`archiver` → `archiver-utils` → glob 10 で、どれも開発用で配布物には入らない（`main.js` に minimatch / glob は含まれない）。修正版は minimatch 11.0.1 / glob 14.0.2 だけで旧系列へのバックポートはなく、最新の eslint 10.14、typescript-eslint 8.72、archiver 8 も minimatch ^10 に依存しているので、上げても消えない。ルート `package.json` の `overrides` で `glob: ^14.0.3`、`minimatch: ^11.0.4` に固定した。メジャーを飛ばすので、ESLint がわざと置いた `no-floating-promises` 違反を検出すること（ファイル照合が壊れていないこと）と、`bun run zip` が動くことを確認した。依存元が minimatch ≥ 11.0.1 / glob ≥ 14.0.2 を要求するようになったら `overrides` を外す。
  - 2026-11-06 に archiver を 8.0.0 に上げた（PR #15）。8 は `archiver-utils` を使わなくなり、glob は依存ツリーから消えた（`overrides` の `glob` は今は何にも効いていない。消してもよい）。8 は ESM で `create(format, options)` が無くなり、形式ごとのクラス（`new ZipArchive(options)`）になったので `scripts/zip.ts` を合わせた。CI は `bun run zip` を回さないので、archiver を上げるときは手元で `bun run zip` を確かめる。
  - 2026-11-06 に eslint を 10.14.0 に上げた（PR #22）。10 は `@eslint/eslintrc` を使わなくなり、上の minimatch 3 の経路は消えた。ただし eslint 10 自身が minimatch ^10.2.6、typescript-eslint が ^10.2.2 を要求するので、`overrides` の `minimatch` はまだ要る。flat config だけを使っているので設定の変更は不要だった。上げたあと、両パッケージにわざと置いた `no-floating-promises` / `await-thenable` 違反を検出すること（minimatch 11 でもファイル照合が壊れていないこと）、`bun run check`・両パッケージのテスト・`bun audit` が通ることを確かめた。
  - 2026-11-16 に Dependabot の PR #27（typescript-eslint / prettier の patch）で `audit` が落ちた。原因は PR ではなく、MCP SDK → `@hono/node-server` 2.1.5（< 2.1.6、2 件）と `hono` 4.13.14（≤ 4.13.15 / < 4.13.16、5 件）に新しく公開された advisory 7 件（moderate 6、low 1）で、main でも同じく出ていた。hono を使うのは SDK の `server/streamableHttp.js` だけで、mcp-server が import する `server/index.js`・`server/stdio.js`・`types.js` からは届かず、exe にも含まれない。SDK の範囲（`@hono/node-server` `^1.19.9 || ^2.0.5`、`hono` `^4.11.4`）内なので、`bun update hono @hono/node-server` で 2.1.8 / 4.13.19 に上げて解消した（`overrides` は不要。lock の 2 行だけ変わり、ルート `package.json` は変わらない）。
  - 2026-12-01 に PR #30 のマージ直後の main で `audit` が落ちた。原因は PR ではなく、同日公開の `cross-spawn` 7.0.0〜7.0.x の advisory（critical、GHSA-ghv9-86vm-4v8m、Windows でバッチファイルを起動するときのコマンドインジェクション）。経路は MCP SDK（`client/stdio.js` だけが使う。mcp-server は import しないので exe には入らない）、eslint、npm-run-all2 で、どれも `^7.0.x` の範囲なので `bun update cross-spawn` で 7.1.2 にして解消した（lock の 1 行だけ）。
  - 2026-12-07 の Dependabot の PR #37 / #38 / #39 で、3 本とも `audit` が落ちた。原因は PR ではなく、`minimatch` 11.0.4 に新しく公開された advisory 3 件（high 1: GHSA-cf2h-pxjq-68xw、11.0.0〜11.0.6 の長いワイルドカードでの二次的なコンパイル時間、moderate 2: GHSA-c859-jr93-m5j4 と GHSA-hqmv-qgp3-jx75、≤ 11.0.7）で、main でも同じく出ていた。経路は ESLint、typescript-eslint、archiver → `readdir-glob` で、どれも開発用（`main.js` と exe には入らない）。`overrides` の `^11.0.4` の範囲内なので `bun update minimatch` で 11.0.12 にして解消した（lock の 2 行だけ。依存の `@isaacs/nonrecursive-glob-match` も 1.1.0 に上がる）。ESLint がわざと置いた `no-floating-promises` 違反を両パッケージで検出すること、`bun run zip` が動くことを確かめた。
  - 2026-12-24 に PR #53 で `audit` が落ちた。原因は PR ではなく、`hono` 4.13.26 未満に新しく公開された advisory（low、GHSA-fchq-xxfc-3c5m、AWS Lambda アダプタの `Host` ヘッダ）。経路は 11/16 と同じ MCP SDK → `@hono/node-server` → `hono` で、mcp-server が import する範囲からは届かない。`bun update hono` で 4.13.28 にして解消した（lock の 1 行だけ）。
  - 2026-12-31 に PR #59 で `audit` が落ちた。原因は PR ではなく、`minimatch` 11.0.12（< 11.0.25）と `@isaacs/nonrecursive-glob-match` 1.1.0（≤ 1.1.10）に新しく公開された advisory（moderate 4 件）。経路は上と同じ開発用のもの。`bun update minimatch` で 11.0.31 / 1.1.14 にして解消した（lock の 3 行だけ。`brace-expansion` も 5.1.6 に上がる）。ESLint がわざと置いた違反を検出することと `bun run zip` が動くことを確かめた。
- ESLint（2026-10-27 に導入。2026-11-06 に 9 から 10 へ）: ルートの devDependencies に `eslint` 10 と `typescript-eslint` 8（8.72 の peer は `eslint ^8.57 || ^9 || ^10`）、設定はルートの `eslint.config.mjs`、`bun run lint` で全パッケージの `packages/*/src/**/*.ts` を見る（`.svelte` は対象外）。型情報を使う（`projectService` で各パッケージの `tsconfig.json` を読む）ルールのうち、**tsc では見つからない Promise の扱い漏れ**に絞って `no-floating-promises` / `no-misused-promises` / `await-thenable` / `no-base-to-string` の 4 つだけを有効にしている。`recommendedTypeChecked` を丸ごと当てると 47 件中の大半が `any`・空の型・未使用変数で、ひとりで回すには割に合わなかった。テストでは `await-thenable` を外している（bun:test の型定義は `expect(...).rejects` の matcher を `void` と書いているが、`await` を付けるのが正しい書き方なので誤検知になる）。
  - 導入時に直したもの: `status.ts` の `getLocalRestApiKey()` に `await` が無く、`if (!apiKey)` が常に偽で、Local REST API に API キーが無くても設定画面が `no api key` を出さなかった（実際のバグ）。ほかに、`main.ts` の `lastValueFrom(...).then(...)` に `.catch` を付けた、Local REST API のルートに渡す async ハンドラを `void` で包んだ（どちらも中で例外を捕まえて応答を返す）、mcp-server の SIGINT ハンドラで `close()` が失敗しても終了するようにした、テストの `server.stop(true)` を `await` した。
  - 上流から残っていた `packages/obsidian-plugin/.eslintrc` / `.eslintignore` と `@typescript-eslint/*` 5.29.0 は、`lint` スクリプトも CI のステップも無く一度も実行されていなかったので削除した。
- `run-s` はルートの devDependency `npm-run-all2`（2026-10-27 に、2018 年の 4.1.5 で更新の止まった `npm-run-all` から置き換えた。コマンド名は同じ）。mcp-server の `release` は `run-s 'build:*'` と glob を**引用符で囲む**。囲まないと `bun run` のシェル（Bun Shell）が `build:*` を自分でファイル名として展開しようとして `no matches found: build:*` で落ち、`run-s` まで届かない。囲む前は `bun run release`（= `release.yml`）でバイナリを作れない状態だった。`release.yml` はこの fork では 0.3.0（2026-12-01）で初めて走り、成功した。
- mcp-server の `package.json` にあった `zod` はコードのどこからも import されていなかったので外した（2026-10-27）。`@modelcontextprotocol/sdk` 1.32 は自分の依存として zod 4 を持つ。
- Dependabot（`.github/dependabot.yml`）: `bun`（ルートの `bun.lock` 1 つでワークスペース全体）と `github-actions` を毎週月曜（JST）に更新。bun の minor / patch は 1 本の PR にまとめ、major は個別。actions は全部まとめて 1 本。**fork では `dependabot.yml` を置くだけでは version updates が動かない**。GitHub の仕様で、リポジトリの Insights → Dependency graph → Dependabot（`https://github.com/DJMIMA/obsidian-mcp-tools/network/updates`）で明示的に有効にする必要がある。2026-10-27 に有効化した。状態と各回のログもこのページで見られる。minor / patch の PR でも中身は大きいことがある（初回は `@modelcontextprotocol/sdk` 1.0.4 → 1.32.2、`arktype` 2.0.0-rc.30 → 2.2.9 が入り、arktype の型変更で `bun run check` が落ちた）。型チェックは `linux` ジョブにしかないので、`windows` だけ通っている PR は型が壊れていることがある。
- リポジトリの Dependabot alerts（vulnerability alerts）は 2026-10-27 に有効化した。ただし GitHub の dependency graph は `bun.lock` を読まず、各 `package.json` の直接依存を範囲指定のまま拾うだけ（GraphQL の `dependencyGraphManifests` で確認）。推移的な依存（`proxy-addr`、`node-forge` など）はアラートに出ないので、そこは `bun audit` で見る。自動のセキュリティ修正 PR（automated security fixes）は無効のまま。
- npm パッケージ `obsidian-local-rest-api` 2.5.4（< 4.1.3）の「URL エンコードした `%2F` による `/vault/` のパストラバーサル」アラート（high）は、2026-10-27 に依存を `^5.3.0` に上げて解消した。2.5.4 は `main` が Local REST API 本体のバンドル（`main.js`）で、`getAPI` を import するだけで本体のリクエストハンドラや node-forge ごと本プラグインの `main.js` に入っていた（実行はされないが脆弱なコードを同梱していた。`main.js` は約 1.59 MB）。5.x の npm パッケージは `publicApi.js` / `publicApi.d.ts` だけの軽量版で、`main.js` は約 0.50 MB になり、node-forge 等は消えた。`bun audit` は 75 件 → 51 件（critical 2、high 31、moderate 14、low 4）。5.x の `getAPI` は本体の `getPublicApi(manifest)` を呼ぶだけで 2.5.4 と同じ経路。本体が無ければ `undefined` を返す（`loadLocalRestAPI` は `!!api` で判定しているのでそのまま動く）。peer dependency の `zod ^3.25.76` は型の import だけで、こちらには zod 4 が入っているため `bun install` が警告を出すことがあるが、`skipLibCheck` で型チェックは通る（もう 1 つの peer の `@types/express ^4` は、`express` を外したときに devDependencies に入れたので満たしている）。
- ルート `package.json` にあった `patchedDependencies`（`svelte@5.16.0` 用、svelte の `default` をクライアント版に向けるパッチ）と `caniuse-lite` は 2026-10-27 に外した。パッチは 2025-01 の `87b24a5` で svelte を上げ `bun.config.ts` に `conditions: ["browser", ...]` を足して以来当たっておらず、`caniuse-lite` は依存元が無かった（test-site の browserslist 用と思われる）。外す前後で `main.js` のハッシュは同一。
- MCP SDK 1.32 / arktype 2.2 で `tools/list` の inputSchema の書き方が変わった（`$schema`: draft 2020-12 が付く、`anyOf` が `enum` / `type` になる）。ツールと引数の顔ぶれ、エラー応答の文言は 1.0.4 / rc.30 のときと同じ（2026-10-27 に旧バイナリと比較）。未知のツールの JSON-RPC エラーは `MCP error -32600: MCP error -32600: Unknown tool: ...` と接頭辞が二重になるが、以前から。
- arktype を 2.2.10 から 3.0.2 に上げた（2026-12-09、Dependabot の PR #39）。3 はエラー文から値を落とした（`limit must be an integer from 1 to 50 (was 51)` の `(was 51)` が付かなくなる。arktype の移行ガイドに明記）。フィールドのパスと許される範囲は残るので、LLM が引数を直す手がかりとしては足りると判断し、`(was X)` を見ていたテスト 4 件（`semantic-search/index.test.ts` の 3 件、プラグインの `searchHandler.test.ts`）は値の確認を外した。`ToolRegistry.list()` の `toJsonSchema().const` に付けていた `@ts-expect-error` は、3 の型が `.const` を持つようになったので不要になった。本リポジトリが使う API（`instanceof type.errors` と `.summary`、`assert`、`toJsonSchema`）は 3 でもそのまま動く。2 で使えた `out[0]`・`error.problem`・`out.byPath` などは 3 で `out.issues`・`error.message`・`byPath(out)` に変わったので、エラーの中身を個別に読むコードを書くときは注意。`tools/list` の inputSchema は 18 ツールの説明文 46 種が 2 のときと同じで、書き方だけが変わった（単一リテラルの union が `anyOf` + `const` の並びから `type: "string"` + `enum` に、union の各枝に繰り返していた説明が親に 1 回だけ。全体で約 26% 小さい）。プラグインの `main.js` は約 0.48 MB から約 0.70 MB に増えた（arktype のパーサが同梱される。`@ark/aot` の事前コンパイルで減らせるが未導入）。上げたあと `verify:paths` 190/190、`verify:semantic` 48/48 PASS（実機に置いたプラグインは arktype 2 のままで、サーバ側だけの確認）。

### vault へのインストール（Windows、この fork の運用）

プラグイン本体は `<vault>/.obsidian/plugins/mcp-tools/` に `main.js` と `manifest.json` があればよい（`manifest.json` の `id` は `mcp-tools`）。2 通り：

- symlink: `cd packages/obsidian-plugin && bun run link <vault>/.obsidian`（`scripts/link.ts`。リポジトリ直下を `<vault>/.obsidian/plugins/mcp-tools` としてリンクする。以後は `bun run build` するだけで反映）
- コピー: リポジトリ直下の `main.js` と `manifest.json` を `<vault>/.obsidian/plugins/mcp-tools/` に置く。

`styles.css` はリポジトリに存在せず、プラグインの動作にも不要。`scripts/zip.ts` は以前 `packages/obsidian-plugin/` 直下の `main.js` と存在しない `styles.css` を探していたので、2026-11-04 にリポジトリ直下の `main.js` / `manifest.json` を入れ、`styles.css` はあれば入れるように直した（`bun run zip` で確認）。

MCP サーバは自前ビルドを手で配置する（設定画面のダウンロード機能は削除済み）：

1. `dist/mcp-server-windows.exe` を `<vault>/.obsidian/plugins/mcp-tools/bin/mcp-server.exe` にコピー（`status.ts` の `getInstallPath()` がこの場所を見て、`--version` の出力と `manifest.version` を比較する）。
2. 設定画面の「Register in Claude Desktop」を押す（バイナリが見つかっているときだけ出る）か、`%APPDATA%\Claude\claude_desktop_config.json` に以下を手で書く（`services/config.ts` が書くものと同形式）：

```json
{
  "mcpServers": {
    "obsidian-mcp-tools": {
      "command": "<vault>\\.obsidian\\plugins\\mcp-tools\\bin\\mcp-server.exe",
      "env": { "OBSIDIAN_API_KEY": "<Local REST API のキー>" }
    }
  }
}
```

3. Obsidian で再読み込み（プラグインを一度無効化→有効化、または Obsidian 再起動）。プラグインはロード後 5 秒間 200ms 間隔で Local REST API を探す（`shared/index.ts` の `loadLocalRestAPI`）ので、Local REST API が先に有効になっていること。
4. Claude Desktop を再起動して MCP サーバを再起動させる。

### 疎通確認

バイナリを介さず直接サーバを立てて確認する：

```bash
cd packages/mcp-server && OBSIDIAN_API_KEY=<key> bun run inspector
```

（`npx @modelcontextprotocol/inspector bun src/index.ts`。PowerShell なら `$env:OBSIDIAN_API_KEY="<key>"; bun run inspector`）。まず `get_server_info` を叩き、`authenticated: true` と Local REST API の `versions.self` を確認する。

Claude Code のこのプロジェクトに `obsidian-mcp-tools` MCP サーバが接続されている場合は、`mcp__obsidian-mcp-tools__get_vault_file` 等を直接呼んで検証できる。ただしそれは Claude Desktop 設定に書かれた（= 現在配置済みの）バイナリの動作であり、ビルドし直したら再起動するまで反映されない。

ログ（`packages/shared/src/logger.ts` の `getLogFilePath`）: Windows では `%USERPROFILE%\AppData\Local\Logs\Claude\mcp-server-obsidian-mcp-tools.log`。既定は INFO で、調べるときは Claude Desktop 設定の `env` に `"OBSIDIAN_MCP_LOG_LEVEL": "DEBUG"` を足す。DEBUG でもツール名・所要時間・成否だけでノートの中身は書かない（「ログにノートの中身を書かない」の節）。プラグイン側は本番ビルドでは `console` に出し、開発ビルドのときだけ同ディレクトリの `obsidian-plugin-mcp-tools.log` に書く。`constants/index.ts` の `LOG_PATH`（`%APPDATA%\obsidian-mcp-tools\logs`）は UI 表示用の値で、実際の書き込み先と一致していない。

## 検証用の vault パス条件

vault 内パスを扱うツール（`get_vault_file` / `create_vault_file` / `append_to_vault_file` / `patch_vault_file` / `delete_vault_file` / `list_vault_files` / `show_file_in_obsidian` / `execute_template`）を触ったら、必ず次の 5 パターンすべてで読み書きを通す。どれか 1 つでも抜くと今回のバグを再び見逃す。

| # | パターン | 例 |
|---|---|---|
| a | ルート直下 | `note.md` |
| b | ASCII のみのサブディレクトリ | `projects/note.md` |
| c | スペースを含むディレクトリ名 | `My Notes/note.md` |
| d | 日本語ディレクトリ名 | `日記/2026-09-03.md` |
| e | 3 階層以上のネスト | `a/b/c/note.md` |

各パターンで最低限 `get_vault_file` → `create_vault_file`（または `append_to_vault_file`）→ `get_vault_file` で往復し、`list_vault_files` で親ディレクトリを列挙して見えることを確認する。失敗時のメッセージには `Request: <METHOD> <URL>` の行が入るので、パスがどうエンコードされたかがそのまま読める。

この 5 パターンを自動で回すスクリプトがある：

```bash
cd packages/mcp-server && bun run build:windows && bun run verify:paths
```

`scripts/verify-paths.ts` は `dist/mcp-server-windows.exe` を Claude Desktop と同じ stdio で起動し（引数で別バイナリを指定可）、API キーと vault の場所を `%APPDATA%\Claude\claude_desktop_config.json` から読む（キーは出力しない）。各パターンで get / create / append / patch（ASCII 見出し・日本語見出し・配列 target・frontmatter・`delete`）/ `show_file_in_obsidian` → `patch_active_file` / frontmatter にリスト・数値・真偽値を入れて `get_vault_file` と `get_active_file` の `format: "json"` / list（末尾 `/` あり・なし）/ delete を回す。vault の `_mcp-tools-test/` 以下とルートの `_mcp-tools-test-root.md` に書いて消し、残った空ディレクトリはディスク上で直接削除する。`show_file_in_obsidian` を使うので Obsidian にテストファイルのタブが 6 つ開いたまま残る（ファイル自体は削除済み）。Obsidian と Local REST API が起動していること。結果は Markdown の表で出る。第 1 フェーズのあと、`_mcp-tools-test/日記/_patch_headings.md` で H2 以下の見出し解決を回す第 2 フェーズ（前節）、さらに失敗メッセージを確かめる第 3 フェーズが続く。第 3 フェーズは原因が設定側なので**ケースごとにサーバプロセスを起動し直す**（`callWithEnv`）: 誤った API キー → `Authentication failed`、閉じているポート（`OBSIDIAN_PORT=27199`） → `Cannot reach Obsidian Local REST API`、存在しないパス → `File not found: <パス>`、未知のツール → JSON-RPC エラーのまま。どのケースでも実際の API キーが出力に含まれないことを検査する。2026-10-27 時点で 179/179 PASS（MCP SDK 1.32.2 / arktype 2.2.9 のバイナリ）。2026-11-04 に第 4 フェーズ（安全策）を足した: `..` で別エンドポイントに届かない、`.obsidian` を読めない、`Prompts/` に書けない、テンプレートフォルダ外のノートを `execute_template` で実行できない、`Prompts/` のテンプレートは引数付きで実行でき、その出力を `Prompts/` には保存できない、`fetch` で `file://` を読めない。`Prompts/` のテンプレートは MCP から書けないので、スクリプトがディスクに直接置き（Obsidian が索引するまで最大 10 秒待つ）、終わったら消す。`Prompts/` が元から無ければフォルダも消す。同じコミットのプラグインを配置してから回すこと（古いプラグインには `/mcp-tools/protected-folders` が無く、書き込みが全部拒否される）。2026-11-04 時点で 190/190 PASS（Local REST API 5.5.2、Obsidian 1.15.0、Templater 2.26.0）。2026-11-06 の依存更新（svelte 5.57.3、archiver 8、TypeScript 7 での型チェック）のあとも、同じ環境で 190/190 PASS。

意味検索は `cd packages/mcp-server && bun run build:windows && bun run verify:semantic` で確かめる。索引が作成済み（設定画面で `ready`）であること。上の 5 パターンに固有の話題のノートを作り、差分更新を待ってから言い換えた検索語で当たるか、`folders` / `excludeFolders` の絞り込み、`limit` の範囲外が `isError` になるか、更新・削除が結果に反映されるかを回す。長い節（約 2,100 字）が既定の 300 字で切れ、`maxTextChars` の 100 / 0 / 5000 / 範囲外が期待どおりかも確かめる（設定の "Max characters per search result" が 300 であること）。2026-10-06 時点で 48/48 PASS、2026-11-04（セキュリティ修正後のバイナリとプラグイン）も、2026-11-06（依存更新後）も 48/48 PASS。`_mcp-tools-test/` を除外フォルダに入れていると全部失敗する。

## バージョン整合

| ファイル | 役割 |
|---|---|
| `package.json`（ルート） | 唯一の入力。`version` を `packages/mcp-server/src/features/version/index.ts`（`--version` の出力）と `scripts/zip.ts`（zip 名）が読む |
| `manifest.json`（ルート） | Obsidian が読む。`version` は package.json と同値に保つ。`minAppVersion` は `1.11.4`（意味検索の API キーを `SecretStorage` に置くため） |
| `versions.json`（ルート） | `{ "<plugin version>": "<minAppVersion>" }` の対応表。Obsidian のプラグイン更新判定用 |

- `bun run version [patch|minor|major]`（`scripts/version.ts`）が package.json → manifest.json → versions.json の順に更新し、`git add` / `commit` / `tag` / `push` / `push origin <tag>` まで一括で行う。作業ツリーが clean で `main` にいないと止まる（`FORCE=true` で回避）。タグ push で `.github/workflows/release.yml` が走り、全プラットフォームのバイナリと plugin zip を GitHub Release に上げる。push 先はどちらも `origin`（このフォーク）。
- `bun run version` は `main` に直接コミットするので PR を通らない。0.3.0 は、3 ファイルの版と `CHANGELOG.md` を PR（#34）で変えてマージし、そのあと `main` の先頭に `git tag 0.3.0` して `git push origin 0.3.0` した。タグは `v` を付けない（`release.yml` が Linux バイナリの `--version` とタグ名を比べる）。
- Obsidian のプラグイン更新確認は `obsidianmd/obsidian-releases` の `community-plugins.json` に載っているプラグインだけが対象。`mcp-tools`（上流）は 2026-12-01 時点で載っていないので、版を上げても上流版で上書きされる心配はない。
- プラグインは起動時に `bin/mcp-server.exe --version` の出力と `manifest.version` を semver 比較し、サーバが古ければ `outdated` と表示する（`services/status.ts`）。自前ビルドのバイナリでもルート package.json の版が焼き込まれるので、プラグインとサーバを同じコミットからビルドすれば一致する。
- MCP クライアントに見えるサーバの版（`initialize` の `serverInfo.version`）は、`features/core/index.ts` が `getVersion()` でルート package.json の版を渡している。0.3.0 より前は `"0.1.0"` の固定文字列だった。
- Local REST API 側: プラグインは npm パッケージ `obsidian-local-rest-api` ^5.3.0（lock: 5.3.0）を `getAPI` と型のためだけに依存している。**実行時に必要な Local REST API の版はコード上どこにも検査・固定されていない**。manifest の `minAppVersion` は `1.11.4`。
