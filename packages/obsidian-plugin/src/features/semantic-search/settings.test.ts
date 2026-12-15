import { describe, expect, test } from "bun:test";
import {
  DEFAULT_SEMANTIC_SEARCH_SETTINGS,
  fingerprintKey,
  fingerprintOf,
  isConfigured,
  isExcluded,
  isInsecureRemoteUrl,
  modelLabel,
  distinctQueryModel,
  isRerankConfigured,
  parseLines,
  rerankKeyId,
  searchModelLabel,
  requiresRebuild,
  withDefaults,
  type SemanticSearchSettings,
} from "./settings";

const clone = (s: SemanticSearchSettings): SemanticSearchSettings => JSON.parse(JSON.stringify(s));

describe("withDefaults", () => {
  test("fills fields missing from older data.json, including nested ones", () => {
    const s = withDefaults({ cohere: { apiKeySecretId: "cohere-key" } } as never);
    expect(s.cohere).toEqual({ model: "embed-v5.0-fast", queryModel: "", dimension: 1024, apiKeySecretId: "cohere-key" });
    expect(s.openaiCompatible.queryModel).toBe("");
    expect(s.rerank).toEqual({ enabled: false, model: "rerank-v5.0-fast", candidates: 50, apiKeySecretId: "" });
    expect(s.openaiCompatible.batchSize).toBe(64);
    expect(s.maxChunkChars).toBe(4000);
    expect(withDefaults(undefined)).toEqual(DEFAULT_SEMANTIC_SEARCH_SETTINGS);
  });
});

describe("withDefaults guards numbers", () => {
  // A cleared number field arrives as null; 0 or a negative step would make chunking or batching loop forever.
  test("replaces unusable numbers with the defaults", () => {
    const s = withDefaults({ maxChunkChars: 0, openaiCompatible: { batchSize: null, dimensions: 0 } } as never);
    expect(s.maxChunkChars).toBe(4000);
    expect(s.openaiCompatible.batchSize).toBe(64);
    expect(s.openaiCompatible.dimensions).toBeNull();
    expect(withDefaults({ maxChunkChars: 150 } as never).maxChunkChars).toBe(4000);
    expect(withDefaults({ maxChunkChars: 2500.7 } as never).maxChunkChars).toBe(2500);
    expect(withDefaults({ openaiCompatible: { batchSize: -3 } } as never).openaiCompatible.batchSize).toBe(64);
  });

  test("resultMaxChars defaults to 300, keeps 0 (whole sections) and rejects negatives and null", () => {
    expect(withDefaults(undefined).resultMaxChars).toBe(300);
    expect(withDefaults({ resultMaxChars: 0 } as never).resultMaxChars).toBe(0);
    expect(withDefaults({ resultMaxChars: 800.9 } as never).resultMaxChars).toBe(800);
    expect(withDefaults({ resultMaxChars: -1 } as never).resultMaxChars).toBe(300);
    expect(withDefaults({ resultMaxChars: null } as never).resultMaxChars).toBe(300);
  });
});

describe("excludeHeadings", () => {
  test("defaults to none and is kept from stored settings", () => {
    expect(withDefaults(undefined).excludeHeadings).toEqual([]);
    expect(withDefaults({ excludeHeadings: ["3 Related"] } as never).excludeHeadings).toEqual(["3 Related"]);
  });

  test("does not require a rebuild, since it is applied when searching", () => {
    const b = clone(DEFAULT_SEMANTIC_SEARCH_SETTINGS);
    b.excludeHeadings = ["3 Related"];
    expect(requiresRebuild(DEFAULT_SEMANTIC_SEARCH_SETTINGS, b)).toBe(false);
  });
});

describe("query model", () => {
  test("is not part of the fingerprint, so changing it needs no rebuild", () => {
    const a = clone(DEFAULT_SEMANTIC_SEARCH_SETTINGS);
    a.cohere.model = "embed-v5.0-pro";
    const b = clone(a);
    b.cohere.queryModel = "embed-v5.0-fast";
    expect(requiresRebuild(a, b)).toBe(false);
    const c = clone(b);
    c.cohere.model = "embed-v5.0-fast";
    expect(requiresRebuild(b, c)).toBe(true);
  });

  test("is shown next to the index model only when it differs", () => {
    const s = clone(DEFAULT_SEMANTIC_SEARCH_SETTINGS);
    s.cohere.model = "embed-v5.0-pro";
    expect(distinctQueryModel(s)).toBeNull();
    s.cohere.queryModel = " embed-v5.0-pro ";
    expect(distinctQueryModel(s)).toBeNull();
    s.cohere.queryModel = "embed-v5.0-fast";
    expect(searchModelLabel(fingerprintOf(s), s)).toBe("cohere/embed-v5.0-pro@1024 (queries: embed-v5.0-fast)");
    s.provider = "openai-compatible";
    expect(distinctQueryModel(s)).toBeNull();
  });
});

