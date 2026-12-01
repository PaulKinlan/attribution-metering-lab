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
}

export type EconomicsModelId = "zero-click" | "hard-block" | "metered-attribution";

export interface EconomicsModelResult {
  id: EconomicsModelId;
  label: string;
  description: string;
  crawlRequests: number;
  crawlCostUsd: number;
  attributedReads: number;
  publisherClicks: number;
  referralRevenueUsd: number;
  netSustainabilityUsd: number;
  clickToReadRatio: number;
}

export interface PublisherEconomicsSimulation {
  inputs: EconomicsInputs;
  breakEvenCtr: number | null;
  models: [EconomicsModelResult, EconomicsModelResult, EconomicsModelResult];
  byId: Record<EconomicsModelId, EconomicsModelResult>;
}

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
