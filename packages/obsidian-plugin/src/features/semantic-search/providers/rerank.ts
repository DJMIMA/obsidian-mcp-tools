import { EmbeddingError, parseJson, send } from "./common";
import type { HttpFn } from "./types";

export const COHERE_RERANK_URL = "https://api.cohere.com/v2/rerank";
/** Cohere recommends no more than 1,000 documents per request; the setting stays well below. */
export const RERANK_MAX_DOCUMENTS = 1000;

export interface RerankResult {
  /** One entry per document, most relevant first. `index` points into the documents sent. */
  ranking: { index: number; score: number }[];
  /** Search units billed for the call, 0 when the API does not say. */
  searchUnits: number;
}

export interface Reranker {
  readonly model: string;
  rerank(query: string, documents: string[]): Promise<RerankResult>;
}

export interface CohereRerankOptions {
  /** Read on every call, so a key replaced in Obsidian's keychain is used at once. */
  apiKey: () => string;
  model: string;
  http: HttpFn;
}

export function createCohereReranker(options: CohereRerankOptions): Reranker {
  const name = "Cohere rerank";
  return {
    model: options.model,
    async rerank(query: string, documents: string[]): Promise<RerankResult> {
      if (documents.length === 0) return { ranking: [], searchUnits: 0 };
      if (documents.length > RERANK_MAX_DOCUMENTS) {
        throw new Error(`${name} accepts at most ${RERANK_MAX_DOCUMENTS} documents per call (got ${documents.length})`);
      }
      const response = await send(name, options.http, {
        url: COHERE_RERANK_URL,
        method: "POST",
        headers: {
          Authorization: `Bearer ${options.apiKey()}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({ model: options.model, query, documents }),
      });
      const json = parseJson(name, response.text) as {
        results?: unknown;
        meta?: { billed_units?: { search_units?: unknown } };
      };
      if (!Array.isArray(json.results)) {
        throw new EmbeddingError(`${name} returned no results list`, "bad-response");
      }
      const seen = new Set<number>();
      const ranking = (json.results as { index?: unknown; relevance_score?: unknown }[]).map((row) => {
        const index = row?.index;
        const score = row?.relevance_score;
        if (
          typeof index !== "number" ||
          !Number.isInteger(index) ||
          index < 0 ||
          index >= documents.length ||
          seen.has(index) ||
          typeof score !== "number"
        ) {
          throw new EmbeddingError(`${name} returned a result that does not match the documents sent`, "bad-response");
        }
        seen.add(index);
        return { index, score };
      });
      ranking.sort((a, b) => b.score - a.score);
      return { ranking, searchUnits: Number(json.meta?.billed_units?.search_units ?? 0) || 0 };
    },
  };
}
