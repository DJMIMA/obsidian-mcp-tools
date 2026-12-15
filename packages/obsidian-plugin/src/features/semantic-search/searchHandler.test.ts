import { describe, expect, test } from "bun:test";
import type { SearchIndexStatus } from "shared";
import type { SearchOptions } from "./indexStore";
import type { SearchHit } from "./indexStore";
import {
  EMPTY_MESSAGE,
  RERANK_UNCONFIGURED_MESSAGE,
  UNCONFIGURED_MESSAGE,
  handleSearch,
  truncateText,
  type RerankDeps,
  type SearchDeps,
} from "./searchHandler";

const ready: SearchIndexStatus = {
  state: "ready",
  indexedNotes: 2,
  totalNotes: 2,
  failedNotes: 0,
  model: "cohere/embed-v5.0-fast@1024",
};

function deps(overrides: Partial<SearchDeps> = {}) {
  const searches: SearchOptions[] = [];
  const base: SearchDeps = {
    status: () => ready,
    chunkCount: () => 3,
    embedQuery: async () => Float32Array.from([1, 0]),
    search: (_vector, options) => {
      searches.push(options);
      return [{ path: "a.md", breadcrumbs: "a > A", text: "# A\nalpha", score: 0.9 }];
    },
    maxTextChars: () => 300,
    excludeHeadings: () => [],
    reranker: () => null,
    log: () => {},
    now: () => 0,
  };
  return { deps: { ...base, ...overrides }, searches };
}

