#!/usr/bin/env node
// Chrome Web Store promo tiles: small 440x280 and marquee 1400x560, rendered from HTML with the
// extension icon and a crop (board + panel) of store-assets/1-analysis.png. Run shoot.mjs first.

import { chromium } from 'playwright';
import path from 'node:path';
import fs from 'node:fs';

const here = path.dirname(new URL(import.meta.url).pathname);
const root = path.resolve(here, '..', '..');
const outDir = path.join(root, 'store-assets');
const shotFile = path.join(outDir, '1-analysis.png');
const iconFile = path.join(root, 'static', 'icons', 'icon128.png');

if (!fs.existsSync(shotFile)) {
  console.error('store-assets/1-analysis.png not found: run shoot.mjs first');
  process.exit(1);
}
const dataUri = (file) => `data:image/png;base64,${fs.readFileSync(file).toString('base64')}`;
const icon = dataUri(iconFile);
const shot = dataUri(shotFile);

// Area of 1-analysis.png that holds the board and the panel (see board-page.html layout)
const CROP = {
  x: 40, y: 150, w: 882, h: 560,
};

function crop(height) {
  const scale = height / CROP.h;
  const px = (n) => Math.round(n * scale);
  return `<div class="crop" style="width:${px(CROP.w)}px;height:${height}px">`
    + `<img src="${shot}" style="width:${px(1280)}px;left:${-px(CROP.x)}px;top:${-px(CROP.y)}px"></div>`;
}

const base = `
  * { box-sizing: border-box; }
  html, body { margin: 0; background: #161512; color: #f0f0f0; overflow: hidden;
    font-family: -apple-system, 'Segoe UI', 'Noto Sans', sans-serif; }
  .crop { position: relative; overflow: hidden; border-radius: 6px; box-shadow: 0 8px 30px rgba(0,0,0,.5); }
  .crop img { position: absolute; }
  .brand { display: flex; align-items: center; }
  .name { font-weight: 800; letter-spacing: -0.5px; }
  .tag { color: #a8a8a8; }
`;

const small = `<!DOCTYPE html><html><head><style>${base}
  body { width: 440px; height: 280px; padding: 22px 22px 0; }
  .brand img { width: 44px; height: 44px; margin-right: 12px; }
  .name { font-size: 30px; }
  .tag { font-size: 14px; margin: 8px 0 16px; }
  .crop { margin: 0 auto; }
</style></head><body>
  <div class="brand"><img src="${icon}"><div class="name">Chee</div></div>
  <div class="tag">Stockfish analysis, private and in your browser</div>
  ${crop(150)}
</body></html>`;

const marquee = `<!DOCTYPE html><html><head><style>${base}
  body { width: 1400px; height: 560px; display: flex; align-items: center; padding: 0 56px; gap: 56px; }
  .text { flex: 1; }
  .brand img { width: 88px; height: 88px; margin-right: 20px; }
  .name { font-size: 64px; }
  .tag { font-size: 24px; line-height: 1.45; margin-top: 22px; }
  ul { margin: 26px 0 0; padding: 0; list-style: none; color: #d0d0d0; font-size: 19px; line-height: 1.9; }
  li::before { content: '•'; color: #8bc34a; margin-right: 10px; }
</style></head><body>
  <div class="text">
    <div class="brand"><img src="${icon}"><div class="name">Chee</div></div>
    <div class="tag">Free Stockfish analysis panel.<br>Runs entirely in your browser.</div>
    <ul><li>Engine lines, eval bar, accuracy</li><li>Move classifications</li><li>Openings and PGN export</li></ul>
  </div>
  ${crop(480)}
</body></html>`;

const TILES = [
  {
    name: 'promo-small-440x280', html: small, width: 440, height: 280,
  },
  {
    name: 'promo-marquee-1400x560', html: marquee, width: 1400, height: 560,
  },
];

const browser = await chromium.launch();
try {
  for (const tile of TILES) {
    const page = await browser.newPage({ viewport: { width: tile.width, height: tile.height }, deviceScaleFactor: 1 });
    await page.setContent(tile.html, { waitUntil: 'load' });
    const file = path.join(outDir, `${tile.name}.png`);
    await page.screenshot({ path: file });
    console.log('saved', path.relative(root, file));
    await page.close();
  }
} finally {
  await browser.close();
}
