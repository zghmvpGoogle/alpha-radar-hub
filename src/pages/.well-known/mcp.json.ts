import type { APIRoute } from 'astro';
import { buildMcpDiscoveryDocument } from '../../../packages/live-gateway/src/discovery.mjs';
import { getLiveApiBaseUrl } from '../../lib/monetization';
import { SITE_ORIGIN } from '../../lib/seo';

export const GET: APIRoute = () => {
  const doc = buildMcpDiscoveryDocument({
    siteBaseUrl: SITE_ORIGIN,
    apiBaseUrl: getLiveApiBaseUrl() || 'https://alpha-api.19970128.xyz',
  });
  return new Response(JSON.stringify(doc, null, 2) + '\n', {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Access-Control-Allow-Origin': '*',
    },
  });
};
