import fs from 'node:fs';
import path from 'node:path';
import gpuSnapshotRaw from '../../data/snapshots/gpu-pricing.json';
import llmSnapshotRaw from '../../data/snapshots/llm-pricing.json';
import { buildOutboundUrl, getProviderConfig } from './monetization';
import type { GpuOffer, LlmModelPrice } from './vram';

export interface EnrichedGpuOffer extends GpuOffer {
  outboundUrl: string;
  ctaLabel: string;
  usdPerGbHour: number;
}

export interface EnrichedLlmModel extends LlmModelPrice {
  outboundUrl: string;
  ctaLabel: string;
}

export interface GpuSummaryItem {
  gpuModel: string;
  vramGb: number;
  cheapestOnDemandUsd: number | null;
  cheapestOnDemandProvider: string | null;
  cheapestSpotUsd: number | null;
  cheapestSpotProvider: string | null;
  offerCount: number;
}

export interface GpuSnapshot {
  meta: {
    schemaVersion: string;
    fetchedAt: string;
    source: string;
    elapsedSeconds: number;
    liveProvidersSucceeded: string[];
    liveProvidersFailed: Record<string, string>;
    totalOffers: number;
    liveOfferCount: number;
    fallbackOfferCount: number;
    fallbackUsed: boolean;
    fallbackNote: string;
  };
  summaryByGpu: GpuSummaryItem[];
  offers: EnrichedGpuOffer[];
}

export interface LlmSnapshot {
  meta: {
    schemaVersion: string;
    fetchedAt: string;
    source: string;
    sourceUrl: string;
    sourceEtag: string;
    totalRawModels: number;
    selectedCount: number;
  };
  models: EnrichedLlmModel[];
}

export interface VerifiedMetricItem {
  key: string;
  label: string;
  value: number;
  unit: string;
  snapshotSource: 'gpu' | 'llm';
  snapshotRefId: string;
  field: string;
}

export interface CuratedComparison {
  slug: string;
  title: string;
  subtitle: string;
  category: 'gpu-vs-gpu' | 'llm-vs-llm' | 'self-host-vs-api';
  updatedAt: string;
  summary: string;
  verdict: string;
  primaryProviders: string[];
  verifiedMetrics: VerifiedMetricItem[];
  comparisonTable: {
    columns: string[];
    rows: string[][];
  };
  costBreakdown: {
    scenario: string;
    highlights: string[];
  };
  recommendations: {
    title: string;
    audience: string;
    reason: string;
    providerId: string;
  }[];
  faqs: {
    question: string;
    answer: string;
  }[];
}

export type RadarKind = 'github-alpha' | 'show-hn-tool' | 'deal-alert';
export type RadarVerdictTag = 'hardcore-alpha' | 'practical-tool' | 'watch-only' | 'wrapper-warning';

export interface RadarVerifiedStats {
  primaryValue: number;
  primaryUnit: string;
  secondaryValue?: number | null;
  secondaryUnit?: string | null;
  label: string;
}

export interface RadarMonetizationHook {
  providerId: string;
  ctaText: string;
  reason: string;
}

export interface CuratedRadarEntry {
  id: string;
  kind: RadarKind;
  title: string;
  sourceUrl: string;
  verifiedStats: RadarVerifiedStats;
  wrapperRiskScore: number;
  verdictTag: RadarVerdictTag;
  oneLinePitch: string;
  codeAuditNotes: string;
  monetizationHook?: RadarMonetizationHook;
  tags: string[];
}

export interface EnrichedRadarEntry extends CuratedRadarEntry {
  outboundCta?: {
    providerId: string;
    providerName: string;
    ctaText: string;
    reason: string;
    outboundUrl: string;
  };
}

export interface CuratedRadarIssue {
  date: string;
  dailySummary: string;
  entries: CuratedRadarEntry[];
}

export interface EnrichedRadarIssue {
  date: string;
  dailySummary: string;
  entries: EnrichedRadarEntry[];
}

export interface RadarSnapshotMeta {
  fetchedAt: string;
  totalCandidates: number;
  fallbackUsed: boolean;
  githubAuthMode?: string;
}

