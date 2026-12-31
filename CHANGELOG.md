# Changelog

Changes in this fork of [jacksteamdev/obsidian-mcp-tools](https://github.com/jacksteamdev/obsidian-mcp-tools). Versions up to 0.2.33 were released by upstream; see [upstream's releases](https://github.com/jacksteamdev/obsidian-mcp-tools/releases) for them.

The reasoning behind each change, and how it was verified, is in [CLAUDE.md](CLAUDE.md) (in Japanese).

## 0.4.1 - 2026-12-31

A fix for the semantic search settings, and dependency updates. No tools, arguments or settings changed. The index is not rebuilt when upgrading from 0.4.0; from 0.3.x it is (see 0.4.0).

### Fixed

- Clicking "Build index" or "Rebuild" more than once no longer stacks several confirmation dialogs. The button is disabled and reads "Estimating..." while the vault is read for the estimate, and stays disabled until the dialog is closed. Before, pressing "Start" in a second "Rebuild" dialog discarded the build in progress and started over. A failed estimate now shows a notice. The index is not rebuilt.

### Dependencies

- Svelte 5.63, typescript-eslint 8.77 and minimatch 11.0.31 (development only, the latter for `bun audit`), and `softprops/action-gh-release` 3.1.1 in the release workflow.

## 0.4.0 - 2026-12-26

Improvements to semantic search. **Rebuild the index after upgrading** ("Build index" in the settings); semantic search returns an error until you do. Install the plugin and the MCP server from the same release.

### Added

- Semantic search can embed queries with a different model from the index ("Query model" in the plugin settings; empty uses Model). Cohere's Embed 5 Pro and Fast share one embedding space, so you can index with `embed-v5.0-pro` and search with `embed-v5.0-fast`, as Cohere recommends. Changing only the query model does not rebuild the index; changing Model does. "Test connection" now embeds with both models and checks that their dimensions match.
- Semantic search can rerank its results with Cohere Rerank (off by default; `rerank-v5.0-fast` unless changed). The best sections of the vector search (50 unless changed, at most 200) are reordered by the rerank model before `limit` and `maxPerNote` apply. Results then carry `rerankScore` (0 to 1) besides `score`, and the response has `rerank: { model }`. If rerank fails or takes over 20 seconds, the search still returns, in vector order, with `rerank.error` giving the reason (the MCP tool shows it on the first line). Pass `rerank: false` to skip it for one search. The rerank API key defaults to the Cohere embedding key. The index is not rebuilt.
- `search_vault_smart` can leave out sections by heading, for sections that list links to other notes (such as a "See also" or "References" section) and match almost any query loosely ([#44](https://github.com/DJMIMA/obsidian-mcp-tools/issues/44)). Set "Excluded headings" in the plugin's semantic search settings, one per line, or pass `filter.excludeHeadings` in a search; the two lists are combined. A heading matches by prefix, ignoring case and a section number in front of it (`See also` matches `9. See also`, [#54](https://github.com/DJMIMA/obsidian-mcp-tools/issues/54)), and sections nested under it are left out too. Sections are dropped before `maxPerNote` is applied, so another section of the same note can take the slot. The index is not rebuilt. The setting needs only the new plugin; `filter.excludeHeadings` also needs the new MCP server, whose tool schema lists it.

### Changed

- Semantic search splits long lists into parts of one or a few items ([#52](https://github.com/DJMIMA/obsidian-mcp-tools/issues/52)). A section over 800 characters with two or more top-level list items used to be embedded whole, so an item on one topic was diluted by the others, and the result text (cut from the start of the section) often did not show it. Nested items stay with their parent, and short items are joined up to about 200 characters. **The index must be rebuilt**: the plugin discards the old one when it loads, and semantic search returns an error until you press "Build index" in the settings. `maxPerNote` (2 by default) now counts these parts.

### Dependencies

- MCP SDK 1.32.3, arktype 3.0.11, Svelte 5.61, hono 4.13.28 (for `bun audit`; not in the shipped files), TypeScript 7.1, ESLint 10.17, Prettier 3.10.3 (development only), and `softprops/action-gh-release` 3.0.6 in the release workflow.

## 0.3.1 - 2026-12-09

Dependency updates only. No tools, arguments or settings changed.

### Changed

- Error messages for invalid tool arguments no longer repeat the value that was sent. `filter.limit must be an integer from 1 to 50 (was 51)` now reads `filter.limit must be an integer from 1 to 50 (default 20), the maximum number of results to return`; the field and the allowed range are still named. This comes from arktype 3.
- Tool input schemas in `tools/list` are written more compactly (a union of literals is one `enum`, and a description is given once rather than on each branch). The tools, their arguments and their descriptions are unchanged.
- The plugin's `main.js` is larger, about 0.70 MB instead of 0.48 MB, because arktype 3 is bundled as a few large prebuilt chunks.

### Dependencies

- arktype 3.0, Svelte 5.60, svelte-preprocess 6.0.6, `obsidian` 1.16 (types only), ESLint 10.16, Prettier 3.10.2, minimatch 11.0.12 (development only, for `bun audit`), and `softprops/action-gh-release` 3.0.5 in the release workflow.

## 0.3.0 - 2026-12-01

The first release of this fork. It changes how the MCP server is installed and needs newer versions of Obsidian and Local REST API, so read "Breaking changes" before upgrading.

### Breaking changes

- **The "Install Server" and "Update" buttons are removed.** They downloaded the archived upstream binary without verifying it. Build the MCP server yourself (or take it from this fork's CI artifacts or releases) and put it at `<vault>/.obsidian/plugins/mcp-tools/bin/mcp-server.exe`. The settings screen shows whether the binary is found and its version, and "Register in Claude Desktop" adds it to Claude Desktop's config.
- **Requires Local REST API 5.x** (PATCH is sent as markdown-patch 2.0 JSON) and **Obsidian 1.11.4 or later** (API keys for semantic search are kept in SecretStorage).
- **Semantic search no longer uses Smart Connections.** It uses this plugin's own index, which you build once from the settings screen with an embedding API key.
- **`search_vault` accepts JsonLogic only.** Dataview DQL was removed by Local REST API 4.0 and always failed; `queryType: "dataview"` is now rejected.
- **PATCH no longer creates missing targets by default.** Pass `createTargetIfMissing: true` to create a heading or frontmatter key that does not exist.
- **Install the plugin and the server from the same commit.** Write tools ask the plugin for its protected folders and refuse to write if the plugin does not answer.

### Added

- Built-in semantic search. Notes are split into heading sections and embedded with Cohere (`embed-v5.0-fast` by default) or any OpenAI-compatible `/embeddings` API. The index is stored in the vault and updated incrementally as notes change; sections whose text has not changed keep their vectors.
- Semantic search returns at most 2 sections per note and cuts each result to 300 characters by default (`Max characters per search result` in settings, or `filter.maxTextChars` per request). Results report the index state, `truncated` and `fullChars`.
- The settings screen shows when the index was last fully built and when it was last updated incrementally.
- PATCH tools resolve a partial heading path (for example just the leaf heading) to the full path using the document map. Ambiguous or missing headings return the candidates instead of writing. Successful responses say which heading was matched.
- PATCH tools accept a heading path as an array, `operation: "delete"`, `scope`, `within`, `createTargetIfMissing` and `rejectIfContentPreexists`.
- `list_vault_files` returns `{ count, files }`.
- Environment variables for the MCP server: `OBSIDIAN_PORT`, `OBSIDIAN_REQUEST_TIMEOUT_MS`, `OBSIDIAN_MCP_LOG_LEVEL` and `OBSIDIAN_MCP_FETCH_ALLOW_PRIVATE`.

### Fixed

- Files in subfolders (`folder/note.md`) could not be read or written, because the whole path was URL-encoded and `/` became `%2F`.
- PATCH always failed with Local REST API 5.x, and non-ASCII headings could not be targeted.
- PATCH to a heading given without its parent headings silently created a new heading at the end of the note.
- Failed tool calls only showed `Tool execution failed`. They now return the reason (file not found, authentication failed, cannot reach Obsidian, timeout, ...) and the request that was sent, with the API key masked.
- `format: "json"` failed for notes whose frontmatter had lists, numbers or other non-string values.
- Only the first Templater tag in a note was parsed for prompt arguments.
- MCP prompts lost everything before a `---` horizontal rule.
- The `fetch` tool reported more content after the last page, so a model could keep paging past the end.
- Tool descriptions now match what the tools do (for example, `create_vault_file` and `update_active_file` replace the whole file).
- The settings screen did not report a missing Local REST API key.
- The MCP server reported version `0.1.0` to clients. It now reports the release version.
- Production builds of the plugin were compiled in Svelte's development mode.

### Security

These changes keep tool calls away from anything outside the vault and from code execution, even when the model follows instructions hidden in a web page or a note (prompt injection).

- Vault paths with `.` or `..` segments, folders starting with a dot (`.obsidian`, `.git`, ...), `\`, `:` or Windows 8.3 short names are rejected before any request is sent. Before this, `../commands/<id>` reached Local REST API's command endpoint.
- `execute_template` only runs files in Templater's template folder or `Prompts/`, and checks where the output is saved. The MCP server cannot write to the template folder, Templater's user scripts folder or `Prompts/`.
- The `fetch` tool only reads public http(s) addresses and checks every redirect. It no longer reads `file://` URLs, localhost or LAN addresses. Responses are capped at 5 MB with a 30-second timeout.
- Certificate checks are skipped only for requests to Local REST API instead of for the whole process.
- Logs default to INFO and never contain note content or tool arguments. Earlier builds logged every tool result.
- The plugin runs the server's `--version` without a shell and opens folders with Electron's `shell.openPath`.
- The settings screen warns when the embedding API URL is plain http to another machine.
- CI and release workflows pin actions to commit SHAs and run tests before publishing. CI fails on any `bun audit` finding.

### Changed

- The plugin's author is listed as "Jack Steam, DJ MIMA".

### Removed

- `packages/test-site`, the unused `zod` dependency and the stale Svelte patch.

### Dependencies

- MCP SDK 1.32, arktype 2.2, Svelte 5.57, `obsidian-local-rest-api` 5.3 (types only), ESLint 10 with typescript-eslint 8, archiver 8, and type checking with TypeScript 7.
