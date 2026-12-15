import { SEARCH_MAX_TEXT_CHARS_DEFAULT } from "shared";
import { CHUNKER_VERSION } from "./chunker";

export const COHERE_DIMENSIONS = [256, 512, 768, 1024, 1536, 2048] as const;
export type CohereDimension = (typeof COHERE_DIMENSIONS)[number];
export type ProviderKind = "cohere" | "openai-compatible";

export const RERANK_CANDIDATES_DEFAULT = 50;
export const RERANK_CANDIDATES_MAX = 200;

export interface RerankSettings {
  enabled: boolean;
  /** A Cohere rerank model, e.g. rerank-v5.0-fast or rerank-v5.0-pro. */
  model: string;
  /** How many sections from the vector search are sent to the reranker; the best `limit` of them are returned. */
  candidates: number;
  /** Empty uses the Cohere embedding key. */
  apiKeySecretId: string;
}

export interface SemanticSearchSettings {
  provider: ProviderKind;
  cohere: {
    model: string;
    /**
     * Model that embeds search queries; empty uses `model`. Not part of the fingerprint: the stored
     * vectors come from `model` alone, so changing it needs no rebuild.
     */
    queryModel: string;
    dimension: CohereDimension;
    apiKeySecretId: string;
  };
  openaiCompatible: {
    baseUrl: string;
    model: string;
    /** Model that embeds search queries; empty uses `model`. Needs no rebuild. */
    queryModel: string;
    /** Sent as `dimensions` only when set. */
    dimensions: number | null;
    /** Empty for servers that need no key (Ollama, LM Studio). */
    apiKeySecretId: string;
    queryPrefix: string;
    documentPrefix: string;
    batchSize: number;
  };
  /** Path prefixes never sent to the embedding API. */
  excludeFolders: string[];
  maxChunkChars: number;
  /** Characters of each section's text returned by a search; 0 returns whole sections. Does not affect the index. */
  resultMaxChars: number;
  /**
   * Sections under a heading starting with one of these (case-insensitive) are left out of
   * search results, e.g. lists of related notes. Applied when searching, so the index is not rebuilt.
   */
  excludeHeadings: string[];
  /** Reorders the vector search's best sections with a rerank model. Applied when searching; the index is not rebuilt. */
  rerank: RerankSettings;
}

export const DEFAULT_SEMANTIC_SEARCH_SETTINGS: SemanticSearchSettings = {
  provider: "cohere",
  cohere: { model: "embed-v5.0-fast", queryModel: "", dimension: 1024, apiKeySecretId: "" },
  openaiCompatible: {
    baseUrl: "",
    model: "",
    queryModel: "",
    dimensions: null,
    apiKeySecretId: "",
    queryPrefix: "",
    documentPrefix: "",
    batchSize: 64,
  },
  excludeFolders: [],
  maxChunkChars: 4000,
  resultMaxChars: SEARCH_MAX_TEXT_CHARS_DEFAULT,
  excludeHeadings: [],
  rerank: { enabled: false, model: "rerank-v5.0-fast", candidates: RERANK_CANDIDATES_DEFAULT, apiKeySecretId: "" },
};

/** A whole number at least `min`, or null when `value` is not one (a cleared field arrives as null). */
function atLeast(value: unknown, min: number): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= min ? Math.floor(value) : null;
}

/**
 * Fills fields missing from stored settings (an older data.json) with the defaults,
 * and replaces numbers that would make chunking or batching loop forever.
 */
export function withDefaults(stored: Partial<SemanticSearchSettings> | undefined): SemanticSearchSettings {
  const d = DEFAULT_SEMANTIC_SEARCH_SETTINGS;
  const openai = { ...d.openaiCompatible, ...stored?.openaiCompatible };
  return {
    ...d,
    ...stored,
    cohere: { ...d.cohere, ...stored?.cohere },
    openaiCompatible: {
      ...openai,
      batchSize: atLeast(openai.batchSize, 1) ?? d.openaiCompatible.batchSize,
      dimensions: atLeast(openai.dimensions, 1),
    },
    excludeFolders: [...(stored?.excludeFolders ?? d.excludeFolders)],
    maxChunkChars: atLeast(stored?.maxChunkChars, 200) ?? d.maxChunkChars,
    resultMaxChars: atLeast(stored?.resultMaxChars, 0) ?? d.resultMaxChars,
    excludeHeadings: [...(stored?.excludeHeadings ?? d.excludeHeadings)],
    rerank: {
      ...d.rerank,
      ...stored?.rerank,
      candidates: Math.min(
        atLeast(stored?.rerank?.candidates, 1) ?? d.rerank.candidates,
        RERANK_CANDIDATES_MAX,
      ),
    },
  };
}

