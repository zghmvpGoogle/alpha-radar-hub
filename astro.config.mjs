import { defineConfig } from 'astro/config';

export default defineConfig({
  site: 'https://alpha.19970128.xyz',
  trailingSlash: 'always',
  build: {
    format: 'directory',
  },
});
