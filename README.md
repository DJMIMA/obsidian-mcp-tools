# MCP Tools for Obsidian (personal fork)

[![CI](https://github.com/DJMIMA/obsidian-mcp-tools/actions/workflows/ci.yml/badge.svg)](https://github.com/DJMIMA/obsidian-mcp-tools/actions/workflows/ci.yml)
[![License](https://img.shields.io/github/license/DJMIMA/obsidian-mcp-tools)](LICENSE)

English | [日本語](README.ja.md)

> [!Note]
> This is a **personal fork** of [jacksteamdev/obsidian-mcp-tools](https://github.com/jacksteamdev/obsidian-mcp-tools). The upstream project has been archived by its author and is no longer updated.
>
> - It is maintained by one person, mainly so that it works with my own vault.
> - It is not published to Obsidian's Community Plugins. The "MCP Tools" plugin in the store is the upstream version, not this one.
> - Changes are not sent upstream, and upstream is not synced. Responses to issues and pull requests are not guaranteed.
> - It is only tested on Windows with Claude Desktop.

MCP Tools lets MCP clients such as Claude Desktop read, write and search your Obsidian vault through the [Model Context Protocol](https://modelcontextprotocol.io/introduction). It has two parts:

1. **Obsidian plugin**: provides the settings screen, builds the semantic search index, runs Templater, and adds routes to Local REST API.
2. **MCP server** (a single binary): started by the MCP client; it reaches your vault through the [Local REST API](https://github.com/coddingtonbear/obsidian-local-rest-api) plugin.

The plugin and the server do not talk to each other directly. The server connects to Local REST API over HTTPS, and the plugin adds its own routes to Local REST API.

## Changes from upstream

The full history and the reasoning behind each change are in [CLAUDE.md](CLAUDE.md) (in Japanese).

### Features

- **Semantic search now uses its own embedding index** instead of Smart Connections. It embeds each heading section (long lists are split into parts of one or a few items) with Cohere (e.g. `embed-v5.0-fast`) or any OpenAI-compatible `/embeddings` API. The index lives in the vault (`.obsidian/plugins/mcp-tools/semantic-index/`) and is updated incrementally when notes change. API keys are kept in Obsidian's SecretStorage.
- Search results are capped per note (2 sections by default) and in length (300 characters by default), so a single `search_vault_smart` call does not use a huge number of tokens.
- Sections under headings you list (for example a "See also" or "References" section, a list of links that loosely matches almost any query) can be left out of search results, in the settings or per search with `filter.excludeHeadings`.
- Queries can be embedded with a different model from the index. Cohere's Embed 5 Pro and Fast share one embedding space, so you can index with `embed-v5.0-pro` and search with `embed-v5.0-fast`.
- Results can be reranked with Cohere Rerank (`rerank-v5.0-fast` by default; off unless you turn it on). If reranking fails, results come back in vector order with the reason.
- `patch_vault_file` / `patch_active_file` resolve a partial heading (for example, just the leaf heading) to its full path. If several headings match, or none does, nothing is written and the candidates are returned.
- `list_vault_files` returns `{ count, files }`.

### Bug fixes

- Files in subfolders (`folder/note.md`) could not be read or written, because the whole path went through `encodeURIComponent` and `/` became `%2F`.
- PATCH always failed with Local REST API 5.x. It now sends markdown-patch 2.0 JSON instructions, which also allows non-ASCII headings.
- PATCH to a heading that did not exist silently created a new heading at the end of the file. Creating missing targets is now off by default.
- Reading a note with `format: "json"` failed when its frontmatter contained lists or numbers.
- When a tool failed, the client only showed `Tool execution failed`. Tools now return the reason (file not found, authentication failed, cannot reach Obsidian, and so on) and the request that was sent, with the API key masked.
- Dataview DQL in `search_vault` always failed, because Local REST API 4.0 removed it. Only JsonLogic is accepted now.
- With several Templater tags in one note, arguments after the first tag were not detected.

### Security

These changes keep tool calls away from anything outside the vault and from code execution, even when an LLM is steered by instructions hidden in a web page or a note it reads (prompt injection).

- Vault paths containing `..`, folders starting with a dot (`.obsidian`, `.git`, ...), `\` and similar are rejected.
- `execute_template` only runs files inside the Templater template folder and `Prompts/`. MCP tools cannot write to those folders.
- The `fetch` tool only reads public http(s) pages. `file://`, localhost, LAN addresses and cloud metadata addresses are rejected, and responses are cut off at 5 MB.
- Certificate checks are skipped only for the connection to Local REST API, not for the whole process as before.
- Logs no longer contain note content or tool arguments. The default log level is INFO.
- The "Install Server" button, which downloaded binaries from upstream's GitHub Releases without verifying a hash, has been removed.
- GitHub Actions in CI and release are pinned to commit SHAs, and CI fails if `bun audit` reports any vulnerability.

### Removed or changed

- The "Install Server" / "Update" buttons. You build the MCP server yourself and put it in place (see below).
- `packages/test-site`, a dummy site for manual testing.
- Dependencies are updated throughout (MCP SDK 1.32, arktype 3, Svelte 5, ESLint 10, type checking with TypeScript 7, and more).
- Requires Obsidian 1.11.4 or later (for SecretStorage) and Local REST API 5.x.

## Requirements

- [Obsidian](https://obsidian.md/) 1.11.4 or later (desktop)
- [Local REST API](https://github.com/coddingtonbear/obsidian-local-rest-api) plugin 5.x, with an API key set
- An MCP client such as [Claude Desktop](https://claude.ai/download)
- For semantic search: a Cohere API key, or an OpenAI-compatible embeddings API (rerank needs a Cohere key)
- For templates: the [Templater](https://silentvoid13.github.io/Templater/) plugin
- To build: [Bun](https://bun.sh/) (CI uses 1.4.4)

## Installation

This fork is not available from the plugin store. Use the plugin and the server **from the same release or commit**. If their versions differ, every write tool may be rejected.

### 1. Download a release, or build

[Releases](https://github.com/DJMIMA/obsidian-mcp-tools/releases) have `main.js`, `manifest.json` and the server binary for each platform (`mcp-server-windows.exe`, `mcp-server-macos-arm64`, ...), with build provenance attestations. Changes merged after the latest release are listed under "Unreleased" in [CHANGELOG.md](CHANGELOG.md); to get them, build from `main`:

```bash
bun install
cd packages/obsidian-plugin && bun run build      # writes main.js to the repository root
cd ../mcp-server && bun run build:windows         # writes dist/mcp-server-windows.exe
```

For a recent commit without building it yourself, download the `mcp-tools-windows-<sha>` artifact from the `windows` job in [Actions](https://github.com/DJMIMA/obsidian-mcp-tools/actions/workflows/ci.yml). It contains `main.js`, `manifest.json` and `mcp-server-windows.exe`, and is kept for 14 days.

### 2. Put the files in your vault

```
<vault>/.obsidian/plugins/mcp-tools/
├── main.js
├── manifest.json
└── bin/
    └── mcp-server.exe   ← renamed from mcp-server-windows.exe
```

While developing, you can link the repository instead of copying: `cd packages/obsidian-plugin && bun run link <vault>/.obsidian` (on Windows this needs permission to create symbolic links).

### 3. Register the server in Claude Desktop

Enable the plugin in Obsidian and click "Register in Claude Desktop" in its settings. It reads the API key from Local REST API and adds this entry to `claude_desktop_config.json`. Writing it by hand works the same way:

```json
{
  "mcpServers": {
    "obsidian-mcp-tools": {
      "command": "<vault>\\.obsidian\\plugins\\mcp-tools\\bin\\mcp-server.exe",
      "env": { "OBSIDIAN_API_KEY": "<your Local REST API key>" }
    }
  }
}
```

Then restart Claude Desktop.

### 4. Build the semantic search index (optional)

In the plugin settings, choose an embedding provider, enter its API key, and click the button to build the index. Building sends the whole vault to the embedding API, so nothing is sent until you click it. After that, the index is updated automatically as notes change.

Changing the provider, Model, dimension or section size rebuilds the index. These settings apply when searching and do not rebuild it:

| Setting | Use |
|---|---|
| Query model | A model for queries that shares the index model's embedding space, e.g. Model `embed-v5.0-pro` with Query model `embed-v5.0-fast` |
| Max characters per search result | Length of each result's text (300 by default; 0 for whole sections) |
| Excluded headings | Headings whose sections are left out of results (prefix match, ignoring case and a section number such as `9. `), e.g. `See also`, `References` |
| Rerank | Reorders the best sections (50 by default) with a Cohere rerank model. Each search costs one rerank call and takes longer |

"Test connection" checks the index model, the query model and the reranker with your keys.

## MCP server environment variables

Set these under `env` in `claude_desktop_config.json`.

| Variable | Default | Description |
|---|---|---|
| `OBSIDIAN_API_KEY` | (required) | Local REST API key |
| `OBSIDIAN_HOST` | `127.0.0.1` | Local REST API host |
| `OBSIDIAN_PORT` | `27124` (`27123` with HTTP) | Port |
| `OBSIDIAN_USE_HTTP` | `false` | `true` to connect over HTTP instead of HTTPS |
| `OBSIDIAN_REQUEST_TIMEOUT_MS` | no limit | Timeout for requests to Local REST API |
| `OBSIDIAN_MCP_LOG_LEVEL` | `INFO` | `DEBUG` / `INFO` / `WARN` / `ERROR` / `FATAL` |
| `OBSIDIAN_MCP_FETCH_ALLOW_PRIVATE` | `false` | `true` lets the `fetch` tool read LAN addresses |

On Windows, the log is written to `%USERPROFILE%\AppData\Local\Logs\Claude\mcp-server-obsidian-mcp-tools.log`.

## Tools

| Category | Tools |
|---|---|
| Vault files | `list_vault_files`, `get_vault_file`, `create_vault_file`, `append_to_vault_file`, `patch_vault_file`, `delete_vault_file` |
| Active file | `get_active_file`, `update_active_file`, `append_to_active_file`, `patch_active_file`, `delete_active_file`, `show_file_in_obsidian` |
| Search | `search_vault` (JsonLogic), `search_vault_simple`, `search_vault_smart` (semantic) |
| Other | `execute_template` (Templater), `fetch` (web pages), `get_server_info` |

Notes in the vault's `Prompts/` folder tagged `mcp-tools-prompt` are also exposed as MCP prompts.

## Development

This is a Bun workspace monorepo.

```
packages/
├── mcp-server/        # MCP server
├── obsidian-plugin/   # Obsidian plugin
└── shared/            # Shared types, schemas and logger
```

```bash
bun run check                                   # type check all packages
bun run lint                                    # ESLint
cd packages/mcp-server && bun test              # server unit tests
cd packages/obsidian-plugin && bun test src     # plugin unit tests
```

There are also integration tests against a real Obsidian. They need Obsidian and Local REST API running, and the API key in the Claude Desktop config.

```bash
cd packages/mcp-server && bun run build:windows
bun run verify:paths      # paths, PATCH, error messages, safety checks
bun run verify:semantic   # semantic search
```

Architecture notes, the reasons behind the current behavior, and past bugs are in [CLAUDE.md](CLAUDE.md) (in Japanese). `CONTRIBUTING.md`, `SECURITY.md`, `.clinerules` and the templates under `.github/` are left over from upstream and are not used by this fork.

## License

[MIT License](LICENSE). The original code is copyright Jack Steam. Many thanks to the upstream author.