/** Everything that changes the vectors. A different fingerprint means the index must be rebuilt. */
export interface IndexFingerprint {
  provider: ProviderKind;
  model: string;
  /** null for OpenAI-compatible models whose dimension is not fixed in the settings. */
  dimension: number | null;
  queryPrefix: string;
  documentPrefix: string;
  maxChunkChars: number;
  chunkerVersion: number;
}

export function fingerprintOf(s: SemanticSearchSettings): IndexFingerprint {
  if (s.provider === "cohere") {
    return {
      provider: "cohere",
      model: s.cohere.model,
      dimension: s.cohere.dimension,
      queryPrefix: "",
      documentPrefix: "",
      maxChunkChars: s.maxChunkChars,
      chunkerVersion: CHUNKER_VERSION,
    };
  }
  const o = s.openaiCompatible;
  return {
    provider: "openai-compatible",
    model: o.model,
    dimension: o.dimensions,
    queryPrefix: o.queryPrefix,
    documentPrefix: o.documentPrefix,
    maxChunkChars: s.maxChunkChars,
    chunkerVersion: CHUNKER_VERSION,
  };
}

/** Readable, order-stable JSON, so equal fingerprints are equal strings. */
export function fingerprintKey(fp: IndexFingerprint): string {
  return JSON.stringify({
    provider: fp.provider,
    model: fp.model,
    dimension: fp.dimension,
    queryPrefix: fp.queryPrefix,
    documentPrefix: fp.documentPrefix,
    maxChunkChars: fp.maxChunkChars,
    chunkerVersion: fp.chunkerVersion,
  });
}

export function modelLabel(fp: IndexFingerprint): string {
  return `${fp.provider}/${fp.model}${fp.dimension ? `@${fp.dimension}` : ""}`;
}

/** The model that embeds queries when it differs from the index model, otherwise null. */
export function distinctQueryModel(s: SemanticSearchSettings): string | null {
  const { model, queryModel } = s.provider === "cohere" ? s.cohere : s.openaiCompatible;
  const q = queryModel.trim();
  return q !== "" && q !== model.trim() ? q : null;
}

/** "cohere/embed-v5.0-pro@1024", plus the query model when it differs. */
export function searchModelLabel(fp: IndexFingerprint, s: SemanticSearchSettings): string {
  const query = distinctQueryModel(s);
  return query ? `${modelLabel(fp)} (queries: ${query})` : modelLabel(fp);
}

/** The secret holding the rerank key: its own, or the Cohere embedding key. */
export function rerankKeyId(s: SemanticSearchSettings): string {
  return s.rerank.apiKeySecretId || s.cohere.apiKeySecretId;
}

export function isRerankConfigured(s: SemanticSearchSettings, getSecret: SecretLookup): boolean {
  if (!s.rerank.enabled || s.rerank.model.trim() === "") return false;
  const id = rerankKeyId(s);
  return id !== "" && !!getSecret(id);
}

export function isExcluded(path: string, excludeFolders: string[]): boolean {
  return excludeFolders.some((prefix) => prefix.length > 0 && path.startsWith(prefix));
}

export type SecretLookup = (id: string) => string | null;

export function isConfigured(s: SemanticSearchSettings, getSecret: SecretLookup): boolean {
  if (s.provider === "cohere") {
    return s.cohere.model.trim() !== "" && s.cohere.apiKeySecretId !== "" && !!getSecret(s.cohere.apiKeySecretId);
  }
  const o = s.openaiCompatible;
  if (o.baseUrl.trim() === "" || o.model.trim() === "") return false;
  return o.apiKeySecretId === "" || !!getSecret(o.apiKeySecretId);
}

export function requiresRebuild(a: SemanticSearchSettings, b: SemanticSearchSettings): boolean {
  return fingerprintKey(fingerprintOf(a)) !== fingerprintKey(fingerprintOf(b));
}

/**
 * True when `baseUrl` is plain http to another machine, so note text and the
 * API key would cross the network unencrypted. http to this machine (Ollama,
 * LM Studio) is fine.
 */
export function isInsecureRemoteUrl(baseUrl: string): boolean {
  let url: URL;
  try {
    url = new URL(baseUrl.trim());
  } catch {
    return false;
  }
  if (url.protocol !== "http:") return false;
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  return !(host === "localhost" || host.endsWith(".localhost") || host === "::1" || /^127\./.test(host));
}

/** One entry per non-blank line, trimmed: the excluded folders and excluded headings text areas. */
export function parseLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}
