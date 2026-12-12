// Stockfish worker lifecycle (blob URL, messaging)

import createDebug from '../lib/debug.js';
import { Emitter } from '../lib/emitter.js';
import {
  WORKER_FILE, STOCKFISH_JS_FILE, STOCKFISH_WASM_FILE,
  EVT_READY, EVT_EVAL, EVT_ERROR,
  MSG_SETUP, MSG_READY, MSG_EVAL, MSG_ERROR, MSG_POSITION, MSG_STOP, MSG_RECONFIGURE,
} from '../constants.js';

const log = createDebug('chee:engine');

// ─── State machine ───────────────────────────────────────────
const State = Object.freeze({
  IDLE: 'idle',
  INITIALIZING: 'initializing',
  READY: 'ready',
  ANALYZING: 'analyzing',
  ERROR: 'error',
});

// Stale eval guard: when a new position is requested, Stockfish restarts from
// depth 1. Any queued eval messages from the previous analysis have high depth.
// Reject eval with depth above this threshold until a low-depth eval confirms
// the fresh analysis has started.
const STALE_DEPTH_THRESHOLD = 2;
const MAX_RECOVER_ATTEMPTS = 2;

export class Engine extends Emitter {
  constructor() {
    super();
    this._worker = null;
    this._state = State.IDLE;
    this._currentFen = null;
    this._pendingFen = null;
    this._recoverTimer = null;
    this._depthGuard = false;
    this._recoverAttempts = 0;
    this._recoverFen = null;
    this._settings = null;
    this._destroyed = false;
  }

  get state() { return this._state; }
  get currentFen() { return this._currentFen; }

  async init(settings = {}) {
    if (this._state !== State.IDLE) return;
    this._settings = settings;
    this._state = State.INITIALIZING;
    log.info('fetching resources...');

    try {
      const [workerCode, sfCode, wasmBuf] = await Promise.all([
        fetch(chrome.runtime.getURL(WORKER_FILE)).then((r) => r.text()),
        fetch(chrome.runtime.getURL(STOCKFISH_JS_FILE)).then((r) => r.text()),
        fetch(chrome.runtime.getURL(STOCKFISH_WASM_FILE)).then((r) => r.arrayBuffer()),
      ]);
      if (this._destroyed) return;

      log(
        `resources fetched, worker=${workerCode.length}`,
        `sf=${sfCode.length} wasm=${wasmBuf.byteLength}`,
      );

      const bootstrap = [
        'self.addEventListener("message", function __h(e) {',
        `  if (e.data && e.data.type === "${MSG_SETUP}") {`,
        '    self.removeEventListener("message", __h);',
        '    self.__sfCode = e.data.sfCode;',
        '    self.__wasmBinary = e.data.wasmBinary;',
        '    self.__numLines = e.data.numLines;',
        '    self.__searchDepth = e.data.searchDepth;',
        '    try { (0, eval)(e.data.workerCode); }',
        `    catch(err) { self.postMessage({ type: "${MSG_ERROR}", message: "Worker eval failed: " + err.message }); }`,
        '  }',
        '});',
      ].join('\n');

      const blob = new Blob([bootstrap], { type: 'application/javascript' });
      const blobUrl = URL.createObjectURL(blob);

      this._worker = new Worker(blobUrl);
      URL.revokeObjectURL(blobUrl);
      log.info('blob worker created');

      this._worker.onmessage = (e) => this._handleMessage(e.data);

      this._worker.onerror = (err) => {
        log.error('worker onerror:', err.message, err);
        this._state = State.ERROR;
        this.emit(EVT_ERROR, 'Engine crashed — restarting...');
        this._autoRecover(settings);
      };

      this._worker.postMessage({
        type: MSG_SETUP,
        workerCode,
        sfCode,
        wasmBinary: wasmBuf,
        numLines: settings.numLines,
        searchDepth: settings.searchDepth,
      }, [wasmBuf]);

      log('setup message sent');
    } catch (err) {
      if (this._destroyed) return;
      log.error('init failed:', err);
      this._state = State.ERROR;
      this.emit(EVT_ERROR, `Init failed: ${err.message}`);
    }
  }

