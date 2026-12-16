// AnalysisCoordinator: mediates between engine, panel, arrow, adapter, and plugins.
// Owns all orchestration state. Plugins receive lifecycle hooks for extensibility.

import {
  times, constant, forEach,
} from 'lodash-es';
import createDebug, { refreshDebugFlag } from '../lib/debug.js';
import { LruCache } from '../lib/lru.js';
import { applyTheme } from '../lib/themes.js';
import { eventToSquare } from '../lib/dom.js';
import { boardToFen } from './fen.js';
import {
  BOARD_SIZE, LAST_RANK,
  DEBOUNCE_MS, POLL_INTERVAL_MS, BOARD_WATCH_MS,
  MAX_PIECE_ATTEMPTS,
  TURN_WHITE, TURN_BLACK,
  EVT_READY, EVT_EVAL, EVT_ERROR, EVT_LINE_HOVER, EVT_LINE_LEAVE, EVT_PGN_COPY,
} from '../constants.js';

const log = createDebug('chee:coordinator');

export class AnalysisCoordinator {
  constructor({
    engine, panel, arrow, adapter, settings, boardState, boardPreview,
  }) {
    this._engine = engine;
    this._panel = panel;
    this._arrow = arrow;
    this._adapter = adapter;
    this._settings = settings;
    this._boardState = boardState;
    this._boardPreview = boardPreview;

    this._evalCache = new LruCache(1024);
    this._debounceTimer = null;
    this._activeFen = null;
    this._plugins = [];
    this._persistentLayers = [];
    this._secondaryAnalysis = null;
    this._lastEvalData = null;
    this._dropUntilNewAnalysis = false;
    this._boardWatchTimer = null;
  }

  _cacheKey(fen, depth) {
    return `${fen}|${depth}`;
  }

  _cacheLookup(fen) {
    const cached = this._evalCache.get(this._cacheKey(fen, this._settings.searchDepth));
    if (cached && cached.lines && cached.lines.length >= this._settings.numLines) return cached;
    return null;
  }

  registerPlugin(plugin) {
    this._plugins.push(plugin);
  }

  broadcastToPlugins(eventName, data) {
    forEach(this._plugins, (p) => p.onPluginEvent(eventName, data));
  }

  start(boardEl) {
    this._boardState.setBoardEl(boardEl);
    log.info('Board found:', boardEl.tagName, boardEl.id, boardEl.className);

    this._panel.mount(this._adapter.getPanelAnchor(boardEl));
    applyTheme(this._panel.el, this._settings.theme);
    this._panel.setShowChart(this._settings.showChart);
    this._panel.restoreState(
      this._settings.panelMinimized,
      this._settings.panelHidden,
      this._settings.panelLeft,
      this._settings.panelTop,
      this._settings.panelWidth,
    );
    this._arrow.mount(boardEl);
    this._boardPreview.mount(boardEl);

    // Give plugins access to shared context before any lifecycle hooks fire
    const setupCtx = {
      getRenderCtx: () => this._createRenderCtx(),
      panel: this._panel,
      adapter: this._adapter,
      boardState: this._boardState,
      requestSecondaryAnalysis: (...args) => this.requestSecondaryAnalysis(...args),
      cancelSecondaryAnalysis: () => this.cancelSecondaryAnalysis(),
      broadcastToPlugins: (name, data) => this.broadcastToPlugins(name, data),
    };
    forEach(this._plugins, (p) => p.setup(setupCtx));

    this._setupListeners(boardEl);

    forEach(this._plugins, (p) => {
      const layer = p.getPersistentLayer(() => this._createRenderCtx());
      if (layer) this._persistentLayers.push(layer);
    });

    this._panel.setLoading(true);
    this._panel.setMaxDepth(this._settings.searchDepth);
    this._engine.init(this._settings);
    this._adapter.observe(boardEl, () => this._onBoardChange());
    this._startBoardWatch();

    const fen = this._readFen();
    log.info('Initial FEN:', fen);
    if (fen) {
      this._notifyPlugins('onBoardChange', this._boardState, this._createRenderCtx());
      this._activeFen = fen;
      this._engine.analyze(fen);
    } else {
      log.warn('No pieces yet, polling...');
      this._adapter.exploreBoardArea();
      this._waitForPieces();
    }
  }

