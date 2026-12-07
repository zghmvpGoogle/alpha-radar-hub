import type { APIRoute } from 'astro';
import { buildLlmsFullTxtContent } from '../lib/seo';

export const GET: APIRoute = () => {
  const content = buildLlmsFullTxtContent();
  return new Response(content, {
    status: 200,
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
    },
  });
};