  analyze(fen, searchmoves) {
    if (this._state === State.INITIALIZING) {
      this._pendingFen = fen;
      return;
    }
    if (!this._worker) {
      // Recovery gave up on an earlier position: start a fresh worker for this one
      // instead of staying dead until the page is reloaded.
      if (this._state === State.IDLE && !this._recovering && !this._destroyed && this._settings) {
        this._pendingFen = fen;
        this.init(this._settings);
      }
      return;
    }
    if (fen === this._currentFen) return;

    log('analyzing:', fen);
    this._state = State.ANALYZING;
    this._currentFen = fen;
    this._depthGuard = true;
    const msg = { type: MSG_POSITION, fen };
    if (searchmoves) msg.searchmoves = searchmoves;
    this._worker.postMessage(msg);
  }

  forceAnalyze(fen, searchmoves) {
    this._currentFen = null;
    this.analyze(fen, searchmoves);
  }

  stop() {
    // A stopped search will never finish, so forget its position: analyzing the
    // same FEN again later must start a new search instead of being skipped.
    this._currentFen = null;
    if (this._worker) {
      this._worker.postMessage({ type: MSG_STOP });
      if (this._state === State.ANALYZING) {
        this._state = State.READY;
      }
    }
  }

  reconfigure(settings) {
    if (!this._worker || this._state === State.IDLE || this._state === State.INITIALIZING
      || this._state === State.ERROR) return;
    log.info(`reconfiguring engine: lines:${settings.numLines} depth:${settings.searchDepth}`);
    this._worker.postMessage({
      type: MSG_RECONFIGURE,
      numLines: settings.numLines,
      searchDepth: settings.searchDepth,
    });
    this._currentFen = null;
    this._depthGuard = true;
  }

  destroy() {
    this._destroyed = true;
    this._recovering = false;
    if (this._recoverTimer) { clearTimeout(this._recoverTimer); this._recoverTimer = null; }
    if (this._worker) {
      this._worker.terminate();
      this._worker = null;
    }
    this._state = State.IDLE;
    this._currentFen = null;
    this._pendingFen = null;
    this.removeAllListeners();
  }

  _autoRecover(settings) {
    if (this._recovering) return;
    this._recovering = true;
    const fen = this._currentFen;

    if (fen === this._recoverFen) {
      this._recoverAttempts += 1;
    } else {
      this._recoverFen = fen;
      this._recoverAttempts = 1;
    }

    if (this._recoverAttempts > MAX_RECOVER_ATTEMPTS) {
      log.error('giving up recovery after', MAX_RECOVER_ATTEMPTS, 'attempts for:', fen);
      // Drop the crashed worker so the next new position starts a fresh one
      if (this._worker) {
        this._worker.terminate();
        this._worker = null;
      }
      this._state = State.IDLE;
      this._currentFen = null;
      this._recovering = false;
      return;
    }

    log.warn('auto-recovering (attempt', this._recoverAttempts, 'of', MAX_RECOVER_ATTEMPTS, '), will re-analyze:', fen);
    if (this._worker) {
      this._worker.terminate();
      this._worker = null;
    }
    this._state = State.IDLE;
    this._currentFen = null;
    this._pendingFen = fen;
    this._recoverTimer = setTimeout(() => {
      this._recoverTimer = null;
      this._recovering = false;
      this.init(settings);
    }, 1000);
  }

  _handleMessage(msg) {
    if (msg.type === MSG_READY) {
      this._state = State.READY;
      log.info('Stockfish ready!');
      this.emit(EVT_READY);
      if (this._pendingFen) {
        const fen = this._pendingFen;
        this._pendingFen = null;
        this.analyze(fen);
      }
    } else if (msg.type === MSG_EVAL) {
      if (msg.fen && msg.fen !== this._currentFen) {
        log('dropping eval for wrong FEN');
        return;
      }
      if (this._depthGuard) {
        if (msg.depth > STALE_DEPTH_THRESHOLD) {
          log('dropping stale eval, depth:', msg.depth);
          return;
        }
        this._depthGuard = false;
      }
      if (msg.complete) {
        this._state = State.READY;
        this._recoverAttempts = 0;
        this._recoverFen = null;
      }
      this.emit(EVT_EVAL, msg);
    } else if (msg.type === MSG_ERROR) {
      log.error('worker error:', msg.message);
      this._state = State.ERROR;
      this.emit(EVT_ERROR, msg.message);
    }
  }
}
