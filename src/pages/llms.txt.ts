import type { APIRoute } from 'astro';
import { buildLlmsTxtContent } from '../lib/seo';

export const GET: APIRoute = () => {
  const content = buildLlmsTxtContent();
  return new Response(content, {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
    },
  });
};
