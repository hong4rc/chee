---
name: store-images
description: Generate Chrome Web Store images for Chee — five 1280x800 screenshots with captions and the 440x280 / 1400x560 promo tiles — from the real built extension on a local chessground board. Triggers on: store screenshots, Chrome Web Store images, promo tile, marquee image, listing images, screenshot required, update store images. NOT for: publishing or releasing (use release), README images, or screenshots of chess.com / lichess pages.
argument-hint: "[scene-names, comma separated]"
---

Make the Chrome Web Store listing images. `$ARGUMENTS` may name scenes to redo (for example `1-analysis,4-openings`); otherwise make all of them.

## How it works

- `scripts/store-images/shoot.mjs` opens Playwright's Chromium with `dist/` loaded as an unpacked extension and serves `board-page.html` (a chessground board, cburnett pieces) **at `https://lichess.org/analysis`** so the content script runs. Every request is fulfilled locally or aborted: nothing reaches a chess site, and no site logo or UI appears. The panel is the real extension running Stockfish.
- Settings are seeded through the extension's own popup page (`chrome.storage.sync`), extension id computed from the `dist/` path.
- Each scene in `scripts/store-images/scenes.mjs` plays its moves (3.5 s each), waits 15 s for full depth, optionally hovers a line move, and saves `store-assets/<name>.png`.
- `scripts/store-images/tiles.mjs` renders the promo tiles from HTML with `static/icons/icon128.png` and a crop of `1-analysis.png`.
- `store-assets/` is gitignored.

Do not point it at the real chess.com or lichess pages: their screenshots carry the sites' copyrighted UI (chess.com's legal notice cited exactly that), and lichess blocks automated browsers with a Cloudflare check. Never try to get past that check.

## Step 1: Setup (once per machine)

```bash
npm ci
npx playwright install chromium
```

## Step 2: Generate

All images:
```bash
npm run store-images
```

Only some scenes, then the tiles (tiles need `1-analysis.png`):
```bash
npm run build
node scripts/store-images/shoot.mjs --only $ARGUMENTS
node scripts/store-images/tiles.mjs
```

A full run takes about 5 minutes.

## Step 3: Inspect every image

Read each PNG and check:
- the panel shows depth near 22 and lines (no "…" placeholder): if not, raise `SETTLE_MS` in `shoot.mjs`;
- `4-openings` shows an opening name: its last position must exist in `src/core/openings.js`;
- `2-classification` shows the Blunder badge and the dashed insight arrow;
- nothing overlaps the caption; arrows are readable.

Check size and alpha (the store wants 24-bit PNG or JPEG without alpha):
```bash
for f in store-assets/*.png; do echo "$f"; sips -g pixelWidth -g pixelHeight -g hasAlpha "$f"; done
```

## Editing scenes

In `scenes.mjs` each move is `from:to:SAN`. Avoid castling (the local board moves only the king). `settings` takes any key from `SETTINGS_DEFAULTS` in `src/constants.js` (`theme`: `site`, `latte`, `frappe`, `macchiato`, `mocha`). Keep at most 5 scenes: the store limit.

## Step 4: Hand over

Give the full paths. The user uploads them on the dashboard **Store listing** page (screenshots in order 1–5, small promo tile, marquee), presses **Save draft**, then **Submit for review** in the Chrome Web Store Developer Dashboard (https://chrome.google.com/webstore/devconsole).