describe("handleSearch", () => {
  test("returns results and the index status, with limit 20 and 2 sections per note by default", async () => {
    const { deps: d, searches } = deps();
    const response = await handleSearch(JSON.stringify({ query: "alpha" }), d);
    expect(response).toEqual({
      status: 200,
      body: {
        results: [{ path: "a.md", text: "# A\nalpha", score: 0.9, breadcrumbs: "a > A" }],
        index: ready,
      },
    });
    expect(searches[0]).toEqual({
      limit: 20,
      maxPerNote: 2,
      folders: undefined,
      excludeFolders: undefined,
      excludeHeadings: [],
    });
  });

  test("passes the filters through and accepts an already-parsed body", async () => {
    const { deps: d, searches } = deps();
    await handleSearch({ query: "x", filter: { limit: 5, maxPerNote: 1, folders: ["日記/"], excludeFolders: ["My Notes/"] } }, d);
    expect(searches[0]).toEqual({
      limit: 5,
      maxPerNote: 1,
      folders: ["日記/"],
      excludeFolders: ["My Notes/"],
      excludeHeadings: [],
    });
  });

  test("adds the request's excludeHeadings to the plugin setting's", async () => {
    const { deps: d, searches } = deps({ excludeHeadings: () => ["3 Related"] });
    await handleSearch({ query: "x" }, d);
    await handleSearch({ query: "x", filter: { excludeHeadings: ["References"] } }, d);
    expect(searches.map((s) => s.excludeHeadings)).toEqual([["3 Related"], ["3 Related", "References"]]);
  });

  describe("text length", () => {
    const long = `# A\n${"あ".repeat(1000)}`;
    const longHit = deps({
      search: () => [{ path: "a.md", breadcrumbs: "a > A", text: long, score: 0.9 }],
    });
    const run = async (filter: object | undefined, d = longHit.deps) => {
      const response = await handleSearch(JSON.stringify({ query: "x", ...(filter ? { filter } : {}) }), d);
      return (response.body as { results: { text: string; truncated?: boolean; fullChars?: number; [key: string]: unknown }[] }).results[0];
    };

    test("cuts to the plugin setting and says how long the section was", async () => {
      const hit = await run(undefined);
      expect(hit.text).toBe(long.slice(0, 300) + "…");
      expect(hit.truncated).toBe(true);
      expect(hit.fullChars).toBe(long.length);
    });

    test("leaves short text untouched, without the flags", async () => {
      const { deps: d } = deps();
      const hit = await run(undefined, d);
      expect(hit).toEqual({ path: "a.md", text: "# A\nalpha", score: 0.9, breadcrumbs: "a > A" });
    });

    test("filter.maxTextChars overrides the setting; 0 returns the whole section", async () => {
      expect((await run({ maxTextChars: 100 })).text).toBe(long.slice(0, 100) + "…");
      const whole = await run({ maxTextChars: 0 });
      expect(whole.text).toBe(long);
      expect(whole.truncated).toBeUndefined();
    });

    test("a setting of 0 returns whole sections", async () => {
      const d = deps({ search: longHit.deps.search, maxTextChars: () => 0 }).deps;
      expect((await run(undefined, d)).text).toBe(long);
    });

    test("does not split a surrogate pair", () => {
      expect(truncateText("ab😀cd", 3)).toEqual({ text: "ab…", truncated: true });
      expect(truncateText("ab😀cd", 4)).toEqual({ text: "ab😀…", truncated: true });
      expect(truncateText("abc", 3)).toEqual({ text: "abc", truncated: false });
    });
  });

  test("rejects a bad request with 400 and the reason", async () => {
    const { deps: d } = deps();
    const badJson = await handleSearch("{", d);
    expect(badJson.status).toBe(400);
    const badLimit = await handleSearch(JSON.stringify({ query: "x", filter: { limit: 51 } }), d);
    expect(badLimit.status).toBe(400);
    // Since arktype 3 the message names the field and the range but not the value sent.
    expect(JSON.stringify(badLimit.body)).toContain("filter.limit must be an integer from 1 to 50");
    const badCap = await handleSearch(JSON.stringify({ query: "x", filter: { maxPerNote: 0 } }), d);
    expect(badCap.status).toBe(400);
    expect(JSON.stringify(badCap.body)).toContain("maxPerNote");
  });

  test("503 when not configured or nothing is indexed yet", async () => {
    const unconfigured = await handleSearch(JSON.stringify({ query: "x" }), deps({ status: () => ({ ...ready, state: "unconfigured" }) }).deps);
    expect(unconfigured).toEqual({ status: 503, body: { message: UNCONFIGURED_MESSAGE } });
    const empty = await handleSearch(JSON.stringify({ query: "x" }), deps({ chunkCount: () => 0 }).deps);
    expect(empty).toEqual({ status: 503, body: { message: EMPTY_MESSAGE } });
  });

  test("502 with the provider's reason when the query cannot be embedded", async () => {
    const failing = deps({
      embedQuery: async () => {
        throw new Error("Cohere returned HTTP 401: invalid api token");
      },
    }).deps;
    const response = await handleSearch(JSON.stringify({ query: "x" }), failing);
    expect(response.status).toBe(502);
    expect(JSON.stringify(response.body)).toContain("HTTP 401");
  });

  test("still searches while building and reports that state", async () => {
    const building = { ...ready, state: "building" as const, indexedNotes: 1 };
    const response = await handleSearch(JSON.stringify({ query: "x" }), deps({ status: () => building }).deps);
    expect(response.status).toBe(200);
    expect((response.body as { index: SearchIndexStatus }).index.state).toBe("building");
  });
});

