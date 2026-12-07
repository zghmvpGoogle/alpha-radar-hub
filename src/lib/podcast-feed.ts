import { formatDuration, type EnrichedPodcastEpisode } from './data';

export const PODCAST_SITE_ORIGIN = 'https://zghmvpgoogle.github.io';
export const PODCAST_BASE_PATH = '/alpha-radar-hub';
export const PODCAST_PAGE_URL = `${PODCAST_SITE_ORIGIN}${PODCAST_BASE_PATH}/podcast/`;
export const PODCAST_FEED_URL = `${PODCAST_SITE_ORIGIN}${PODCAST_BASE_PATH}/podcast.xml`;
export const PODCAST_COVER_URL = `${PODCAST_SITE_ORIGIN}${PODCAST_BASE_PATH}/podcast-cover.png`;

function escapeXml(text: string): string {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function toRfc822(dateStr: string): string {
  const parsed = new Date(`${dateStr}T09:00:00Z`);
  return Number.isNaN(parsed.getTime()) ? new Date().toUTCString() : parsed.toUTCString();
}

function buildShowNotes(ep: EnrichedPodcastEpisode): string {
  const lines: string[] = [
    ep.subtitle,
    '',
    ep.summary,
  ];

  if (ep.featuredRadarEntries.length > 0) {
    lines.push('', '本期关联开源项目与雷达审计：');
    for (const entry of ep.featuredRadarEntries) {
      lines.push(
        `- ${entry.title}（${entry.verifiedStats.label} | 防套壳指数 ${entry.wrapperRiskScore}/10）：${entry.sourceUrl}`,
      );
    }
  }

  if (ep.monetizationLinks.length > 0) {
    lines.push('', '本期推荐算力与 API 入口：');
    for (const link of ep.monetizationLinks) {
      lines.push(`- ${link.providerName}（${link.ctaLabel}）：${link.outboundUrl}`);
    }
  }

  lines.push('', `在线收听与完整逐字稿：${PODCAST_PAGE_URL}#${ep.slug}`);
  return lines.join('\n');
}

export function buildPodcastRssXml(episodes: EnrichedPodcastEpisode[]): string {
  const lastBuildDate = episodes[0] ? toRfc822(episodes[0].date) : new Date().toUTCString();
  const channelTitle = 'Alpha Radar Hub — AI 算力与开源微播客';
  const channelSummary =
    '基于实时多云 GPU 报价、主流 LLM API 官方价格快照与每日防套壳开源雷达生成的双人对谈技术微播客，5 分钟掌握算力成本风向与硬核开源黑马。';

  const itemsXml = episodes
    .map((ep) => {
      const epNumStr = String(ep.episodeNumber).padStart(2, '0');
      const itemTitle = `EP ${epNumStr} · ${ep.title}`;
      const itemLink = `${PODCAST_PAGE_URL}#${ep.slug}`;
      const pubDate = toRfc822(ep.date);
      const showNotes = buildShowNotes(ep);
      const duration = formatDuration(ep.audio.durationSeconds);

      return [
        '    <item>',
        `      <title>${escapeXml(itemTitle)}</title>`,
        `      <link>${escapeXml(itemLink)}</link>`,
        `      <guid isPermaLink="false">${escapeXml(`alpha-radar-podcast-${ep.slug}`)}</guid>`,
        `      <pubDate>${escapeXml(pubDate)}</pubDate>`,
        `      <description>${escapeXml(showNotes)}</description>`,
        `      <enclosure url="${escapeXml(ep.audio.url)}" length="${ep.audio.bytes}" type="${escapeXml(ep.audio.format)}" />`,
        `      <itunes:episode>${ep.episodeNumber}</itunes:episode>`,
        `      <itunes:episodeType>full</itunes:episodeType>`,
        `      <itunes:duration>${escapeXml(duration)}</itunes:duration>`,
        `      <itunes:subtitle>${escapeXml(ep.subtitle)}</itunes:subtitle>`,
        `      <itunes:summary>${escapeXml(ep.summary)}</itunes:summary>`,
        '      <itunes:explicit>false</itunes:explicit>',
        `      <itunes:image href="${escapeXml(PODCAST_COVER_URL)}" />`,
        '    </item>',
      ].join('\n');
    })
    .join('\n');

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:itunes="http://www.itunes.com/dtds/podcast-1.0.dtd" xmlns:atom="http://www.w3.org/2005/Atom">',
    '  <channel>',
    `    <title>${escapeXml(channelTitle)}</title>`,
    `    <link>${escapeXml(PODCAST_PAGE_URL)}</link>`,
    `    <atom:link href="${escapeXml(PODCAST_FEED_URL)}" rel="self" type="application/rss+xml" />`,
    `    <description>${escapeXml(channelSummary)}</description>`,
    '    <language>zh-CN</language>',
    `    <lastBuildDate>${escapeXml(lastBuildDate)}</lastBuildDate>`,
    '    <itunes:author>Alpha Radar Hub</itunes:author>',
    `    <itunes:summary>${escapeXml(channelSummary)}</itunes:summary>`,
    '    <itunes:type>episodic</itunes:type>',
    '    <itunes:owner>',
    '      <itunes:name>Alpha Radar Hub</itunes:name>',
    '      <itunes:email>podcast@alpha-radar-hub.dev</itunes:email>',
    '    </itunes:owner>',
    '    <itunes:explicit>false</itunes:explicit>',
    '    <itunes:category text="Technology" />',
    `    <itunes:image href="${escapeXml(PODCAST_COVER_URL)}" />`,
    '    <image>',
    `      <url>${escapeXml(PODCAST_COVER_URL)}</url>`,
    `      <title>${escapeXml(channelTitle)}</title>`,
    `      <link>${escapeXml(PODCAST_PAGE_URL)}</link>`,
    '    </image>',
    itemsXml,
    '  </channel>',
    '</rss>',
    '',
  ].join('\n');
}
