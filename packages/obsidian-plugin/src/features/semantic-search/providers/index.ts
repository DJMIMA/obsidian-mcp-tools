import { isRerankConfigured, rerankKeyId, type SecretLookup, type SemanticSearchSettings } from "../settings";
import { createCohereProvider } from "./cohere";
import { createOpenAiCompatibleProvider } from "./openaiCompatible";
import { createCohereReranker, type Reranker } from "./rerank";
import type { EmbeddingProvider, HttpFn } from "./types";

export * from "./common";
export * from "./cohere";
export * from "./openaiCompatible";
export * from "./rerank";
export * from "./types";

export function createProvider(
  settings: SemanticSearchSettings,
  getSecret: SecretLookup,
  http: HttpFn,
): EmbeddingProvider {
  if (settings.provider === "cohere") {
    return createCohereProvider({
      apiKey: () => getSecret(settings.cohere.apiKeySecretId) ?? "",
      model: settings.cohere.model,
      queryModel: settings.cohere.queryModel.trim(),
      dimension: settings.cohere.dimension,
      http,
    });
  }
  const o = settings.openaiCompatible;
  return createOpenAiCompatibleProvider({
    baseUrl: o.baseUrl,
    apiKey: () => (o.apiKeySecretId ? getSecret(o.apiKeySecretId) : null),
    model: o.model,
    queryModel: o.queryModel.trim(),
    dimensions: o.dimensions,
    queryPrefix: o.queryPrefix,
    documentPrefix: o.documentPrefix,
    batchSize: o.batchSize,
    http,
  });
}

/** The reranker the settings describe, or null when rerank is off or has no key. */
export function createReranker(settings: SemanticSearchSettings, getSecret: SecretLookup, http: HttpFn): Reranker | null {
  if (!isRerankConfigured(settings, getSecret)) return null;
  const id = rerankKeyId(settings);
  return createCohereReranker({
    apiKey: () => getSecret(id) ?? "",
    model: settings.rerank.model.trim(),
    http,
  });
}