  destroy() {
    clearTimeout(this._debounceTimer);
    clearInterval(this._boardWatchTimer);
    clearInterval(this._pieceInterval);
    this._adapter.disconnect();
    this._engine.destroy();
    forEach(this._plugins, (p) => p.destroy());
    this._arrow.destroy();
    this._boardPreview.destroy();
    this._panel.destroy();
    if (this._boardState.boardEl && this._onMouseDown) {
      this._boardState.boardEl.removeEventListener('mousedown', this._onMouseDown);
    }
    if (this._onMouseUp) {
      document.removeEventListener('mouseup', this._onMouseUp);
    }
  }

  applySettings(newSettings) {
    const prevNumLines = this._settings.numLines;
    const prevSearchDepth = this._settings.searchDepth;
    Object.assign(this._settings, newSettings);
    log.info('settings changed:', JSON.stringify(newSettings));

    if ('debugMode' in newSettings) { // eslint-disable-line no-restricted-globals
      if (newSettings.debugMode) localStorage.debug = 'chee:*';
      else localStorage.removeItem('debug');
      refreshDebugFlag();
    }

    if (newSettings.theme && this._panel.el) applyTheme(this._panel.el, this._settings.theme);
    if ('panelHidden' in newSettings) this._panel.setHidden(newSettings.panelHidden);
    if ('showChart' in newSettings) this._panel.setShowChart(newSettings.showChart);

    this._notifyPlugins('onSettingsChange', newSettings, this._createRenderCtx());

    const engineChanged = ('numLines' in newSettings && newSettings.numLines !== prevNumLines)
      || ('searchDepth' in newSettings && newSettings.searchDepth !== prevSearchDepth);
    if (!engineChanged) return;

    if ('numLines' in newSettings) this._panel.reconfigure(this._settings.numLines);
    if ('searchDepth' in newSettings) this._panel.setMaxDepth(this._settings.searchDepth);

    if (this._activeFen) {
      const cached = this._cacheLookup(this._activeFen);
      if (cached) {
        this._applyEval(cached);
        return;
      }
    }

    // Cache miss — need engine work (more lines or different depth)
    this._notifyPlugins('onEngineReset');
    this._engine.reconfigure(this._settings);
    if (this._activeFen) this._engine.analyze(this._activeFen);
  }

  replayEval() {
    if (!this._activeFen) return;
    const cached = this._cacheLookup(this._activeFen);
    if (cached) this._notifyPlugins('onEval', cached, this._boardState, this._createRenderCtx());
  }

  cancelSecondaryAnalysis() {
    if (!this._secondaryAnalysis) return;
    const { savedEval } = this._secondaryAnalysis;
    this._secondaryAnalysis = null;
    this._dropUntilNewAnalysis = true;
    this._engine.stop();
    if (savedEval) {
      this._applyEval(savedEval);
    }
    // Resume main analysis if it wasn't complete
    if (!savedEval?.complete && this._activeFen) {
      this._dropUntilNewAnalysis = false;
      this._engine.forceAnalyze(this._activeFen);
    }
  }

  requestSecondaryAnalysis(fen, targetDepth, callback, searchmoves) {
    if (this._secondaryAnalysis) return;
    this._secondaryAnalysis = {
      fen,
      targetDepth,
      callback,
      originalFen: this._activeFen,
      savedEval: this._lastEvalData,
    };
    this._engine.forceAnalyze(fen, searchmoves);
  }

  _createRenderCtx() {
    return {
      panel: this._panel,
      arrow: this._arrow,
      boardPreview: this._boardPreview,
      isFlipped: () => this._adapter.isFlipped(this._boardState.boardEl),
    };
  }

  _notifyPlugins(hook, ...args) {
    forEach(this._plugins, (p) => {
      if (typeof p[hook] === 'function') p[hook](...args);
    });
  }

  _detectTurnFromHighlights(board) {
    const lastMove = this._adapter.detectLastMove(this._boardState.boardEl);
    if (!lastMove) return null;
    const piece = board[LAST_RANK - lastMove.to.rank][lastMove.to.file];
    if (!piece) return null;
    // Uppercase = white piece moved last → black's turn
    return piece === piece.toUpperCase() ? TURN_BLACK : TURN_WHITE;
  }

