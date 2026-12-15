# MCP Tools for Obsidian（個人フォーク）

[![CI](https://github.com/DJMIMA/obsidian-mcp-tools/actions/workflows/ci.yml/badge.svg)](https://github.com/DJMIMA/obsidian-mcp-tools/actions/workflows/ci.yml)
[![License](https://img.shields.io/github/license/DJMIMA/obsidian-mcp-tools)](LICENSE)

[English](README.md) | 日本語

> [!Note]
> これは [jacksteamdev/obsidian-mcp-tools](https://github.com/jacksteamdev/obsidian-mcp-tools) の**個人フォーク**です。上流は作者によって archive され、更新が止まっています。
>
> - 自分の vault で動かすために手を入れたもので、メンテナはひとりです。
> - Obsidian の Community Plugins には出していません。上流版（ストアにある MCP Tools）とは別物です。
> - 上流への PR や同期は行いません。Issue や PR への対応も約束できません。
> - 動作を確認しているのは Windows + Claude Desktop だけです。

Claude Desktop などの MCP クライアントから、[Model Context Protocol](https://modelcontextprotocol.io/introduction) を通して Obsidian の vault を読み書き・検索するためのツールです。次の 2 つでできています。

1. **Obsidian プラグイン**: 設定画面、意味検索の索引作り、Templater の実行、Local REST API へのルート追加を受け持つ。
2. **MCP サーバ**（単一バイナリ）: MCP クライアントが起動し、[Local REST API](https://github.com/coddingtonbear/obsidian-local-rest-api) プラグイン経由で vault にアクセスする。

プラグインとサーバは直接は通信しません。サーバは Local REST API に HTTPS で接続し、プラグインはその Local REST API にルートを追加しています。

## 上流からの主な変更点

細かい経緯と理由は [CLAUDE.md](CLAUDE.md) に書いてあります。

### 機能

- **意味検索を自前の埋め込み索引に置き換えた**。Smart Connections には依存しません。Cohere（`embed-v5.0-fast` など）か OpenAI 互換の `/embeddings` API を使い、見出しごとの節を埋め込みます。索引は vault 内（`.obsidian/plugins/mcp-tools/semantic-index/`）に置き、ノートの変更を検知して差分更新します。API キーは Obsidian の SecretStorage に保存します。
- 検索結果は 1 ノートあたりの件数（既定 2 節）と本文の長さ（既定 300 字）を制限し、`search_vault_smart` の 1 回の呼び出しが大量のトークンを使わないようにした。
- 指定した見出しの下の節（`See also` や `References` のような、どの検索語にもそこそこ似てしまうリンクの一覧など）を検索結果から外せる。設定画面か、検索ごとに `filter.excludeHeadings` で指定する。
- 検索語を索引とは別のモデルで埋め込める。Cohere の Embed 5 は Pro と Fast が同じ埋め込み空間を共有するので、`embed-v5.0-pro` で索引を作り `embed-v5.0-fast` で検索できる。
- 検索結果を Cohere Rerank（既定 `rerank-v5.0-fast`。有効にしたときだけ）で並べ替えられる。並べ替えに失敗したときは、理由を付けてベクトル検索の順で返す。
- `patch_vault_file` / `patch_active_file` は、見出しの一部だけ（葉の見出しなど）を指定しても完全なパスに解決する。候補が複数あるときや見出しが無いときは、書き込まずに候補一覧を返す。
- `list_vault_files` は `{ count, files }` を返す。

### 不具合の修正

- サブフォルダ内のファイル（`folder/note.md`）を読み書きできなかった（パス全体を `encodeURIComponent` していたため `/` が `%2F` になっていた）。
- PATCH が Local REST API 5.x で必ず失敗していた。markdown-patch 2.0 の JSON 形式で送るようにした。日本語の見出しも指定できる。
- 存在しない見出しへの PATCH が、エラーにならずに新しい見出しを末尾に作っていた。見出しの自動作成を既定で無効にした。
- frontmatter にリストや数値があるノートを `format: "json"` で読むと失敗していた。
- ツールが失敗したとき、クライアントに `Tool execution failed` としか表示されなかった。ファイルが無い・認証失敗・Obsidian に接続できない、などの理由と送ったリクエストを返すようにした（API キーは伏せる）。
- `search_vault` の Dataview DQL は Local REST API 4.0 で削除されていて必ず失敗していたので、JsonLogic だけにした。
- Templater のタグが 1 つのノートに複数あると、2 つ目以降の引数が拾われなかった。

### セキュリティ

Web ページや受け取ったノートに仕込まれた指示（プロンプトインジェクション）で LLM がツールを呼んでも、vault の外やコード実行に届かないようにした。

- vault パスの `..`、ドットで始まるフォルダ（`.obsidian`、`.git` など）、`\` などを拒否する。
- `execute_template` で実行できるのは Templater のテンプレートフォルダと `Prompts/` の中のファイルだけ。これらのフォルダには MCP から書き込めない。
- `fetch` ツールは公開 Web の http(s) だけを読む（`file://`、localhost、LAN、クラウドのメタデータ用アドレスは拒否）。応答は 5 MB で打ち切る。
- 自己署名証明書の検証を止めるのは Local REST API への接続だけにした（以前はプロセス全体で止まっていた）。
- ログにノートの本文やツールの引数を書かない。既定のログレベルを INFO にした。
- 上流の GitHub Releases からバイナリをハッシュ検証なしでダウンロードする「Install Server」ボタンを削除した。
- CI と release の GitHub Actions をコミット SHA で固定し、`bun audit` で 1 件でも脆弱性があれば CI を失敗させる。

### 削除・変更したもの

- 「Install Server」/「Update」ボタン。MCP サーバは自分でビルドして置く（後述）。
- 動作確認用のダミーサイト `packages/test-site`。
- 依存を一通り更新した（MCP SDK 1.32、arktype 3、Svelte 5、ESLint 10、TypeScript 7 での型チェックなど）。
- Obsidian の最低バージョンは 1.11.4（SecretStorage を使うため）。Local REST API は 5.x が前提。

## 必要なもの

- [Obsidian](https://obsidian.md/) 1.11.4 以上（デスクトップ版）
- [Local REST API](https://github.com/coddingtonbear/obsidian-local-rest-api) プラグイン 5.x（API キーを設定しておく）
- [Claude Desktop](https://claude.ai/download) などの MCP クライアント
- 意味検索を使うなら: Cohere の API キー、または OpenAI 互換の埋め込み API（Rerank には Cohere のキーが要る）
- テンプレート実行を使うなら: [Templater](https://silentvoid13.github.io/Templater/) プラグイン
- ビルドするなら: [Bun](https://bun.sh/)（CI は 1.4.4）

## インストール

ストアからは入りません。プラグインとサーバを**同じリリースか同じコミットから**用意してください。バージョンがずれると、書き込み系のツールがすべて拒否されることがあります。

### 1. リリースを取得する、またはビルドする

[Releases](https://github.com/DJMIMA/obsidian-mcp-tools/releases) に `main.js`・`manifest.json` と各プラットフォームのサーバのバイナリ（`mcp-server-windows.exe`、`mcp-server-macos-arm64` など）があり、ビルドの来歴の attestation が付いています。最新のリリースより後にマージした変更は [CHANGELOG.md](CHANGELOG.md) の "Unreleased" にあり、それを使うには `main` からビルドします。

```bash
bun install
cd packages/obsidian-plugin && bun run build      # リポジトリ直下に main.js ができる
cd ../mcp-server && bun run build:windows         # dist/mcp-server-windows.exe ができる
```

リリース後のコミットを自分でビルドせずに使うなら、[Actions](https://github.com/DJMIMA/obsidian-mcp-tools/actions/workflows/ci.yml) の `windows` ジョブの成果物 `mcp-tools-windows-<sha>` に `main.js`・`manifest.json`・`mcp-server-windows.exe` が入っています（14 日間保持）。

### 2. vault に置く

```
<vault>/.obsidian/plugins/mcp-tools/
├── main.js
├── manifest.json
└── bin/
    └── mcp-server.exe   ← mcp-server-windows.exe をリネーム
```

開発中なら、コピーの代わりに `cd packages/obsidian-plugin && bun run link <vault>/.obsidian` でリポジトリをリンクできます（Windows ではシンボリックリンクの作成権限が要ります）。

### 3. Claude Desktop に登録する

Obsidian でプラグインを有効にし、設定画面の「Register in Claude Desktop」を押します。Local REST API の API キーを読み、`claude_desktop_config.json` に次のエントリを書き込みます。手で書いても同じです。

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

最後に Claude Desktop を再起動します。

### 4. 意味検索の索引を作る（任意）

設定画面で埋め込みのプロバイダと API キーを設定し、索引作成のボタンを押します。vault 全体を埋め込み API に送るので、ボタンを押すまでは何も送りません。以後はノートの変更に合わせて自動で差分更新されます。

プロバイダ・Model・次元・節の上限を変えると索引を作り直します。次の設定は検索のときだけ効くので、変えても作り直しません。

| 設定 | 用途 |
|---|---|
| Query model | 索引のモデルと埋め込み空間を共有する、検索語用のモデル。例: Model を `embed-v5.0-pro`、Query model を `embed-v5.0-fast` |
| Max characters per search result | 結果 1 件の本文の長さ（既定 300 字、0 で節全体） |
| Excluded headings | 結果から外す節の見出し（前方一致、大文字小文字を区別しない）。例: `See also`、`References` |
| Rerank | ベクトル検索の上位（既定 50 節）を Cohere の rerank モデルで並べ替える。検索のたびに rerank の API を 1 回呼ぶので、その分の料金と時間がかかる |

「Test connection」で、索引のモデル・検索語のモデル・rerank がそのキーで使えるかを確かめられます。

## MCP サーバの環境変数

`claude_desktop_config.json` の `env` に書きます。

| 変数 | 既定 | 内容 |
|---|---|---|
| `OBSIDIAN_API_KEY` | （必須） | Local REST API の API キー |
| `OBSIDIAN_HOST` | `127.0.0.1` | Local REST API のホスト |
| `OBSIDIAN_PORT` | `27124`（http なら `27123`） | ポート |
| `OBSIDIAN_USE_HTTP` | `false` | `true` で HTTPS ではなく HTTP で接続 |
| `OBSIDIAN_REQUEST_TIMEOUT_MS` | 無制限 | Local REST API へのリクエストのタイムアウト |
| `OBSIDIAN_MCP_LOG_LEVEL` | `INFO` | `DEBUG` / `INFO` / `WARN` / `ERROR` / `FATAL` |
| `OBSIDIAN_MCP_FETCH_ALLOW_PRIVATE` | `false` | `true` で `fetch` ツールが LAN のアドレスを読めるようにする |

ログは Windows では `%USERPROFILE%\AppData\Local\Logs\Claude\mcp-server-obsidian-mcp-tools.log` に出ます。

## ツール一覧

| 分類 | ツール |
|---|---|
| vault のファイル | `list_vault_files`, `get_vault_file`, `create_vault_file`, `append_to_vault_file`, `patch_vault_file`, `delete_vault_file` |
| 開いているファイル | `get_active_file`, `update_active_file`, `append_to_active_file`, `patch_active_file`, `delete_active_file`, `show_file_in_obsidian` |
| 検索 | `search_vault`（JsonLogic）, `search_vault_simple`, `search_vault_smart`（意味検索） |
| その他 | `execute_template`（Templater）, `fetch`（Web ページ取得）, `get_server_info` |

このほか、vault の `Prompts/` にあるタグ `mcp-tools-prompt` 付きのノートを MCP prompts として公開します。

## 開発

Bun workspace のモノレポです。

```
packages/
├── mcp-server/        # MCP サーバ
├── obsidian-plugin/   # Obsidian プラグイン
└── shared/            # 共有の型・スキーマ・ロガー
```

```bash
bun run check                                   # 全パッケージの型チェック
bun run lint                                    # ESLint
cd packages/mcp-server && bun test              # サーバの単体テスト
cd packages/obsidian-plugin && bun test src     # プラグインの単体テスト
```

実機の Obsidian に対する結合テストもあります（Obsidian と Local REST API が起動していて、Claude Desktop の設定に API キーがあること）。

```bash
cd packages/mcp-server && bun run build:windows
bun run verify:paths      # パス・PATCH・エラー表示・安全策
bun run verify:semantic   # 意味検索
```

アーキテクチャ、仕様の理由、過去の不具合は [CLAUDE.md](CLAUDE.md) にまとめています。`CONTRIBUTING.md`、`SECURITY.md`、`.clinerules`、`.github/` のテンプレート類は上流から残っているもので、このフォークの運用には使っていません。

## ライセンス

[MIT License](LICENSE)。元のコードの著作権は Jack Steam にあります。上流の作者に感謝します。
