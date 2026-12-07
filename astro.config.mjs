import { defineConfig } from 'astro/config';

export default defineConfig({
  site: 'https://zghmvpgoogle.github.io',
  base: '/alpha-radar-hub',
  trailingSlash: 'always',
  build: {
    format: 'directory',
  },
});
