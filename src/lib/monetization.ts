import monetizationConfig from '../../config/monetization.json';

export interface ProviderMonetizationConfig {
  id: string;
  name: string;
  category: string;
  officialUrl: string;
  affiliateUrl: string;
  referralParam: string;
  ctaLabel?: string;
}

export interface SponsorConfig {
  id: string;
  name: string;
  label: string;
  url: string;
  enabled: boolean;
}

export interface ChannelsConfig {
  telegramUrl?: string;
  greasyForkUrl?: string;
  openVsxUrl?: string;
  skillPayUrl?: string;
  gumroadUrl?: string;
  afdianUrl?: string;
  apifyActorUrl?: string;
  liveApiBaseUrl?: string;
  rapidApiUrl?: string;
}

export interface MonetizationConfig {
  utmSource: string;
  channels?: ChannelsConfig;
  providers: Record<string, ProviderMonetizationConfig>;
  sponsors: SponsorConfig[];
}

const DEFAULT_CONFIG = monetizationConfig as MonetizationConfig;

const PROVIDER_ALIASES: Record<string, string> = {
  lambda: 'lambdalabs',
  'lambda-labs': 'lambdalabs',
  'lambda labs': 'lambdalabs',
  vast: 'vastai',
  'vast.ai': 'vastai',
  'vast-ai': 'vastai',
  'runpod.io': 'runpod',
  'together_ai': 'together',
  'together-ai': 'together',
  togetherai: 'together',
  'fireworks_ai': 'fireworks',
  'fireworks-ai': 'fireworks',
  fireworksai: 'fireworks',
  gemini: 'google',
  'vertex_ai': 'google',
  'google-cloud': 'gcp',
  datacrunch: 'verda',
  'digital-ocean': 'digitalocean',
  'tensor-dock': 'tensordock',
};

export function normalizeProviderId(providerId: string): string {
  const key = (providerId || '').trim().toLowerCase();
  return PROVIDER_ALIASES[key] ?? key;
}

export function getProviderConfig(
  providerId: string,
  config: MonetizationConfig = DEFAULT_CONFIG,
): ProviderMonetizationConfig | undefined {
  const normalized = normalizeProviderId(providerId);
  return config.providers[normalized];
}

export function getSponsors(config: MonetizationConfig = DEFAULT_CONFIG): SponsorConfig[] {
  return (config.sponsors ?? []).filter((item) => item.enabled && Boolean(item.url?.trim()));
}

export function getTelegramChannelUrl(config: MonetizationConfig = DEFAULT_CONFIG): string {
  return (config.channels?.telegramUrl || '').trim();
}

export interface DistributionChannels {
  greasyForkUrl: string;
  openVsxUrl: string;
  skillPayUrl: string;
  gumroadUrl: string;
  afdianUrl: string;
  apifyActorUrl: string;
  liveApiBaseUrl: string;
  rapidApiUrl: string;
}

export function getDistributionChannels(
  config: MonetizationConfig = DEFAULT_CONFIG,
): DistributionChannels {
  return {
    greasyForkUrl: (config.channels?.greasyForkUrl || '').trim(),
    openVsxUrl: (config.channels?.openVsxUrl || '').trim(),
    skillPayUrl: (config.channels?.skillPayUrl || '').trim(),
    gumroadUrl: (config.channels?.gumroadUrl || '').trim(),
    afdianUrl: (config.channels?.afdianUrl || '').trim(),
    apifyActorUrl: (config.channels?.apifyActorUrl || '').trim(),
    liveApiBaseUrl: (config.channels?.liveApiBaseUrl || '').trim(),
    rapidApiUrl: (config.channels?.rapidApiUrl || '').trim(),
  };
}

export function getApifyActorUrl(config: MonetizationConfig = DEFAULT_CONFIG): string {
  return (config.channels?.apifyActorUrl || '').trim();
}

export function getLiveApiBaseUrl(config: MonetizationConfig = DEFAULT_CONFIG): string {
  return (config.channels?.liveApiBaseUrl || '').trim().replace(/\/+$/, '');
}

export function getRapidApiUrl(config: MonetizationConfig = DEFAULT_CONFIG): string {
  return (config.channels?.rapidApiUrl || '').trim();
}

/**
 * Build a safe outbound URL for a provider.
 *
 * Rules:
 * - If both `affiliateUrl` and `referralParam` are empty (or provider is unknown),
 *   return a clean direct URL (`fallbackUrl` if provided, else provider's `officialUrl`).
 * - When `affiliateUrl` and/or `referralParam` is populated, use `affiliateUrl` (if set)
 *   or the official/fallback URL, cleanly append `referralParam` key/value pairs and
 *   `utm_source=<utmSource>` while preserving any existing query params and hash fragments.
 */
export function buildOutboundUrl(
  providerId: string,
  fallbackUrl: string,
  config: MonetizationConfig = DEFAULT_CONFIG,
): string {
  const provider = getProviderConfig(providerId, config);
  const cleanFallback = (fallbackUrl || '').trim();
  const officialBase = cleanFallback || provider?.officialUrl?.trim() || '';

  if (!provider) {
    return officialBase;
  }

  const affiliateUrl = (provider.affiliateUrl || '').trim();
  const referralParam = (provider.referralParam || '').trim();

  // Neither affiliateUrl nor referralParam configured -> clean official direct link
  if (!affiliateUrl && !referralParam) {
    return cleanFallback || provider.officialUrl?.trim() || '';
  }

  const baseTarget = affiliateUrl || cleanFallback || provider.officialUrl?.trim() || '';
  if (!baseTarget) {
    return '';
  }

  let parsed: URL;
  try {
    parsed = new URL(baseTarget);
  } catch {
    return baseTarget;
  }

  if (referralParam) {
    const cleanedParam = referralParam.replace(/^[?&]+/, '');
    const extraParams = new URLSearchParams(cleanedParam);
    for (const [k, v] of extraParams.entries()) {
      if (k && !parsed.searchParams.has(k)) {
        parsed.searchParams.set(k, v);
      }
    }
  }

  const utmSource = (config.utmSource || 'alpha-radar-hub').trim();
  if (utmSource && !parsed.searchParams.has('utm_source')) {
    parsed.searchParams.set('utm_source', utmSource);
  }

  return parsed.toString();
}

export function getMonetizationConfig(): MonetizationConfig {
  return DEFAULT_CONFIG;
}

export function getLocalizedProviderCtaLabel(
  providerId: string,
  lang: 'zh-CN' | 'en' = 'zh-CN',
  fallbackName?: string,
  config: MonetizationConfig = DEFAULT_CONFIG,
): string {
  const provider = getProviderConfig(providerId, config);
  const displayName = provider?.name || fallbackName || providerId;
  if (lang === 'en') {
    if (provider?.category === 'gpu') {
      return `Deploy on ${displayName}`;
    }
    if (provider?.category === 'llm') {
      return `Open ${displayName} API`;
    }
    return `Visit ${displayName}`;
  }
  return provider?.ctaLabel || `前往 ${displayName}`;
}
