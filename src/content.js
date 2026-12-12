// Chee - Chess Analysis Extension
// Entry point: bootstrap only — loads settings, creates modules, registers plugins.

import createDebug, { getLogBuffer } from './lib/debug.js';
import pollUntil from './lib/poll.js';
import { loadSettings } from './lib/settings.js';
import { createAdapter } from './adapters/factory.js';
import { Engine } from './core/engine.js';
import { Panel } from './core/panel.js';
import { ArrowOverlay } from './core/arrow.js';
import { BoardPreview } from './core/board-preview.js';
import { BoardState } from './core/board-state.js';
import { AnalysisCoordinator } from './core/coordinator.js';
import { ClassificationPlugin } from './core/plugins/classification-plugin.js';
import { HintPlugin } from './core/plugins/hint-plugin.js';
import { PgnPlugin } from './core/plugins/pgn-plugin.js';
import { GuardPlugin } from './core/plugins/guard-plugin.js';
import { TrapboyPlugin } from './core/plugins/trapboy-plugin.js';
import { BookPlugin } from './core/plugins/book-plugin.js';
import {
  POLL_INTERVAL_MS, BOARD_TIMEOUT_MS, SETTINGS_DEFAULTS, MSG_PAGE_CONTROLS,
} from './constants.js';

const log = createDebug('chee:content');

function main(runAnalysis) {
  log.info('Content script loaded on', window.location.href);

  const { href } = window.location;

  // Hint pages: each entry defines a URL pattern, settings key, and label.
  // To add a new hint page, just add an entry here + a toggle in popup.html + default in constants.js.
  const HINT_PAGES = [
    { pattern: /chess\.com\/puzzles\/rush/, key: 'enablePuzzleRush', label: 'Puzzle Rush' },
    { pattern: /chess\.com\/puzzles\/battle/, key: 'enablePuzzleBattle', label: 'Puzzle Battle' },
    { pattern: /chess\.com\/puzzles\/learning/, key: 'enablePuzzleLearning', label: 'Puzzle Learning' },
    { pattern: /chess\.com\/puzzles/, key: 'enablePuzzles', label: 'Puzzle page' },
    {
      pattern: /chess\.com\/daily/, key: 'enableDaily', label: 'Daily page', daily: true,
    },
    { pattern: /lichess\.org\/training/, key: 'enableLichessTraining', label: 'Lichess Training' },
    { pattern: /lichess\.org\/storm/, key: 'enableLichessStorm', label: 'Lichess Storm' },
    { pattern: /lichess\.org\/racer/, key: 'enableLichessRacer', label: 'Lichess Racer' },
    { pattern: /lichess\.org\/streak/, key: 'enableLichessStreak', label: 'Lichess Streak' },
  ];

  // First match wins (specific patterns before general ones)
  const hintMatch = HINT_PAGES.find((p) => p.pattern.test(href));
  let enabled = true;
  let controller;
  let panel;
  const start = () => {
    controller = new AbortController();
    return runAnalysis(hintMatch, controller.signal, (mountedPanel) => { panel = mountedPanel; });
  };
  const pageState = () => ({ enabled, panelHidden: panel?.hidden ?? null });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg.type !== MSG_PAGE_CONTROLS) return false;
    if (typeof msg.enabled === 'boolean' && msg.enabled !== enabled) {
      enabled = msg.enabled;
      if (enabled) {
        start().then(() => sendResponse(pageState()), (err) => {
          log.error('Could not start analysis:', err);
          sendResponse(pageState());
        });
        return true;
      }
      controller.abort();
      panel = null;
    }
    if (msg.togglePanel) panel?.toggleHidden();
    sendResponse(pageState());
    return false;
  });
  window.addEventListener('unload', () => controller.abort());
  start().catch((err) => log.error('Could not start analysis:', err));
}

