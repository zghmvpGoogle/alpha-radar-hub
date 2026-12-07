import type { APIRoute } from 'astro';
import { buildSitemapXml } from '../lib/seo';

export const GET: APIRoute = () => {
  const xml = buildSitemapXml();
  return new Response(xml, {
    status: 200,
    headers: {
      'Content-Type': 'application/xml; charset=utf-8',
    },
  });
};
