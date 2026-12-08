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
  lang?: 'zh-CN' | 'en';
  title: string;
  subtitle: string;
  category: 'gpu-vs-gpu' | 'llm-vs-llm' | 'self-host-vs-api';
  publishedAt?: string;
  updatedAt: string;
  summary: string;
  verdict: string;
  takeaways?: string[];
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

export interface PodcastDialogueTurn {
  speaker: 'host_a' | 'host_b';
  speakerName: string;
  text: string;
}

export interface PodcastAudioMeta {
  url: string;
  bytes: number;
  durationSeconds: number;
  format: 'audio/mpeg';
}

export interface CuratedPodcastEpisode {
  slug: string;
  date: string;
  episodeNumber: number;
  title: string;
  subtitle: string;
  summary: string;
  featuredRadarIds: string[];
  monetizationProviderIds: string[];
  dialogue: PodcastDialogueTurn[];
  audio: PodcastAudioMeta;
}

export interface PodcastMonetizationLink {
  providerId: string;
  providerName: string;
  ctaLabel: string;
  outboundUrl: string;
}

export interface EnrichedPodcastEpisode extends CuratedPodcastEpisode {
  featuredRadarEntries: EnrichedRadarEntry[];
  monetizationLinks: PodcastMonetizationLink[];
  durationFormatted: string;
  sizeFormatted: string;
  dialogueCharCount: number;
}

export type ExtensionKind = 'userscript' | 'vscode-extension' | 'chrome-mv3-zip' | 'agent-skill';

export interface ExtensionArtifactMeta {
  artifactId: string;
  kind: ExtensionKind;
  name: string;
  version: string;
  filename: string;
  downloadUrl: string;
  releaseMirrorUrl: string;
  bytes: number;
  sha256: string;
  defaultMonetizationProviderId?: string;
}

export interface ExtensionArtifactsSnapshot {
  meta: {
    schemaVersion: string;
    builtAt: string;
    publishedAt?: string;
    repo: string;
    releaseTag: string;
    releaseUrl?: string;
    pagesBaseUrl: string;
    artifactCount: number;
  };
  artifacts: ExtensionArtifactMeta[];
}

export interface ExtensionPresetConfig {
  supportedHosts?: string[];
  selectors?: string[];
  sampleCommand?: string;
  defaultPreset?: Record<string, string | number | boolean>;
}

export interface CuratedExtension {
  slug: string;
  artifactId: string;
  kind: ExtensionKind;
  title: string;
  tagline: string;
  summary: string;
  version: string;
  downloadUrl: string;
  sha256: string;
  installSteps: string[];
  useCases: string[];
  monetizationProviderId: string;
  faqs: {
    question: string;
    answer: string;
  }[];
  presetConfig: ExtensionPresetConfig;
}

export interface EnrichedExtension extends CuratedExtension {
  filename: string;
  bytes: number;
  sizeFormatted: string;
  releaseMirrorUrl: string;
  filterGroup: 'userscript' | 'ide-browser' | 'agent-skill';
  monetizationCta: {
    providerId: string;
    providerName: string;
    ctaLabel: string;
    outboundUrl: string;
  };
}

export type CardDeckTheme = 'cyber-emerald' | 'midnight-amber' | 'editorial-slate';
export type CardSlideKind = 'cover' | 'metric-battle' | 'audit-breakdown' | 'verdict-cta';

export interface CardMetricRow {
  label: string;
  leftValue: string;
  rightValue: string;
  highlight?: string;
}

export interface CardSlide {
  slideNumber: number;
  kind: CardSlideKind;
  kicker: string;
  headline: string;
  subheadline?: string;
  bullets?: string[];
  metricRows?: CardMetricRow[];
  footerNote: string;
}

export interface CardSocialCopy {
  xiaohongshuTitle: string;
  xiaohongshuBody: string;
  wechatMarkdown: string;
  xThread: string[];
  devtoMarkdown: string;
}

export interface CuratedCardDeck {
  slug: string;
  date: string;
  title: string;
  subtitle: string;
  theme: CardDeckTheme;
  sourceRefs?: {
    comparisonSlugs?: string[];
    radarIds?: string[];
  };
  slides: CardSlide[];
  monetizationProviderId: string;
  socialCopy: CardSocialCopy;
}

export interface CardDeckReleaseAsset {
  slug: string;
  date: string;
  title: string;
  theme: CardDeckTheme;
  slideCount: number;
  width: number;
  height: number;
  zipFilename: string;
  downloadUrl: string;
  bytes: number;
  sha256: string;
}

export interface CardDecksSnapshot {
  meta: {
    schemaVersion: string;
    generatedAt: string;
    repo: string;
    releaseTag: string;
    releaseUrl: string;
    deckCount: number;
  };
  decks: CardDeckReleaseAsset[];
}

