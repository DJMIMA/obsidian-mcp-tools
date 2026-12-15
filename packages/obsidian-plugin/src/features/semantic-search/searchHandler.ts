import { type } from "arktype";
import {
  SEARCH_LIMIT_DEFAULT,
  SEARCH_MAX_PER_NOTE_DEFAULT,
  jsonSearchRequest,
  searchRequest,
  type SearchIndexStatus,
  type SearchResponse,
} from "shared";
import { capPerNote, type SearchHit, type SearchOptions } from "./indexStore";

/** How long a rerank call may take before the results are returned in vector order. */
export const RERANK_TIMEOUT_MS = 20_000;
/** Candidates for rerank may hold this many times maxPerNote sections of one note, so the reranker can pick among them. */
export const RERANK_PER_NOTE_FACTOR = 3;

export interface RerankDeps {
  model: string;
  /** Sections sent to the reranker; at least the request's limit is sent. */
  candidates: number;
  timeoutMs: number;
  rerank(query: string, documents: string[]): Promise<{ index: number; score: number }[]>;
}

export interface SearchDeps {
  status(): SearchIndexStatus;
  chunkCount(): number;
  embedQuery(query: string): Promise<Float32Array>;
  search(vector: Float32Array, options: SearchOptions): SearchHit[];
  /** The plugin setting used when the request gives no maxTextChars; 0 means whole sections. */
  maxTextChars(): number;
  /** Headings excluded by the plugin setting; the request's filter.excludeHeadings are added to them. */
  excludeHeadings(): string[];
  /** The configured reranker, or null when rerank is off or has no API key. */
  reranker(): RerankDeps | null;
  log(message: string, data?: Record<string, unknown>): void;
  now(): number;
}

export interface HandlerResponse {
  status: number;
  body: unknown;
}

export const UNCONFIGURED_MESSAGE =
  "Semantic search is not configured. Set the embedding provider, model and API key in Obsidian's MCP Tools settings.";
export const RERANK_UNCONFIGURED_MESSAGE =
  "Rerank is not set up (turn it on and set its model and API key in Obsidian's MCP Tools settings); results are in vector order.";
export const EMPTY_MESSAGE =
  'The semantic index has no entries yet. If it has not been built, press "Build index" in Obsidian\'s MCP Tools settings; if it is building, wait a moment and search again.';

/** The body of POST /search/smart. Error bodies are { message } so the MCP server can show the reason. */
export async function handleSearch(body: unknown, deps: SearchDeps): Promise<HandlerResponse> {
  const request = typeof body === "string" ? jsonSearchRequest(body) : searchRequest(body);
  if (request instanceof type.errors) {
    return { status: 400, body: { message: `Invalid search request: ${request.summary}` } };
  }
  const index = deps.status();
  if (index.state === "unconfigured") return { status: 503, body: { message: UNCONFIGURED_MESSAGE } };
  if (deps.chunkCount() === 0) return { status: 503, body: { message: EMPTY_MESSAGE } };

  const started = deps.now();
  let vector: Float32Array;
  try {
    vector = await deps.embedQuery(request.query);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { status: 502, body: { message: `Embedding the query failed: ${reason}` } };
  }
  const embedded = deps.now();
  const limit = request.filter?.limit ?? SEARCH_LIMIT_DEFAULT;
  const maxPerNote = request.filter?.maxPerNote ?? SEARCH_MAX_PER_NOTE_DEFAULT;
  const filters = {
    folders: request.filter?.folders,
    excludeFolders: request.filter?.excludeFolders,
    excludeHeadings: [...deps.excludeHeadings(), ...(request.filter?.excludeHeadings ?? [])],
  };
  const reranker = request.rerank === false ? null : deps.reranker();
  let hits: Hit[];
  let rerank: SearchResponse["rerank"];
  let rerankMs: number | undefined;
  if (!reranker) {
    hits = deps.search(vector, { limit, maxPerNote, ...filters });
    if (request.rerank === true) rerank = { model: "", error: RERANK_UNCONFIGURED_MESSAGE };
  } else {
    const candidates = deps.search(vector, {
      limit: Math.max(reranker.candidates, limit),
      maxPerNote: maxPerNote * RERANK_PER_NOTE_FACTOR,
      ...filters,
    });
    const searched = deps.now();
    const reranked = await rerankHits(request.query, candidates, reranker);
    rerankMs = Math.round(deps.now() - searched);
    hits = capPerNote(reranked.hits, limit, maxPerNote);
    rerank = reranked.error ? { model: reranker.model, error: reranked.error } : { model: reranker.model };
  }
  deps.log("Semantic search", {
    embedMs: Math.round(embedded - started),
    searchMs: Math.round(deps.now() - embedded),
    ...(rerankMs !== undefined ? { rerankMs } : {}),
    ...(rerank?.error ? { rerankError: rerank.error } : {}),
    results: hits.length,
  });
  const maxTextChars = request.filter?.maxTextChars ?? deps.maxTextChars();
  const response: SearchResponse = {
    results: hits.map((hit) => {
      const cut = truncateText(hit.text, maxTextChars);
      return {
        path: hit.path,
        text: cut.text,
        score: hit.score,
        breadcrumbs: hit.breadcrumbs,
        ...(cut.truncated ? { truncated: true, fullChars: hit.text.length } : {}),
        ...(hit.rerankScore !== undefined ? { rerankScore: hit.rerankScore } : {}),
      };
    }),
    index,
    ...(rerank ? { rerank } : {}),
  };
  return { status: 200, body: response };
}

type Hit = SearchHit & { rerankScore?: number };

/**
 * Orders `candidates` by the reranker's relevance. Each is sent as the text it was embedded
 * from (breadcrumbs, blank line, section). On failure or timeout the vector order is kept
 * and `error` says why.
 */
export async function rerankHits(
  query: string,
  candidates: SearchHit[],
  reranker: RerankDeps,
): Promise<{ hits: Hit[]; error?: string }> {
  if (candidates.length === 0) return { hits: [] };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`no answer within ${Math.round(reranker.timeoutMs / 1000)} seconds`)),
      reranker.timeoutMs,
    );
  });
  try {
    const documents = candidates.map((hit) => `${hit.breadcrumbs}\n\n${hit.text}`);
    const ranking = await Promise.race([reranker.rerank(query, documents), timeout]);
    return { hits: ranking.map(({ index, score }) => ({ ...candidates[index], rerankScore: score })) };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { hits: candidates, error: `Rerank failed, so results are in vector order: ${reason}` };
  } finally {
    clearTimeout(timer);
  }
}

const ELLIPSIS = "…";

/** Cuts `text` to at most `max` characters before the ellipsis; `max` of 0 (or less) keeps it whole. */
export function truncateText(text: string, max: number): { text: string; truncated: boolean } {
  if (!(max > 0) || text.length <= max) return { text, truncated: false };
  let end = max;
  const last = text.charCodeAt(end - 1);
  // Do not split a surrogate pair (an emoji would turn into a lone half).
  if (last >= 0xd800 && last <= 0xdbff) end--;
  return { text: text.slice(0, end).trimEnd() + ELLIPSIS, truncated: true };
}