  // Puzzle pages have no clock or move list, so the adapter's fallback always says white.
  // The solver's side is at the bottom of the board, and the puzzle waits for the solver.
  _detectTurnFromOrientation() {
    if (!this._settings.puzzleMode) return null;
    return this._adapter.isFlipped(this._boardState.boardEl) ? TURN_BLACK : TURN_WHITE;
  }

  // Sites re-render the board (new game, next puzzle, layout change). The old element is
  // then detached and its observer never fires again, so analysis froze until a reload.
  _startBoardWatch() {
    clearInterval(this._boardWatchTimer);
    this._boardWatchTimer = setInterval(() => {
      const current = this._boardState.boardEl;
      if (current && current.isConnected) return;
      const boardEl = this._adapter.findBoard();
      if (!boardEl || boardEl === current) return;
      log.info('Board element replaced, re-attaching');
      this._rebindBoard(current, boardEl);
    }, BOARD_WATCH_MS);
  }

  _rebindBoard(oldEl, boardEl) {
    if (oldEl && this._onMouseDown) oldEl.removeEventListener('mousedown', this._onMouseDown);
    this._boardState.setBoardEl(boardEl);
    // Forget the old board so the next read is treated as a fresh position
    this._boardState.update(null, this._boardState.ply, null, null);
    this._panel.setAnchor(this._adapter.getPanelAnchor(boardEl));
    this._arrow.mount(boardEl);
    this._boardPreview.mount(boardEl);
    this._adapter.observe(boardEl, () => this._onBoardChange());
    boardEl.addEventListener('mousedown', this._onMouseDown);
    this._onBoardChange();
  }

  _readFen() {
    if (!this._boardState.boardEl) return null;

    const pieces = this._adapter.readPieces(this._boardState.boardEl);
    if (pieces.length === 0) return null;

    const board = times(BOARD_SIZE, () => times(BOARD_SIZE, constant(null)));
    forEach(pieces, (p) => {
      board[LAST_RANK - p.rank][p.file] = p.piece;
    });

    if (this._boardState.boardEquals(board)) return null;

    const diffTurn = this._boardState.detectTurnFromDiff(board);
    const turn = diffTurn
      || this._detectTurnFromHighlights(board)
      || this._detectTurnFromOrientation()
      || this._adapter.detectTurn();
    const castling = this._adapter.detectCastling(board);
    const enPassant = this._adapter.detectEnPassant(board);
    const moveCount = this._adapter.detectMoveCount();

    const fen = boardToFen(board, turn, castling, enPassant, moveCount);
    this._panel.setBoard(board, turn, fen);
    const ply = this._adapter.detectPly();
    this._boardState.update(board, ply, fen, turn);
    return fen;
  }

  _applyEval(data) {
    this._lastEvalData = data;
    if (data.complete) {
      const top = data.lines?.[0];
      const score = top?.mate !== null ? `M${top.mate}` : top?.score;
      log.info('eval complete — depth:', data.depth, `score: ${score} pv: ${top?.pv?.[0]}`);
    }
    this._panel.updateEval(data);
    this._notifyPlugins('onEval', data, this._boardState, this._createRenderCtx());
    this._panel.recordScore(this._boardState.ply, data);
  }

  _onEvalData(data) {
    if (this._secondaryAnalysis) {
      const sa = this._secondaryAnalysis;
      if (this._engine.currentFen === sa.fen) {
        // Clear before callback so the callback can chain another request
        const done = data.complete || data.depth >= sa.targetDepth;
        if (done) this._secondaryAnalysis = null;
        sa.callback(data);
        // Stop leftover searchmoves analysis and restore previous eval
        if (done && !this._secondaryAnalysis) {
          this._dropUntilNewAnalysis = true;
          this._engine.stop();
          if (sa.savedEval) {
            this._applyEval(sa.savedEval);
            // If main analysis wasn't complete, resume it
            if (!sa.savedEval.complete && this._activeFen) {
              this._dropUntilNewAnalysis = false;
              this._engine.forceAnalyze(this._activeFen);
            }
          } else if (this._activeFen) {
            this._dropUntilNewAnalysis = false;
            this._engine.forceAnalyze(this._activeFen);
          }
        }
        return;
      }
      // Board changed during secondary — abort silently
      this._secondaryAnalysis = null;
    }

    if (this._engine.currentFen !== this._activeFen) return;
    // Drop all evals from a stopped searchmoves analysis until board changes
    if (this._dropUntilNewAnalysis) return;
    this._applyEval(data);
    this._evalCache.set(this._cacheKey(this._activeFen, data.depth), data);
  }

