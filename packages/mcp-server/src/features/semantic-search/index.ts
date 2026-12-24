import { makeRequest, type ToolRegistry } from "$/shared";
import { type } from "arktype";
import { LocalRestAPI, searchRequest } from "shared";
import { formatSearchResult } from "./formatSearchResult";

export function registerSemanticSearchTools(tools: ToolRegistry) {
  tools.register(
    type({
      name: '"search_vault_smart"',
      arguments: searchRequest,
    }).describe(
      "Semantic search over the vault using the embedding index built by the MCP Tools Obsidian plugin (the embedding provider and model are configured in the plugin settings). Finds sections whose meaning is close to the query even when they share no words with it. Results are per heading section, and a long list is split into parts of one or a few items; by default at most 2 sections from one note are returned (filter.maxPerNote), so more distinct notes appear. Returns { results: [{ path, text, score, breadcrumbs }], index }, where text is the section body (or that part of it) and breadcrumbs is 'note > heading > subheading'. When rerank is on in the plugin settings, the best sections of the vector search are reordered by a rerank model: each result then also has rerankScore (0 to 1, the order of the results), and the response has rerank: { model }; if rerank failed, rerank.error says why and the results are in vector order. Pass rerank: false to skip it. text is cut to 300 characters by default (a plugin setting); a cut result has truncated: true and fullChars, the length before cutting. Read the note with get_vault_file, or pass filter.maxTextChars (0 = whole sections), when you need more. limit defaults to 20, max 50. Sections that only list links to other notes (a 'Related' or 'References' heading) match many queries loosely; if they crowd the results, drop them with filter.excludeHeadings (heading prefixes, which also cover sections nested under them). For exact words or phrases use search_vault_simple.",
    ),
    async ({ arguments: args }) => {
      const data = await makeRequest(LocalRestAPI.ApiSmartSearchResponse, `/search/smart`, {
        method: "POST",
        body: JSON.stringify(args),
      });
      return { content: [{ type: "text", text: formatSearchResult(data) }] };
    },
  );
}