async function startAnalysis(hintMatch, signal, onPanelMounted) {
  const settings = await loadSettings();
  if (signal.aborted) return;
  if (settings.debugMode) { localStorage.debug = 'chee:*'; } // eslint-disable-line no-restricted-globals
  log.info('settings:', JSON.stringify(settings));

  const isHintPage = !!hintMatch;
  const isDailyPage = !!hintMatch?.daily;

  if (hintMatch && !settings[hintMatch.key]) {
    log.info(`${hintMatch.label} detected but ${hintMatch.key} is off, exiting`);
    return;
  }
  if (isHintPage) {
    settings.numLines = 1;
    settings.searchDepth = 15;
    settings.showBestMove = true;
    settings.showClassifications = false;
    settings.showChart = false;
    settings.showGuard = false;
    settings.showCrazy = false;
    settings.puzzleMode = true;
  }

  const adapter = createAdapter();
  const engine = new Engine();
  const panel = new Panel(settings.numLines);
  const arrow = new ArrowOverlay();
  const boardPreview = new BoardPreview();
  const boardState = new BoardState();

  const coordinator = new AnalysisCoordinator({
    engine, panel, arrow, adapter, settings, boardState, boardPreview,
  });

  if (!isHintPage) {
    coordinator.registerPlugin(new ClassificationPlugin({ adapter, settings }));
    coordinator.registerPlugin(new BookPlugin({ settings }));
    coordinator.registerPlugin(new PgnPlugin());
    coordinator.registerPlugin(new GuardPlugin({ settings }));
    coordinator.registerPlugin(new TrapboyPlugin({ settings }));
  }
  coordinator.registerPlugin(new HintPlugin({ settings }));

  const PUZZLE_FORCED_KEYS = [
    'numLines', 'searchDepth', 'showBestMove', 'showClassifications', 'showChart', 'showGuard', 'showCrazy',
    'bestMoveSide', 'waitForComplete',
  ];
  const onSettingsChanged = (changes, area) => {
    if (area !== 'sync') return;
    const update = {};
    for (const key of Object.keys(changes)) {
      if (key in SETTINGS_DEFAULTS) update[key] = changes[key].newValue;
    }
    if (isDailyPage && changes.enableDaily) {
      settings.showBestMove = changes.enableDaily.newValue;
      if (changes.enableDaily.newValue) {
        coordinator.replayEval();
      } else {
        arrow.clearHint();
      }
    }
    if (isHintPage) {
      PUZZLE_FORCED_KEYS.forEach((k) => { delete update[k]; });
    }
    if (Object.keys(update).length) coordinator.applySettings(update);
  };
  chrome.storage.onChanged.addListener(onSettingsChanged);
  signal.addEventListener('abort', () => chrome.storage.onChanged.removeListener(onSettingsChanged), { once: true });

  log.info('init() called, searching for board...');
  let boardEl;
  try {
    boardEl = await pollUntil(() => adapter.findBoard(), POLL_INTERVAL_MS, BOARD_TIMEOUT_MS, signal);
  } catch (err) {
    chrome.storage.onChanged.removeListener(onSettingsChanged);
    if (!signal.aborted) log.error(err.message);
    return;
  }

  if (signal.aborted) return;
  coordinator.start(boardEl);
  signal.addEventListener('abort', () => coordinator.destroy(), { once: true });
  if (isHintPage && panel.el) {
    panel.el.style.display = 'none';
  }

  // Alt+C toggles panel visibility
  if (!isHintPage) {
    onPanelMounted(panel);
    document.addEventListener('keydown', (e) => {
      if (e.altKey && e.code === 'KeyC' && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        e.preventDefault();
        panel.toggleHidden();
      }
    }, { signal });
  }

  // Debug info message handler — responds to popup's diagnostic request
  const onDebugMessage = (msg, _sender, sendResponse) => {
    if (msg.type !== 'chee:debug-info') return false;
    sendResponse({
      url: window.location.href,
      adapter: adapter.constructor.name,
      engineState: engine.state,
      engineFen: engine.currentFen,
      boardFound: !!boardEl,
      isHintPage,
      isDailyPage,
      hintMatch: hintMatch?.label || null,
      plugins: coordinator._plugins.map((p) => p.name),
      ply: boardState.ply,
      turn: boardState.turn,
      logs: getLogBuffer(),
    });
    return false;
  };
  chrome.runtime.onMessage.addListener(onDebugMessage);
  signal.addEventListener('abort', () => chrome.runtime.onMessage.removeListener(onDebugMessage), { once: true });
}

main(startAnalysis);
