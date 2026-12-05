#!/usr/bin/env node
// Chrome Web Store screenshots (1280x800). A local chessground board is served at a lichess.org URL
// so the content script runs, but every request is fulfilled locally: nothing reaches a chess site,
// and no site's branding appears. The panel is the real built extension running Stockfish.
//
// Usage: node scripts/store-images/shoot.mjs [--only 1-analysis,3-preview]
// Needs: npm run build (dist/), npx playwright install chromium

import { chromium } from 'playwright';
import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';
import { SCENES } from './scenes.mjs';

const here = path.dirname(new URL(import.meta.url).pathname);
const root = path.resolve(here, '..', '..');
const extDir = path.join(root, 'dist');
const outDir = path.join(root, 'store-assets');
const cgRoot = path.join(root, 'node_modules', 'chessground');
const MIME = { '.css': 'text/css', '.js': 'text/javascript', '.map': 'application/json' };
const STEP_MS = 3500; // per move, so each position is analysed before the next one
const SETTLE_MS = 15000; // after the last move, let Stockfish reach full depth

const onlyIdx = process.argv.indexOf('--only');
const only = onlyIdx > 0 ? process.argv[onlyIdx + 1].split(',') : null;

if (!fs.existsSync(path.join(extDir, 'manifest.json'))) {
  console.error('dist/ not found: run npm run build first');
  process.exit(1);
}
fs.mkdirSync(outDir, { recursive: true });

// Unpacked extension id: sha256 of the absolute path, first 32 hex digits mapped 0-f to a-p
const extId = crypto.createHash('sha256').update(fs.realpathSync(extDir)).digest('hex').slice(0, 32)
  .replace(/./g, (c) => String.fromCharCode(97 + parseInt(c, 16)));

function serveLocal(route) {
  const url = new URL(route.request().url());
  if (!url.protocol.startsWith('http')) return route.continue(); // chrome-extension:// and blob:
  if (url.hostname !== 'lichess.org') return route.abort();
  if (url.pathname.startsWith('/__cg/')) {
    const file = path.join(cgRoot, url.pathname.slice('/__cg/'.length));
    if (!file.startsWith(cgRoot) || !fs.existsSync(file)) return route.fulfill({ status: 404 });
    return route.fulfill({ body: fs.readFileSync(file), contentType: MIME[path.extname(file)] || 'text/plain' });
  }
  return route.fulfill({ body: fs.readFileSync(path.join(here, 'board-page.html')), contentType: 'text/html' });
}

async function shoot(scene) {
  const profile = fs.mkdtempSync(path.join(outDir, '.profile-'));
  const ctx = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
    args: [`--disable-extensions-except=${extDir}`, `--load-extension=${extDir}`],
  });
  await ctx.route('**/*', serveLocal);
  try {
    const page = ctx.pages()[0] || await ctx.newPage();
    // Seed the extension's settings through its own popup page
    await page.goto(`chrome-extension://${extId}/popup.html`);
    await page.evaluate(
      (s) => new Promise((resolve) => { chrome.storage.sync.set(s, resolve); }),
      { panelWidth: 300, ...scene.settings },
    );

    const query = new URLSearchParams({ title: scene.title, sub: scene.sub });
    await page.goto(`https://lichess.org/analysis?${query}`, { waitUntil: 'load' });
    await page.waitForSelector('#chee-analysis-panel', { timeout: 30000 });
    await page.waitForTimeout(3000);
    for (const move of scene.moves) {
      await page.evaluate(([o, d, s]) => window.playMove(o, d, s), move);
      await page.waitForTimeout(STEP_MS);
    }
    await page.waitForTimeout(SETTLE_MS);
    if (scene.hoverMove != null) {
      await page.locator('#chee-analysis-panel .chee-move').nth(scene.hoverMove).hover();
      await page.waitForTimeout(1500);
    } else {
      await page.mouse.move(1270, 790);
    }
    const file = path.join(outDir, `${scene.name}.png`);
    await page.screenshot({ path: file });
    console.log('saved', path.relative(root, file));
  } finally {
    await ctx.close();
    fs.rmSync(profile, { recursive: true, force: true });
  }
}

for (const scene of SCENES) {
  if (!only || only.includes(scene.name)) await shoot(scene);
}
