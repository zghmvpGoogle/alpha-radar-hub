import type { APIRoute } from 'astro';
import { getRadarIssues, type RadarVerdictTag } from '../../lib/data';

const SITE_ORIGIN = 'https://zghmvpgoogle.github.io';
const BASE_PATH = '/alpha-radar-hub';

const VERDICT_LABELS: Record<RadarVerdictTag, string> = {
  'hardcore-alpha': '硬核黑马',
  'practical-tool': '实用利器',
  'watch-only': '观望观察',
  'wrapper-warning': '套壳排雷',
};

function escapeXml(text: string): string {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function toRfc822(dateStr: string): string {
  const parsed = new Date(`${dateStr}T08:00:00Z`);
  return Number.isNaN(parsed.getTime()) ? new Date().toUTCString() : parsed.toUTCString();
}

export const GET: APIRoute = () => {
  const issues = getRadarIssues();
  const radarPageUrl = `${SITE_ORIGIN}${BASE_PATH}/radar/`;
  const feedUrl = `${SITE_ORIGIN}${BASE_PATH}/radar/rss.xml`;
  const lastBuildDate = issues[0] ? toRfc822(issues[0].date) : new Date().toUTCString();

  const itemsXml = issues
    .flatMap((issue) =>
      issue.entries.map((entry) => {
        const verdictLabel = VERDICT_LABELS[entry.verdictTag] || entry.verdictTag;
        const pubDate = toRfc822(issue.date);
        const descParts = [
          `[${verdictLabel} | 防套壳指数 ${entry.wrapperRiskScore}/10 | ${entry.verifiedStats.label}]`,
          entry.oneLinePitch,
          `代码特征审计：${entry.codeAuditNotes}`,
          entry.outboundCta
            ? `关联算力/API：${entry.outboundCta.ctaText}（${entry.outboundCta.outboundUrl}）`
            : '',
          `完整静态归档：${radarPageUrl}`,
        ].filter(Boolean);

        const categoriesXml = [entry.kind, entry.verdictTag, ...entry.tags]
          .map((cat) => `      <category>${escapeXml(cat)}</category>`)
          .join('\n');

        return [
          '    <item>',
          `      <title>${escapeXml(`[${verdictLabel}] ${entry.title}`)}</title>`,
          `      <link>${escapeXml(entry.sourceUrl)}</link>`,
          `      <guid isPermaLink="false">${escapeXml(`alpha-radar-${issue.date}-${entry.id}`)}</guid>`,
          `      <pubDate>${escapeXml(pubDate)}</pubDate>`,
          categoriesXml,
          `      <description>${escapeXml(descParts.join('\n\n'))}</description>`,
          '    </item>',
        ].join('\n');
      }),
    )
    .join('\n');

  const xml = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">',
    '  <channel>',
    '    <title>Alpha Radar Hub — 早期开源黑马与限免工具雷达</title>',
    `    <link>${escapeXml(radarPageUrl)}</link>`,
    `    <atom:link href="${escapeXml(feedUrl)}" rel="self" type="application/rss+xml" />`,
    '    <description>每日基于 GitHub 官方 REST API 与 Hacker News Algolia Show HN 抓取的早期开源黑马与限免工具，附顶层代码树防套壳审计。</description>',
    '    <language>zh-CN</language>',
    `    <lastBuildDate>${escapeXml(lastBuildDate)}</lastBuildDate>`,
    itemsXml,
    '  </channel>',
    '</rss>',
    '',
  ].join('\n');

  return new Response(xml, {
    status: 200,
    headers: {
      'Content-Type': 'application/rss+xml; charset=utf-8',
    },
  });
};
