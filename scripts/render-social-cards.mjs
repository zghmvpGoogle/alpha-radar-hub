#!/usr/bin/env node
/**
 * Ego Lite 3:4 High-Res Visual Card PNG Exporter & GitHub Release Publisher (`pnpm run cards:render-png`).
 *
 * STRICT BROWSER POLICY:
 *   - Uses `ego-browser nodejs` connected to local Ego Lite ONLY.
 *   - NEVER imports or launches Playwright or Puppeteer.
 *   - Operates strictly inside an isolated `taskSpace("stage6-cards-render")` and NEVER reads,
 *     switches to, or closes the user's `id: 0` space or tabs.
 *   - Always closes the task space via `await task.finish({ keep: [] })`.
 *   - Saves large PNG / ZIP binaries into gitignored `dist-cards/` (never committed to Git).
 *   - With `--upload-release`: creates/updates GitHub Release `social-card-decks` (`--clobber`)
 *     and writes lightweight metadata to `data/snapshots/card-decks.json`.
 */

import { execFileSync, spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

export const DEFAULT_REPO = 'zghmvpGoogle/alpha-radar-hub';
export const DEFAULT_RELEASE_TAG = 'social-card-decks';
export const DEFAULT_BASE_PATH = '';
export const TASK_SPACE_NAME = 'stage6-cards-render';
export const CARD_CSS_WIDTH = 900;
export const CARD_CSS_HEIGHT = 1200;
export const CARD_DPR = 2;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.xml': 'application/xml; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.woff2': 'font/woff2',
  '.ico': 'image/x-icon',
};

function parseArgs(argv) {
  const args = {
    baseUrl: '',
    slug: '',
    outDir: path.join(ROOT_DIR, 'dist-cards'),
    uploadRelease: false,
    repo: DEFAULT_REPO,
    tag: DEFAULT_RELEASE_TAG,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--base-url' && argv[i + 1]) args.baseUrl = argv[++i].replace(/\/+$/, '');
    else if (token === '--slug' && argv[i + 1]) args.slug = argv[++i];
    else if (token === '--out-dir' && argv[i + 1]) args.outDir = path.resolve(argv[++i]);
    else if (token === '--upload-release') args.uploadRelease = true;
    else if (token === '--repo' && argv[i + 1]) args.repo = argv[++i];
    else if (token === '--tag' && argv[i + 1]) args.tag = argv[++i];
  }
  return args;
}

export function loadCuratedCardDecks(rootDir = ROOT_DIR, filterSlug = '') {
  const cardsDir = path.join(rootDir, 'data', 'curated', 'cards');
  if (!fs.existsSync(cardsDir)) return [];
  const files = fs
    .readdirSync(cardsDir)
    .filter((f) => f.endsWith('.json'))
    .sort();
  const decks = files.map((file) => JSON.parse(fs.readFileSync(path.join(cardsDir, file), 'utf8')));
  if (filterSlug) {
    return decks.filter((d) => d.slug === filterSlug);
  }
  return decks;
}

export function startStaticDistServer(distDir, basePath = DEFAULT_BASE_PATH) {
  if (!fs.existsSync(distDir)) {
    throw new Error(`Missing built site directory at ${distDir}. Run "pnpm run build" first.`);
  }

  const normalizedBase = basePath.replace(/\/+$/, '');

  return new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      try {
        const reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
        let pathname = decodeURIComponent(reqUrl.pathname);
        if (normalizedBase && pathname === normalizedBase) {
          pathname = '/';
        } else if (normalizedBase && pathname.startsWith(normalizedBase + '/')) {
          pathname = pathname.slice(normalizedBase.length);
        }

        let targetPath = path.join(distDir, pathname);
        if (!targetPath.startsWith(distDir)) {
          res.writeHead(403);
          res.end('Forbidden');
          return;
        }

        if (fs.existsSync(targetPath) && fs.statSync(targetPath).isDirectory()) {
          targetPath = path.join(targetPath, 'index.html');
        } else if (!fs.existsSync(targetPath) && fs.existsSync(targetPath + '/index.html')) {
          targetPath = path.join(targetPath, 'index.html');
        }

        if (!fs.existsSync(targetPath) || !fs.statSync(targetPath).isFile()) {
          res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Not Found');
          return;
        }

        const ext = path.extname(targetPath).toLowerCase();
        const contentType = MIME_TYPES[ext] || 'application/octet-stream';
        res.writeHead(200, { 'Content-Type': contentType });
        fs.createReadStream(targetPath).pipe(res);
      } catch (err) {
        res.writeHead(500);
        res.end(err.message);
      }
    });

    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        baseUrl: `http://127.0.0.1:${addr.port}`,
      });
    });
  });
}