describe("rerank", () => {
  // Vector order: a1, a2, a3 (one note), then b1, c1.
  const candidates: SearchHit[] = [
    { path: "a.md", breadcrumbs: "a > 3 Related", text: "links", score: 0.9 },
    { path: "a.md", breadcrumbs: "a > Notes", text: "a notes", score: 0.8 },
    { path: "a.md", breadcrumbs: "a > Methods", text: "a methods", score: 0.7 },
    { path: "b.md", breadcrumbs: "b > Topic", text: "b topic", score: 0.6 },
    { path: "c.md", breadcrumbs: "c > Other", text: "c other", score: 0.5 },
  ];
  // The reranker likes b, then a's Notes, and puts the link list last.
  const relevance: Record<string, number> = { "b topic": 0.95, "a notes": 0.8, "c other": 0.3, "a methods": 0.2, links: 0.05 };

  function reranked(overrides: Partial<RerankDeps> = {}) {
    const sent: { query: string; documents: string[] }[] = [];
    const reranker: RerankDeps = {
      model: "rerank-v5.0-fast",
      candidates: 50,
      timeoutMs: 1000,
      rerank: async (query, documents) => {
        sent.push({ query, documents });
        return documents
          .map((doc, index) => ({ index, score: relevance[doc.split("\n\n")[1]] }))
          .sort((x, y) => y.score - x.score);
      },
      ...overrides,
    };
    const setup = deps({
      reranker: () => reranker,
      search: (_vector, options) => {
        setup.searches.push(options);
        return candidates;
      },
    });
    return { ...setup, sent };
  }

  test("sends the candidates as embedded text, reorders them, then caps per note and limit", async () => {
    const { deps: d, searches, sent } = reranked();
    const response = await handleSearch({ query: "topic", filter: { limit: 3, maxPerNote: 1 } }, d);
    // Candidates are fetched with room to pick: at least `candidates`, and 3x maxPerNote per note.
    expect(searches[0]).toMatchObject({ limit: 50, maxPerNote: 3 });
    expect(sent[0]).toEqual({ query: "topic", documents: candidates.map((h) => `${h.breadcrumbs}\n\n${h.text}`) });
    const body = response.body as { results: { breadcrumbs: string; rerankScore?: number; score: number }[]; rerank: unknown };
    expect(body.results.map((r) => r.breadcrumbs)).toEqual(["b > Topic", "a > Notes", "c > Other"]);
    expect(body.results[0]).toMatchObject({ score: 0.6, rerankScore: 0.95 });
    expect(body.rerank).toEqual({ model: "rerank-v5.0-fast" });
  });

  test("asks for at least `limit` candidates", async () => {
    const { deps: d, searches } = reranked({ candidates: 10 });
    await handleSearch({ query: "x", filter: { limit: 30 } }, d);
    expect(searches[0].limit).toBe(30);
  });

  test("rerank: false skips it", async () => {
    const { deps: d, searches, sent } = reranked();
    const response = await handleSearch({ query: "x", rerank: false, filter: { limit: 3 } }, d);
    expect(sent).toHaveLength(0);
    expect(searches[0]).toMatchObject({ limit: 3, maxPerNote: 2 });
    expect((response.body as { rerank?: unknown }).rerank).toBeUndefined();
  });

  test("falls back to vector order with the reason when rerank fails or times out", async () => {
    const failing = reranked({
      rerank: async () => {
        throw new Error("Cohere rerank returned HTTP 429");
      },
    });
    const failed = (await handleSearch({ query: "x", filter: { limit: 2, maxPerNote: 1 } }, failing.deps)).body as {
      results: { breadcrumbs: string; rerankScore?: number }[];
      rerank: { model: string; error?: string };
    };
    expect(failed.results.map((r) => r.breadcrumbs)).toEqual(["a > 3 Related", "b > Topic"]);
    expect(failed.results[0].rerankScore).toBeUndefined();
    expect(failed.rerank.model).toBe("rerank-v5.0-fast");
    expect(failed.rerank.error).toContain("HTTP 429");

    const slow = reranked({ timeoutMs: 10, rerank: () => new Promise(() => {}) });
    const timedOut = (await handleSearch({ query: "x" }, slow.deps)).body as { rerank: { error?: string } };
    expect(timedOut.rerank.error).toContain("no answer within");
  });

  test("says so when rerank: true is asked for but rerank is not set up", async () => {
    const { deps: d } = deps();
    const response = await handleSearch({ query: "x", rerank: true }, d);
    expect((response.body as { rerank?: unknown }).rerank).toEqual({ model: "", error: RERANK_UNCONFIGURED_MESSAGE });
  });
});