export interface EnrichedCardDeck extends CuratedCardDeck {
  releaseAsset: CardDeckReleaseAsset | null;
  zipSizeFormatted: string;
  monetizationCta: {
    providerId: string;
    providerName: string;
    ctaLabel: string;
    outboundUrl: string;
  };
}

export function withBase(routePath: string): string {
  const rawBase = import.meta.env?.BASE_URL ?? '/';
  const base = rawBase === '/' ? '' : rawBase.replace(/\/+$/, '');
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

export function getCuratedComparisonsEn(): CuratedComparison[] {
  const curatedDir = path.resolve(process.cwd(), 'data', 'curated', 'comparisons-en');
  if (!fs.existsSync(curatedDir)) {
    return [];
  }
  const files = fs
    .readdirSync(curatedDir)
    .filter((f) => f.endsWith('.json'))
    .sort();

  const items = files.map((file) => {
    const raw = fs.readFileSync(path.join(curatedDir, file), 'utf8');
    return JSON.parse(raw) as CuratedComparison;
  });

  return items.sort((a, b) => {
    const dateA = a.publishedAt || a.updatedAt || '';
    const dateB = b.publishedAt || b.updatedAt || '';
    const cmp = dateB.localeCompare(dateA);
    if (cmp !== 0) return cmp;
    return a.slug.localeCompare(b.slug);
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

export function formatDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.round(totalSeconds || 0));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  if (hrs > 0) {
    return `${String(hrs).padStart(2, '0')}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

export function formatFileSize(bytes: number): string {
  const safe = Math.max(0, Number(bytes || 0));
  if (safe >= 1024 * 1024) {
    return `${(safe / (1024 * 1024)).toFixed(2)} MB`;
  }
  if (safe >= 1024) {
    return `${Math.round(safe / 1024)} KB`;
  }
  return `${safe} B`;
}

export function getPodcastEpisodes(): EnrichedPodcastEpisode[] {
  const podcastsDir = path.resolve(process.cwd(), 'data', 'curated', 'podcasts');
  if (!fs.existsSync(podcastsDir)) {
    return [];
  }

  const allRadarIssues = getRadarIssues();
  const radarById = new Map<string, EnrichedRadarEntry>();
  for (const issue of allRadarIssues) {
    for (const entry of issue.entries) {
      if (!radarById.has(entry.id)) {
        radarById.set(entry.id, entry);
      }
    }
  }

  const files = fs
    .readdirSync(podcastsDir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .reverse();

  const episodes: EnrichedPodcastEpisode[] = [];
  for (const file of files) {
    const raw = fs.readFileSync(path.join(podcastsDir, file), 'utf8');
    const ep = JSON.parse(raw) as CuratedPodcastEpisode;
    const featuredRadarEntries = (ep.featuredRadarIds || [])
      .map((id) => radarById.get(id))
      .filter((item): item is EnrichedRadarEntry => Boolean(item));

    const monetizationLinks: PodcastMonetizationLink[] = (ep.monetizationProviderIds || []).map(
      (providerId) => {
        const cfg = getProviderConfig(providerId);
        return {
          providerId,
          providerName: cfg?.name || providerId,
          ctaLabel: cfg?.ctaLabel || `前往 ${cfg?.name || providerId}`,
          outboundUrl: buildOutboundUrl(providerId, cfg?.officialUrl || ''),
        };
      },
    );

    const dialogueCharCount = (ep.dialogue || []).reduce(
      (sum, turn) => sum + (turn.text || '').trim().length,
      0,
    );

    episodes.push({
      ...ep,
      featuredRadarEntries,
      monetizationLinks,
      durationFormatted: formatDuration(ep.audio?.durationSeconds || 0),
      sizeFormatted: formatFileSize(ep.audio?.bytes || 0),
      dialogueCharCount,
    });
  }

  return episodes.sort((a, b) => {
    const dateCmp = b.date.localeCompare(a.date);
    if (dateCmp !== 0) return dateCmp;
    return b.episodeNumber - a.episodeNumber;
  });
}

export function getLatestPodcastEpisode(): EnrichedPodcastEpisode | null {
  const episodes = getPodcastEpisodes();
  return episodes[0] ?? null;
}

export function getExtensionArtifactsSnapshot(): ExtensionArtifactsSnapshot | null {
  const snapPath = path.resolve(process.cwd(), 'data', 'snapshots', 'extension-artifacts.json');
  if (!fs.existsSync(snapPath)) {
    return null;
  }
  try {
    return JSON.parse(fs.readFileSync(snapPath, 'utf8')) as ExtensionArtifactsSnapshot;
  } catch {
    return null;
  }
}

export function getCuratedExtensions(): EnrichedExtension[] {
  const extDir = path.resolve(process.cwd(), 'data', 'curated', 'extensions');
  if (!fs.existsSync(extDir)) {
    return [];
  }

  const snapshot = getExtensionArtifactsSnapshot();
  const artifactById = new Map<string, ExtensionArtifactMeta>(
    (snapshot?.artifacts || []).map((a) => [a.artifactId, a]),
  );

  const kindOrder: Record<ExtensionKind, number> = {
    userscript: 1,
    'vscode-extension': 2,
    'chrome-mv3-zip': 3,
    'agent-skill': 4,
  };

  const files = fs
    .readdirSync(extDir)
    .filter((f) => f.endsWith('.json'))
    .sort();

  const items: EnrichedExtension[] = files.map((file) => {
    const raw = JSON.parse(fs.readFileSync(path.join(extDir, file), 'utf8')) as CuratedExtension;
    const art = artifactById.get(raw.artifactId);
    const cfg = getProviderConfig(raw.monetizationProviderId);
    const bytes = art?.bytes ?? 0;
    const filterGroup: EnrichedExtension['filterGroup'] =
      raw.kind === 'userscript'
        ? 'userscript'
        : raw.kind === 'agent-skill'
          ? 'agent-skill'
          : 'ide-browser';

    return {
      ...raw,
      filename: art?.filename ?? `${raw.slug}`,
      bytes,
      sizeFormatted: formatFileSize(bytes),
      releaseMirrorUrl: art?.releaseMirrorUrl ?? raw.downloadUrl,
      filterGroup,
      monetizationCta: {
        providerId: raw.monetizationProviderId,
        providerName: cfg?.name ?? raw.monetizationProviderId,
        ctaLabel: cfg?.ctaLabel ?? `前往 ${cfg?.name ?? raw.monetizationProviderId}`,
        outboundUrl: buildOutboundUrl(raw.monetizationProviderId, cfg?.officialUrl ?? ''),
      },
    };
  });

  return items.sort((a, b) => {
    const diff = (kindOrder[a.kind] ?? 9) - (kindOrder[b.kind] ?? 9);
    if (diff !== 0) return diff;
    return a.slug.localeCompare(b.slug);
  });
}

export function getCardDecksSnapshot(): CardDecksSnapshot | null {
  const snapPath = path.resolve(process.cwd(), 'data', 'snapshots', 'card-decks.json');
  if (!fs.existsSync(snapPath)) {
    return null;
  }
  try {
    return JSON.parse(fs.readFileSync(snapPath, 'utf8')) as CardDecksSnapshot;
  } catch {
    return null;
  }
}

export function getCuratedCardDecks(): EnrichedCardDeck[] {
  const cardsDir = path.resolve(process.cwd(), 'data', 'curated', 'cards');
  if (!fs.existsSync(cardsDir)) {
    return [];
  }

  const snapshot = getCardDecksSnapshot();
  const assetBySlug = new Map<string, CardDeckReleaseAsset>(
    (snapshot?.decks || []).map((d) => [d.slug, d]),
  );

  const files = fs
    .readdirSync(cardsDir)
    .filter((f) => f.endsWith('.json'))
    .sort();

  const decks: EnrichedCardDeck[] = files.map((file) => {
    const raw = JSON.parse(fs.readFileSync(path.join(cardsDir, file), 'utf8')) as CuratedCardDeck;
    const cfg = getProviderConfig(raw.monetizationProviderId);
    const releaseAsset = assetBySlug.get(raw.slug) ?? null;

    return {
      ...raw,
      releaseAsset,
      zipSizeFormatted: releaseAsset ? formatFileSize(releaseAsset.bytes) : '',
      monetizationCta: {
        providerId: raw.monetizationProviderId,
        providerName: cfg?.name ?? raw.monetizationProviderId,
        ctaLabel: cfg?.ctaLabel ?? `前往 ${cfg?.name ?? raw.monetizationProviderId}`,
        outboundUrl: buildOutboundUrl(raw.monetizationProviderId, cfg?.officialUrl ?? ''),
      },
    };
  });

  return decks.sort((a, b) => {
    const dateCmp = b.date.localeCompare(a.date);
    if (dateCmp !== 0) return dateCmp;
    return a.slug.localeCompare(b.slug);
  });
}

export interface CuratedPrewarmedAudit {
  slug: string;
  kind: 'seo-geo' | 'github-repo';
  target: string;
  title: string;
  updatedAt: string;
  overallScore: number;
  grade: 'A+' | 'A' | 'B' | 'C' | 'D' | 'F';
  summary: string;
  highlights: string[];
  recommendedProviderId: string;
  auditPayload: Record<string, unknown>;
  remediationTemplates: Record<string, unknown>;
}

export function getPrewarmedAudits(): CuratedPrewarmedAudit[] {
  const dir = path.resolve(process.cwd(), 'data', 'curated', 'prewarmed-audits');
  if (!fs.existsSync(dir)) {
    return [];
  }
  const files = fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  return files.map(
    (file) => JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8')) as CuratedPrewarmedAudit,
  );
}