export function buildEgoRenderScript(jobs) {
  const cfgLiteral = JSON.stringify({
    spaceName: TASK_SPACE_NAME,
    width: CARD_CSS_WIDTH,
    height: CARD_CSS_HEIGHT,
    dpr: CARD_DPR,
    jobs,
  });

  return `
const CFG = ${cfgLiteral};
const task = await taskSpace(CFG.spaceName);
const page = task.page("p1");
const results = [];

try {
  await page.cdp("Emulation.setDeviceMetricsOverride", {
    width: CFG.width,
    height: CFG.height,
    deviceScaleFactor: CFG.dpr,
    mobile: false,
  });

  for (const job of CFG.jobs) {
    await page.goto(job.url, { timeout: 30000 });
    await page.waitForSelector('#card-capture-stage[data-capture-ready="1"]', { timeout: 15000 });
    await page.evaluate(async () => {
      if (document.fonts && document.fonts.ready) {
        await document.fonts.ready;
      }
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    });
    const savedPath = await page.screenshot({ path: job.outputPath });
    results.push({
      slug: job.slug,
      slideNumber: job.slideNumber,
      outputPath: savedPath,
    });
  }

  console.log(JSON.stringify({ ok: true, count: results.length, results }));
} finally {
  await task.finish({ keep: [] });
}
`;
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function createZipArchive(sourceDir, zipFilePath, fileNames) {
  if (fs.existsSync(zipFilePath)) {
    fs.unlinkSync(zipFilePath);
  }
  const zipAttempt = spawnSync('zip', ['-q', '-j', zipFilePath, ...fileNames.map((f) => path.join(sourceDir, f))], {
    encoding: 'utf8',
  });
  if (!zipAttempt.error && zipAttempt.status === 0) {
    return;
  }

  // Fallback to python3 zipfile (standard library, zero external deps)
  const pyCode = [
    'import os, sys, zipfile',
    'zip_path = sys.argv[1]',
    'files = sys.argv[2:]',
    'with zipfile.ZipFile(zip_path, "w", compression=zipfile.ZIP_DEFLATED) as zf:',
    '  for fp in files:',
    '    zf.write(fp, arcname=os.path.basename(fp))',
  ].join('\n');
  execFileSync('python3', ['-c', pyCode, zipFilePath, ...fileNames.map((f) => path.join(sourceDir, f))], {
    stdio: 'inherit',
  });
}

function writeDeckCopyReadme(deck, deckOutDir) {
  const lines = [
    `# ${deck.title}`,
    '',
    `Date: ${deck.date} | Theme: ${deck.theme} | Slides: ${deck.slides.length}`,
    `Canonical URL: https://alpha.19970128.xyz/cards/${deck.slug}/`,
    '',
    '## 小红书标题',
    deck.socialCopy.xiaohongshuTitle,
    '',
    '## 小红书正文',
    deck.socialCopy.xiaohongshuBody,
    '',
    '## 微信公众号 Markdown',
    deck.socialCopy.wechatMarkdown,
    '',
    '## X Thread',
    ...deck.socialCopy.xThread.map((t, i) => `### Post ${i + 1}\n${t}\n`),
    '## Dev.to Markdown',
    deck.socialCopy.devtoMarkdown,
    '',
  ];
  const readmePath = path.join(deckOutDir, 'social-copy.md');
  fs.writeFileSync(readmePath, lines.join('\n'), 'utf8');
  return 'social-copy.md';
}

function ensureGithubRelease(repo, tag) {
  try {
    execFileSync('gh', ['release', 'view', tag, '--repo', repo], {
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
    });
    console.log(`[cards:render-png] GitHub Release "${tag}" exists on ${repo}.`);
  } catch {
    console.log(`[cards:render-png] Creating GitHub Release "${tag}" on ${repo}...`);
    execFileSync(
      'gh',
      [
        'release',
        'create',
        tag,
        '--repo',
        repo,
        '--title',
        'Alpha Radar 3:4 Visual Intelligence Card Decks',
        '--notes',
        'Automated high-resolution 3:4 PNG card decks (1800x2400 Retina) rendered via Ego Lite with verified social copy bundles and SHA256SUMS.txt.',
      ],
      { stdio: 'inherit' },
    );
  }
}

function runEgoBrowserAsync(scriptSource, timeoutMs = 180000) {
  return new Promise((resolve, reject) => {
    const child = spawn('ego-browser', ['nodejs'], {
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    let settled = false;

    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        child.kill('SIGTERM');
        reject(new Error(`ego-browser timed out after ${timeoutMs}ms`));
      }
    }, timeoutMs);

    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(new Error(`Failed to execute ego-browser: ${err.message}`));
      }
    });
    child.on('close', (code) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        resolve({ status: code, stdout, stderr });
      }
    });

    child.stdin.write(scriptSource);
    child.stdin.end();
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const decks = loadCuratedCardDecks(ROOT_DIR, args.slug);
  if (decks.length === 0) {
    throw new Error(
      args.slug
        ? `No curated card deck found for slug "${args.slug}" under data/curated/cards/.`
        : 'No curated card decks found under data/curated/cards/.',
    );
  }

  fs.mkdirSync(args.outDir, { recursive: true });

  let tempServer = null;
  let baseUrl = args.baseUrl;
  if (!baseUrl) {
    const started = await startStaticDistServer(path.join(ROOT_DIR, 'dist'), DEFAULT_BASE_PATH);
    tempServer = started.server;
    baseUrl = started.baseUrl;
    console.log(`[cards:render-png] Started temporary local static server at ${baseUrl}`);
  }

  try {
    const jobs = [];
    for (const deck of decks) {
      const deckDir = path.join(args.outDir, deck.slug);
      fs.mkdirSync(deckDir, { recursive: true });
      for (const slide of deck.slides) {
        const filename = `slide-${String(slide.slideNumber).padStart(2, '0')}.png`;
        jobs.push({
          slug: deck.slug,
          slideNumber: slide.slideNumber,
          filename,
          url: `${baseUrl}${DEFAULT_BASE_PATH}/cards/${deck.slug}/?capture=1&slide=${slide.slideNumber}`,
          outputPath: path.join(deckDir, filename),
        });
      }
    }

    console.log(
      `[cards:render-png] Rendering ${jobs.length} 3:4 card PNG(s) across ${decks.length} deck(s) via Ego Lite taskSpace("${TASK_SPACE_NAME}")...`,
    );

    const scriptSource = buildEgoRenderScript(jobs);
    const proc = await runEgoBrowserAsync(scriptSource, 180000);

    if (proc.status !== 0) {
      console.error(proc.stdout || '');
      console.error(proc.stderr || '');
      throw new Error(`ego-browser exited with code ${proc.status}`);
    }

    // Verify all PNG files exist and package per-deck ZIPs
    const deckRecords = [];
    const uploadFiles = [];

    for (const deck of decks) {
      const deckDir = path.join(args.outDir, deck.slug);
      const slideFiles = deck.slides.map((s) => `slide-${String(s.slideNumber).padStart(2, '0')}.png`);
      for (const sf of slideFiles) {
        const abs = path.join(deckDir, sf);
        if (!fs.existsSync(abs) || fs.statSync(abs).size < 1024) {
          throw new Error(`Rendered PNG missing or unexpectedly small: ${abs}`);
        }
      }

      const readmeName = writeDeckCopyReadme(deck, deckDir);
      const zipFilename = `${deck.slug}-cards.zip`;
      const zipPath = path.join(args.outDir, zipFilename);
      createZipArchive(deckDir, zipPath, [...slideFiles, readmeName]);

      const bytes = fs.statSync(zipPath).size;
      const sha256 = sha256File(zipPath);
      const downloadUrl = `https://github.com/${args.repo}/releases/download/${args.tag}/${zipFilename}`;

      deckRecords.push({
        slug: deck.slug,
        date: deck.date,
        title: deck.title,
        theme: deck.theme,
        slideCount: deck.slides.length,
        width: CARD_CSS_WIDTH * CARD_DPR,
        height: CARD_CSS_HEIGHT * CARD_DPR,
        zipFilename,
        downloadUrl,
        bytes,
        sha256,
      });
      uploadFiles.push(zipPath);

      console.log(
        `  - [deck] ${deck.slug}: ${slideFiles.length} PNGs -> ${zipFilename} (${bytes} B, sha256=${sha256.slice(0, 12)}...)`,
      );
    }

    // Generate SHA256SUMS.txt for the Release
    const sumsPath = path.join(args.outDir, 'SHA256SUMS.txt');
    const sumsContent = deckRecords.map((r) => `${r.sha256}  ${r.zipFilename}`).join('\n') + '\n';
    fs.writeFileSync(sumsPath, sumsContent, 'utf8');
    uploadFiles.push(sumsPath);

    if (args.uploadRelease) {
      ensureGithubRelease(args.repo, args.tag);
      console.log(
        `[cards:render-png] Uploading ${uploadFiles.length} asset(s) to ${args.repo} release "${args.tag}"...`,
      );
      execFileSync('gh', ['release', 'upload', args.tag, ...uploadFiles, '--repo', args.repo, '--clobber'], {
        stdio: 'inherit',
      });

      const snapshotPath = path.join(ROOT_DIR, 'data', 'snapshots', 'card-decks.json');
      const snapshot = {
        meta: {
          schemaVersion: '1.0',
          generatedAt: new Date().toISOString(),
          repo: args.repo,
          releaseTag: args.tag,
          releaseUrl: `https://github.com/${args.repo}/releases/tag/${args.tag}`,
          deckCount: deckRecords.length,
        },
        decks: deckRecords,
      };
      fs.mkdirSync(path.dirname(snapshotPath), { recursive: true });
      fs.writeFileSync(snapshotPath, JSON.stringify(snapshot, null, 2) + '\n', 'utf8');
      console.log(
        `[cards:render-png] Updated lightweight card-deck snapshot -> ${path.relative(ROOT_DIR, snapshotPath)}`,
      );
    } else {
      console.log(
        `[cards:render-png] Local PNG & ZIP export complete under ${path.relative(ROOT_DIR, args.outDir)}/. Pass --upload-release to publish to GitHub Release "${args.tag}".`,
      );
    }
  } finally {
    if (tempServer) {
      await new Promise((resolve) => tempServer.close(resolve));
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  main().catch((err) => {
    console.error(`[cards:render-png] Fatal error: ${err.message}`);
    process.exit(1);
  });
}