describe("rerank settings", () => {
  test("clamps the candidate count to 1..200 and keeps the other fields", () => {
    const r = (candidates: unknown) => withDefaults({ rerank: { enabled: true, candidates } } as never).rerank;
    expect(r(80)).toEqual({ enabled: true, model: "rerank-v5.0-fast", candidates: 80, apiKeySecretId: "" });
    expect(r(0).candidates).toBe(50);
    expect(r(null).candidates).toBe(50);
    expect(r(1000).candidates).toBe(200);
  });

  test("uses its own key, or the Cohere key when it has none, and needs it to be on", () => {
    const s = clone(DEFAULT_SEMANTIC_SEARCH_SETTINGS);
    const secrets: Record<string, string> = { cohere: "c", rerank: "r" };
    const lookup = (id: string) => secrets[id] ?? null;
    s.cohere.apiKeySecretId = "cohere";
    expect(isRerankConfigured(s, lookup)).toBe(false);
    s.rerank.enabled = true;
    expect(rerankKeyId(s)).toBe("cohere");
    expect(isRerankConfigured(s, lookup)).toBe(true);
    s.rerank.apiKeySecretId = "rerank";
    expect(rerankKeyId(s)).toBe("rerank");
    s.rerank.apiKeySecretId = "missing";
    expect(isRerankConfigured(s, lookup)).toBe(false);
    s.rerank.apiKeySecretId = "";
    s.rerank.model = " ";
    expect(isRerankConfigured(s, lookup)).toBe(false);
  });

  test("does not require a rebuild", () => {
    const b = clone(DEFAULT_SEMANTIC_SEARCH_SETTINGS);
    b.rerank = { enabled: true, model: "rerank-v5.0-pro", candidates: 100, apiKeySecretId: "x" };
    expect(requiresRebuild(DEFAULT_SEMANTIC_SEARCH_SETTINGS, b)).toBe(false);
  });
});

describe("fingerprint", () => {
  const a = clone(DEFAULT_SEMANTIC_SEARCH_SETTINGS);

  test("changes with the things that change the vectors", () => {
    const b = clone(a);
    b.cohere.dimension = 512;
    expect(requiresRebuild(a, b)).toBe(true);
    const c = clone(a);
    c.maxChunkChars = 2000;
    expect(requiresRebuild(a, c)).toBe(true);
    const d = clone(a);
    d.provider = "openai-compatible";
    expect(requiresRebuild(a, d)).toBe(true);
  });

  test("does not change with the API key, base URL, batch size or exclusions", () => {
    const b = clone(a);
    b.cohere.apiKeySecretId = "other";
    b.openaiCompatible.baseUrl = "http://elsewhere/v1";
    b.openaiCompatible.batchSize = 8;
    b.excludeFolders = ["Private/"];
    b.resultMaxChars = 0;
    expect(requiresRebuild(a, b)).toBe(false);
  });

  test("labels the model for humans", () => {
    expect(modelLabel(fingerprintOf(a))).toBe("cohere/embed-v5.0-fast@1024");
    const o = clone(a);
    o.provider = "openai-compatible";
    o.openaiCompatible.model = "nomic-embed-text";
    expect(modelLabel(fingerprintOf(o))).toBe("openai-compatible/nomic-embed-text");
    expect(fingerprintKey(fingerprintOf(o))).toContain('"chunkerVersion":1');
  });
});

describe("isExcluded", () => {
  test("matches by path prefix", () => {
    expect(isExcluded("Private/a.md", ["Private/"])).toBe(true);
    expect(isExcluded("Templates2/a.md", ["Templates"])).toBe(true);
    expect(isExcluded("Templates2/a.md", ["Templates/"])).toBe(false);
    expect(isExcluded("a.md", [""])).toBe(false);
  });
});

describe("isConfigured", () => {
  const secrets: Record<string, string> = { "cohere-key": "k" };
  const lookup = (id: string) => secrets[id] ?? null;

  test("Cohere needs a stored key and a model", () => {
    const s = clone(DEFAULT_SEMANTIC_SEARCH_SETTINGS);
    expect(isConfigured(s, lookup)).toBe(false);
    s.cohere.apiKeySecretId = "cohere-key";
    expect(isConfigured(s, lookup)).toBe(true);
    s.cohere.apiKeySecretId = "missing";
    expect(isConfigured(s, lookup)).toBe(false);
  });

  test("OpenAI-compatible needs a base URL and a model; the key is optional but must exist if named", () => {
    const s = clone(DEFAULT_SEMANTIC_SEARCH_SETTINGS);
    s.provider = "openai-compatible";
    expect(isConfigured(s, lookup)).toBe(false);
    s.openaiCompatible.baseUrl = "http://localhost:11434/v1";
    s.openaiCompatible.model = "nomic-embed-text";
    expect(isConfigured(s, lookup)).toBe(true);
    s.openaiCompatible.apiKeySecretId = "missing";
    expect(isConfigured(s, lookup)).toBe(false);
  });
});

describe("parseLines", () => {
  test("one prefix per line, blanks dropped", () => {
    expect(parseLines(" Private/ \n\nArchive/\r\n")).toEqual(["Private/", "Archive/"]);
  });
});

describe("isInsecureRemoteUrl", () => {
  test("flags plain http to another machine", () => {
    expect(isInsecureRemoteUrl("http://192.168.1.20:11434/v1")).toBe(true);
    expect(isInsecureRemoteUrl("http://embeddings.example.com/v1")).toBe(true);
  });

  test("accepts https and http to this computer", () => {
    expect(isInsecureRemoteUrl("https://api.example.com/v1")).toBe(false);
    expect(isInsecureRemoteUrl("http://localhost:11434/v1")).toBe(false);
    expect(isInsecureRemoteUrl("http://127.0.0.1:1234/v1")).toBe(false);
    expect(isInsecureRemoteUrl("http://[::1]:1234/v1")).toBe(false);
  });

  test("an empty or unparsable field is not flagged", () => {
    expect(isInsecureRemoteUrl("")).toBe(false);
    expect(isInsecureRemoteUrl("localhost:11434")).toBe(false);
  });
});
