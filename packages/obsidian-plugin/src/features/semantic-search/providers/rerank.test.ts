import { describe, expect, test } from "bun:test";
import { EmbeddingError } from "./common";
import { COHERE_RERANK_URL, createCohereReranker } from "./rerank";
import type { HttpFn, HttpRequest, HttpResponse } from "./types";

function stub(response: HttpResponse) {
  const requests: HttpRequest[] = [];
  const http: HttpFn = async (request) => {
    requests.push(request);
    return response;
  };
  return { http, requests };
}
const ok = (body: unknown): HttpResponse => ({ status: 200, headers: {}, text: JSON.stringify(body) });

describe("Cohere reranker", () => {
  test("sends the query and documents and returns the ranking, most relevant first", async () => {
    const { http, requests } = stub(
      ok({
        results: [
          { index: 2, relevance_score: 0.9 },
          { index: 0, relevance_score: 0.4 },
          { index: 1, relevance_score: 0.1 },
        ],
        meta: { billed_units: { search_units: 1 } },
      }),
    );
    const reranker = createCohereReranker({ apiKey: () => "k", model: "rerank-v5.0-fast", http });
    const result = await reranker.rerank("q", ["a", "b", "c"]);
    expect(requests[0].url).toBe(COHERE_RERANK_URL);
    expect(requests[0].headers.Authorization).toBe("Bearer k");
    expect(JSON.parse(requests[0].body)).toEqual({ model: "rerank-v5.0-fast", query: "q", documents: ["a", "b", "c"] });
    expect(result).toEqual({
      ranking: [
        { index: 2, score: 0.9 },
        { index: 0, score: 0.4 },
        { index: 1, score: 0.1 },
      ],
      searchUnits: 1,
    });
  });

  test("sends nothing for no documents", async () => {
    const { http, requests } = stub(ok({ results: [] }));
    const result = await createCohereReranker({ apiKey: () => "k", model: "m", http }).rerank("q", []);
    expect(result).toEqual({ ranking: [], searchUnits: 0 });
    expect(requests).toHaveLength(0);
  });

  test("rejects results that do not point at the documents sent", async () => {
    for (const results of [
      [{ index: 5, relevance_score: 0.5 }],
      [{ index: 0, relevance_score: "high" }],
      [
        { index: 0, relevance_score: 0.5 },
        { index: 0, relevance_score: 0.4 },
      ],
    ]) {
      const { http } = stub(ok({ results }));
      const promise = createCohereReranker({ apiKey: () => "k", model: "m", http }).rerank("q", ["a", "b"]);
      await expect(promise).rejects.toBeInstanceOf(EmbeddingError);
    }
  });

  test("turns an HTTP error into an EmbeddingError with the status", async () => {
    const { http } = stub({ status: 401, headers: {}, text: '{"message":"invalid api token"}' });
    const promise = createCohereReranker({ apiKey: () => "bad", model: "m", http }).rerank("q", ["a"]);
    await expect(promise).rejects.toThrow("HTTP 401");
  });
});
