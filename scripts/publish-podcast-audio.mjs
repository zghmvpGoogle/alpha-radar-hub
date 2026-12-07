#!/usr/bin/env node
/**
 * Local neural TTS synthesis + GitHub Releases free CDN publisher (`pnpm run podcast:publish-audio`).
 *
 * 1. Locates target podcast JSON file(s) under `data/curated/podcasts/`.
 * 2. Synthesizes dual-host MP3 in `os.tmpdir()` via `uv run --with edge-tts --with mutagen python3 scripts/synthesize_podcast.py` (ZERO ffmpeg dependency).
 * 3. Ensures public GitHub Release `podcast-audio` exists on `zghmvpGoogle/alpha-radar-hub`.
 * 4. Uploads `episode-YYYY-MM-DD.mp3` via `gh release upload --clobber`.
 * 5. Writes authoritative `audio: { url, bytes, durationSeconds, format: "audio/mpeg" }` back into the episode JSON.
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

export const DEFAULT_REPO = 'zghmvpGoogle/alpha-radar-hub';
export const DEFAULT_RELEASE_TAG = 'podcast-audio';
export const DEFAULT_RELEASE_TITLE = 'Alpha Radar Podcast Audio Assets';
export const DEFAULT_RELEASE_NOTES = 'Automated podcast MP3 assets';

export function buildReleaseAssetUrl(slug, repo = DEFAULT_REPO, tag = DEFAULT_RELEASE_TAG) {
  return `https://github.com/${repo}/releases/download/${tag}/${slug}.mp3`;
}

export function isEpisodeSynthesized(episode) {
  const audio = episode?.audio;
  if (!audio || typeof audio !== 'object') return false;
  return (
    typeof audio.url === 'string' &&
    audio.url.startsWith('https://') &&
    Number.isInteger(audio.bytes) &&
    audio.bytes > 0 &&
    Number.isInteger(audio.durationSeconds) &&
    audio.durationSeconds > 0 &&
    audio.format === 'audio/mpeg'
  );
}

export function listPodcastFiles(rootDir = ROOT_DIR) {
  const dir = path.join(rootDir, 'data', 'curated', 'podcasts');
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((f) => path.join(dir, f));
}

export function findUnsynthesizedPodcastFiles(rootDir = ROOT_DIR) {
  return listPodcastFiles(rootDir).filter((filePath) => {
    try {
      const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
      return !isEpisodeSynthesized(parsed);
    } catch {
      return false;
    }
  });
}

function parseArgs(argv) {
  const args = {
    file: null,
    date: null,
    allUnsynthesized: false,
    repo: DEFAULT_REPO,
    tag: DEFAULT_RELEASE_TAG,
    skipUpload: false,
    force: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--file' && argv[i + 1]) {
      args.file = argv[++i];
    } else if (token === '--date' && argv[i + 1]) {
      args.date = argv[++i];
    } else if (token === '--all-unsynthesized') {
      args.allUnsynthesized = true;
    } else if (token === '--repo' && argv[i + 1]) {
      args.repo = argv[++i];
    } else if (token === '--tag' && argv[i + 1]) {
      args.tag = argv[++i];
    } else if (token === '--skip-upload') {
      args.skipUpload = true;
    } else if (token === '--force') {
      args.force = true;
    }
  }
  return args;
}

function ensureGithubRelease(repo, tag) {
  try {
    execFileSync('gh', ['release', 'view', tag, '--repo', repo], {
      stdio: ['ignore', 'pipe', 'pipe'],
      encoding: 'utf8',
    });
    console.log(`[podcast:publish-audio] GitHub Release "${tag}" exists on ${repo}.`);
  } catch {
    console.log(`[podcast:publish-audio] Creating GitHub Release "${tag}" on ${repo}...`);
    execFileSync(
      'gh',
      [
        'release',
        'create',
        tag,
        '--repo',
        repo,
        '--title',
        DEFAULT_RELEASE_TITLE,
        '--notes',
        DEFAULT_RELEASE_NOTES,
      ],
      { stdio: 'inherit' },
    );
  }
}

export function publishPodcastEpisode(episodeFilePath, options = {}) {
  const repo = options.repo || DEFAULT_REPO;
  const tag = options.tag || DEFAULT_RELEASE_TAG;
  const skipUpload = Boolean(options.skipUpload);
  const rootDir = options.rootDir || ROOT_DIR;

  const absInput = path.resolve(rootDir, episodeFilePath);
  if (!fs.existsSync(absInput)) {
    throw new Error(`Podcast JSON file not found: ${absInput}`);
  }

  const episode = JSON.parse(fs.readFileSync(absInput, 'utf8'));
  const slug = episode.slug || `episode-${episode.date || path.basename(absInput, '.json')}`;
  const synthesizerScript = path.join(rootDir, 'scripts', 'synthesize_podcast.py');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'alpha-radar-podcast-publish-'));
  const mp3Path = path.join(tmpDir, `${slug}.mp3`);

  try {
    console.log(`[podcast:publish-audio] Synthesizing "${slug}" into temp file ${mp3Path}...`);
    const stdout = execFileSync(
      'uv',
      [
        'run',
        '--with',
        'edge-tts',
        '--with',
        'mutagen',
        'python3',
        synthesizerScript,
        '--input',
        absInput,
        '--output',
        mp3Path,
      ],
      {
        cwd: rootDir,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'inherit'],
      },
    );

    const lastLine = stdout
      .trim()
      .split(/\r?\n/)
      .filter((line) => line.trim().startsWith('{'))
      .pop();
    if (!lastLine) {
      throw new Error(`Unexpected synthesizer output (no JSON line found): ${stdout}`);
    }
    const meta = JSON.parse(lastLine);

    if (!fs.existsSync(mp3Path) || meta.bytes <= 0 || meta.durationSeconds <= 0) {
      throw new Error(`Synthesis produced invalid MP3 metadata: ${JSON.stringify(meta)}`);
    }

    if (!skipUpload) {
      ensureGithubRelease(repo, tag);
      console.log(`[podcast:publish-audio] Uploading ${path.basename(mp3Path)} (${meta.bytes} bytes) to release "${tag}"...`);
      execFileSync(
        'gh',
        ['release', 'upload', tag, mp3Path, '--repo', repo, '--clobber'],
        { stdio: 'inherit' },
      );
    } else {
      console.log(`[podcast:publish-audio] --skip-upload set; skipping GitHub Release upload.`);
    }

    const assetUrl = buildReleaseAssetUrl(slug, repo, tag);
    episode.audio = {
      url: assetUrl,
      bytes: meta.bytes,
      durationSeconds: meta.durationSeconds,
      format: 'audio/mpeg',
    };

    fs.writeFileSync(absInput, JSON.stringify(episode, null, 2) + '\n', 'utf8');
    console.log(
      `[podcast:publish-audio] Updated ${path.relative(rootDir, absInput)} -> ${assetUrl} (${meta.durationSeconds}s, ${meta.bytes} bytes)`,
    );

    return {
      file: absInput,
      slug,
      audio: episode.audio,
      sampleRate: meta.sampleRate,
      bitrate: meta.bitrate,
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function main() {
  const args = parseArgs(process.argv.slice(2));
  let targetFiles = [];

  if (args.file) {
    targetFiles = [path.resolve(ROOT_DIR, args.file)];
  } else if (args.date) {
    targetFiles = [path.join(ROOT_DIR, 'data', 'curated', 'podcasts', `${args.date}.json`)];
  } else if (args.allUnsynthesized) {
    targetFiles = findUnsynthesizedPodcastFiles(ROOT_DIR);
  } else {
    const unsynthesized = findUnsynthesizedPodcastFiles(ROOT_DIR);
    if (unsynthesized.length > 0) {
      targetFiles = unsynthesized;
    } else {
      const all = listPodcastFiles(ROOT_DIR);
      if (all.length > 0 && args.force) {
        targetFiles = [all[all.length - 1]];
      } else if (all.length > 0) {
        targetFiles = [all[all.length - 1]];
      }
    }
  }

  if (targetFiles.length === 0) {
    console.log('[podcast:publish-audio] No podcast episodes found to synthesize/publish.');
    return;
  }

  for (const file of targetFiles) {
    publishPodcastEpisode(file, {
      repo: args.repo,
      tag: args.tag,
      skipUpload: args.skipUpload,
      rootDir: ROOT_DIR,
    });
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  try {
    main();
  } catch (err) {
    console.error(`[podcast:publish-audio] Fatal error: ${err.message}`);
    process.exit(1);
  }
}
