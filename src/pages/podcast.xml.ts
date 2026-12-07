import type { APIRoute } from 'astro';
import { getPodcastEpisodes } from '../lib/data';
import { buildPodcastRssXml } from '../lib/podcast-feed';

export const GET: APIRoute = () => {
  const episodes = getPodcastEpisodes();
  const xml = buildPodcastRssXml(episodes);

  return new Response(xml, {
    status: 200,
    headers: {
      'Content-Type': 'application/rss+xml; charset=utf-8',
    },
  });
};