export function withBase(routePath: string): string {
  const base = (import.meta.env.BASE_URL || '/alpha-radar-hub').replace(/\/+$/, '');
  if (!routePath || routePath === '/') {
    return `${base}/`;
  }
  const clean = routePath.startsWith('/') ? routePath : `/${routePath}`;
  return `${base}${clean}`;
}

export function getGpuSnapshot(): GpuSnapshot {
  const raw = gpuSnapshotRaw as Omit<GpuSnapshot, 'offers'> & { offers: GpuOffer[] };
  const offers: EnrichedGpuOffer[] = raw.offers.map((offer) => {
    const cfg = getProviderConfig(offer.provider);
    return {
      ...offer,
      outboundUrl: buildOutboundUrl(offer.provider, offer.providerUrl),
      ctaLabel: cfg?.ctaLabel || `前往 ${offer.providerName}`,
      usdPerGbHour: Math.round((offer.hourlyPriceUsd / Math.max(1, offer.vramGb)) * 10000) / 10000,
    };
  });
  return {
    meta: raw.meta,
    summaryByGpu: raw.summaryByGpu,
    offers,
  };
}

export function getLlmSnapshot(): LlmSnapshot {
  const raw = llmSnapshotRaw as Omit<LlmSnapshot, 'models'> & { models: LlmModelPrice[] };
  const models: EnrichedLlmModel[] = raw.models.map((model) => {
    const cfg = getProviderConfig(model.provider);
    return {
      ...model,
      outboundUrl: buildOutboundUrl(model.provider, model.providerUrl),
      ctaLabel: cfg?.ctaLabel || `前往 ${model.providerName}`,
    };
  });
  return {
    meta: raw.meta,
    models,
  };
}

export function getCuratedComparisons(): CuratedComparison[] {
  const curatedDir = path.resolve(process.cwd(), 'data', 'curated', 'comparisons');
  if (!fs.existsSync(curatedDir)) {
    return [];
  }
  const files = fs
    .readdirSync(curatedDir)
    .filter((f) => f.endsWith('.json'))
    .sort();

  return files.map((file) => {
    const raw = fs.readFileSync(path.join(curatedDir, file), 'utf8');
    return JSON.parse(raw) as CuratedComparison;
  });
}

export function getRadarIssues(): EnrichedRadarIssue[] {
  const radarDir = path.resolve(process.cwd(), 'data', 'curated', 'radar');
  if (!fs.existsSync(radarDir)) {
    return [];
  }
  const files = fs
    .readdirSync(radarDir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .reverse();

  return files.map((file) => {
    const raw = fs.readFileSync(path.join(radarDir, file), 'utf8');
    const issue = JSON.parse(raw) as CuratedRadarIssue;
    const entries: EnrichedRadarEntry[] = issue.entries.map((entry) => {
      if (!entry.monetizationHook) {
        return { ...entry };
      }
      const cfg = getProviderConfig(entry.monetizationHook.providerId);
      const outboundUrl = buildOutboundUrl(entry.monetizationHook.providerId, cfg?.officialUrl || '');
      return {
        ...entry,
        outboundCta: {
          providerId: entry.monetizationHook.providerId,
          providerName: cfg?.name || entry.monetizationHook.providerId,
          ctaText: entry.monetizationHook.ctaText,
          reason: entry.monetizationHook.reason,
          outboundUrl,
        },
      };
    });
    return {
      date: issue.date,
      dailySummary: issue.dailySummary,
      entries,
    };
  });
}

export function getLatestRadarIssue(): EnrichedRadarIssue | null {
  const issues = getRadarIssues();
  return issues[0] ?? null;
}

export function getRadarSnapshotMeta(): RadarSnapshotMeta | null {
  const snapPath = path.resolve(process.cwd(), 'data', 'snapshots', 'radar-candidates.json');
  if (!fs.existsSync(snapPath)) {
    return null;
  }
  try {
    const parsed = JSON.parse(fs.readFileSync(snapPath, 'utf8'));
    return parsed.meta ?? null;
  } catch {
    return null;
  }
}

export function formatUtcDate(iso: string): string {
  try {
    const d = new Date(iso);
    return d.toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
  } catch {
    return iso;
  }
}