  _onBoardChange() {
    clearTimeout(this._debounceTimer);
    this._debounceTimer = setTimeout(() => {
      this._boardPreview.clear();
      this._boardPreview.invalidate();
      const fen = this._readFen();
      if (!fen) return;
      log.info('board change — ply:', this._boardState.ply, 'turn:', this._boardState.turn, 'fen:', fen);
      this._secondaryAnalysis = null;
      this._dropUntilNewAnalysis = false;
      this._notifyPlugins('onBoardChange', this._boardState, this._createRenderCtx());
      this._activeFen = fen;

      const cached = this._cacheLookup(fen);
      if (cached) {
        this._engine.stop();
        this._applyEval(cached);
      } else {
        this._engine.analyze(fen);
      }
    }, DEBOUNCE_MS);
  }

  _bindEngineListeners() {
    this._engine.on(EVT_READY, () => {
      log.info('Engine ready');
      this._panel.setLoading(false);
      // After crash recovery, ensure we're analyzing the current position
      if (this._activeFen && this._engine.currentFen !== this._activeFen) {
        this._engine.analyze(this._activeFen);
      }
    });
    this._engine.on(EVT_EVAL, (data) => this._onEvalData(data));
    this._engine.on(EVT_ERROR, (msg) => { log.error('Engine error:', msg); });
  }

  _setupListeners(boardEl) {
    this._panel.on(EVT_LINE_HOVER, (moves, turn) => {
      forEach(this._persistentLayers, (l) => l.clear());
      const isFlipped = this._adapter.isFlipped(this._boardState.boardEl);
      this._arrow.draw(moves, turn, isFlipped);
      if (this._boardState.board && moves.length > 0) {
        const previewMoves = this._settings.previewLastMove ? moves : moves.slice(0, -1);
        if (previewMoves.length > 0) {
          this._boardPreview.show(
            this._boardState.board,
            previewMoves,
            isFlipped,
            this._adapter,
          );
        } else {
          this._boardPreview.clear();
        }
      }
    });
    this._panel.on(EVT_LINE_LEAVE, () => {
      this._arrow.clear();
      this._boardPreview.clear();
      forEach(this._persistentLayers, (l) => l.restore());
    });
    this._panel.on(EVT_PGN_COPY, () => {
      const renderCtx = this._createRenderCtx();
      forEach(this._plugins, (p) => p.onPanelEvent(EVT_PGN_COPY, renderCtx));
    });
    this._bindEngineListeners();

    this._onMouseDown = (e) => {
      const currentBoard = this._boardState.boardEl;
      const isFlipped = this._adapter.isFlipped(currentBoard);
      const sq = eventToSquare(e, currentBoard, isFlipped);
      if (!sq) return;
      const { board, turn } = this._boardState;
      if (!board || !turn) return;
      const renderCtx = this._createRenderCtx();
      forEach(this._plugins, (p) => p.onBoardMouseDown(sq, board, turn, renderCtx));
    };
    this._onMouseUp = () => {
      const renderCtx = this._createRenderCtx();
      forEach(this._plugins, (p) => p.onBoardMouseUp(renderCtx));
    };

    boardEl.addEventListener('mousedown', this._onMouseDown);
    document.addEventListener('mouseup', this._onMouseUp);
  }

  _waitForPieces() {
    let attempts = 0;
    this._pieceInterval = setInterval(() => {
      attempts += 1;

      const alt = this._adapter.findAlternatePieceContainer(this._boardState.boardEl);
      if (alt) {
        this._boardState.setBoardEl(alt);
        this._adapter.observe(alt, () => this._onBoardChange());
      }

      const fen = this._readFen();
      if (fen) {
        log.info('Pieces appeared! FEN:', fen);
        clearInterval(this._pieceInterval);
        this._notifyPlugins('onBoardChange', this._boardState, this._createRenderCtx());
        this._activeFen = fen;
        this._engine.analyze(fen);
        return;
      }

      if (attempts > MAX_PIECE_ATTEMPTS) {
        clearInterval(this._pieceInterval);
        log.error('Gave up waiting for pieces');
      }
    }, POLL_INTERVAL_MS);
  }
}
