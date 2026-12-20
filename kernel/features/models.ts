import type { SentinelClient } from "../core/clients/sentinel.js";

export interface CatalogModel {
  id: string;
  name: string;
  context_length: number;
  prompt_price_per_m: number | null;
  completion_price_per_m: number | null;
  is_free: boolean;
  is_router: boolean;
  input_modalities: string[];
}

function parsePricePerMillion(raw: string | number | undefined): { value: number | null; isRouter: boolean } {
  if (raw === undefined || raw === null || raw === "") return { value: null, isRouter: false };
  const num = Number(raw);
  if (!Number.isFinite(num)) return { value: null, isRouter: false };
  if (num < 0) return { value: null, isRouter: true };
  return { value: Number((num * 1_000_000).toFixed(4)), isRouter: false };
}

export class ModelsCatalog {
  private cache: { models: CatalogModel[]; expiresAt: number } | null = null;

  constructor(private readonly sentinel: SentinelClient) {}

  async list(): Promise<CatalogModel[]> {
    if (this.cache && this.cache.expiresAt > Date.now()) {
      return this.cache.models;
    }
    const raw = (await this.sentinel.listModels()) as {
      data?: Array<{
        id: string;
        name?: string;
        context_length?: number;
        pricing?: { prompt?: string; completion?: string };
        architecture?: { input_modalities?: string[] };
      }>;
    };
    const models = (raw.data ?? []).map((m) => {
      const prompt = parsePricePerMillion(m.pricing?.prompt);
      const completion = parsePricePerMillion(m.pricing?.completion);
      const isFree = m.id.endsWith(":free") || (prompt.value === 0 && completion.value === 0);
      return {
        id: m.id,
        name: m.name ?? m.id,
        context_length: Number(m.context_length ?? 0),
        prompt_price_per_m: prompt.value,
        completion_price_per_m: completion.value,
        is_free: isFree,
        is_router: prompt.isRouter || completion.isRouter,
        input_modalities: m.architecture?.input_modalities ?? ["text"],
      };
    });
    this.cache = { models, expiresAt: Date.now() + 5 * 60_000 };
    return models;
  }
}
