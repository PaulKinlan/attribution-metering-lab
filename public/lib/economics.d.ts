export interface PublisherSpan {
  readonly spanId: string;
  readonly heading: string;
  readonly text: string;
  readonly prefix?: string;
  readonly suffix?: string;
}

export interface PublisherDoc {
  readonly id: string;
  readonly title: string;
  readonly url: string;
  readonly author: string;
  readonly publishedAt: string;
  readonly summary: string;
  readonly spans: readonly PublisherSpan[];
}

export interface TextFragmentOptions {
  prefix?: string;
  suffix?: string;
  textEnd?: string;
}

export interface EconomicsInputs {
  monthlyQueries: number;
  originCrawlRate: number;
  referralCtr: number;
  crawlCostPer1k: number;
  referralValueUsd: number;
  cacheSavingsRate?: number;
  stripLossRate?: number;
  paywallConversionRate?: number;
  subscriptionArpuUsd?: number;
}

export interface ResolvedEconomicsInputs {
  monthlyQueries: number;
  originCrawlRate: number;
  referralCtr: number;
  crawlCostPer1k: number;
  referralValueUsd: number;
  cacheSavingsRate: number;
  stripLossRate: number;
  paywallConversionRate: number;
  subscriptionArpuUsd: number;
}

export type EconomicsModelId = "zero-click" | "hard-block" | "metered-attribution";

export interface EconomicsModelResult {
  id: EconomicsModelId;
  label: string;
  description: string;
  crawlRequests: number;
  crawlCostUsd: number;
  attributedReads: number;
  unattributedReads: number;
  publisherClicks: number;
  paywallSubscribers: number;
  referralRevenueUsd: number;
  subscriptionRevenueUsd: number;
  totalRevenueUsd: number;
  netSustainabilityUsd: number;
  clickToReadRatio: number;
}

export interface PublisherEconomicsSimulation {
  inputs: ResolvedEconomicsInputs;
  breakEvenCtr: number | null;
  models: [EconomicsModelResult, EconomicsModelResult, EconomicsModelResult];
  byId: Record<EconomicsModelId, EconomicsModelResult>;
}

export const DEFAULT_CACHE_SAVINGS_RATE: number;
export const DEFAULT_STRIP_LOSS_RATE: number;
export const DEFAULT_PAYWALL_CONVERSION_RATE: number;
export const DEFAULT_SUBSCRIPTION_ARPU_USD: number;

export const PUBLISHER_DOCS: readonly PublisherDoc[];

export function encodeTextFragmentComponent(value: string): string;

export function buildTextFragmentUrl(
  baseUrl: string,
  snippet: string,
  options?: TextFragmentOptions
): string;

export function simulatePublisherEconomics(
  params: EconomicsInputs
): PublisherEconomicsSimulation;
