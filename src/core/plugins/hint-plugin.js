// Hint plugin: manages pre-move hint arrows (classification-based and best-move).
// Owns _currentHint state, exposed via getter for line-leave restoration.

import { find } from 'lodash-es';
import { AnalysisPlugin } from '../plugin.js';
import {
  PLUGIN_HINT, TURN_WHITE,
  HINT_MIN_DEPTH, HINT_ARROW_OPACITY, HINT_THRESHOLDS,
  CLASSIFICATION_MATE_LOSS,
  ARROW_COLOR_WHITE, ARROW_COLOR_BLACK,
} from '../../constants.js';

export class HintPlugin extends AnalysisPlugin {
  constructor({ settings }) {
    super(PLUGIN_HINT);
    this._settings = settings;
    this._currentHint = null;
    this._latestData = null;
  }

  get currentHint() {
    return this._currentHint;
  }

  onBoardChange(boardState, renderCtx) {
    this._latestData = null;
    renderCtx.arrow.clearHint();
    this._currentHint = null;
  }

  onSettingsChange(settings, renderCtx) {
    if ('showBestMove' in settings || 'showClassifications' in settings || 'bestMoveSide' in settings
        || 'waitForComplete' in settings) {
      // Re-evaluate hint from cached data with updated settings
      if (this._latestData) {
        this._computeHint(this._latestData, renderCtx);
      } else {
        renderCtx.arrow.clearHint();
        this._currentHint = null;
      }
    }
  }

  onEval(data, boardState, renderCtx) {
    this._latestData = data;
    this._computeHint(data, renderCtx);
  }

  _computeHint(data, renderCtx) {
    renderCtx.arrow.clearHint();
    this._currentHint = null;

    if (!data.lines || data.lines.length === 0) return;
    const { puzzleMode, waitForComplete, bestMoveSide } = this._settings;
    const { turn } = renderCtx.panel;
    if ((puzzleMode || waitForComplete) && !data.complete) return;
    if (!puzzleMode && bestMoveSide && bestMoveSide !== 'both' && bestMoveSide !== turn) return;
    const line1 = data.lines[0];
    const bestUci = line1.pv && line1.pv[0];
    if (!bestUci) return;

    // Classification-based hint (requires spread threshold)
    if (this._settings.showClassifications && data.lines.length >= 2 && data.depth >= HINT_MIN_DEPTH) {
      const line2 = data.lines[1];
      let spread;
      if (line1.mate !== null && line2.mate === null) {
        spread = CLASSIFICATION_MATE_LOSS;
      } else if (line1.mate === null && line2.mate === null) {
        spread = line1.score - line2.score;
      } else {
        spread = 0;
      }

      const tier = find(HINT_THRESHOLDS, (t) => spread >= t.min);
      if (tier) {
        this._currentHint = { uci: bestUci, color: tier.color, symbol: tier.symbol };
        renderCtx.arrow.drawHint(bestUci, renderCtx.isFlipped(), tier.color, tier.symbol, HINT_ARROW_OPACITY);
        return;
      }
    }

    // Always-on best move arrow (no badge, team color)
    if (this._settings.showBestMove) {
      const color = turn === TURN_WHITE ? ARROW_COLOR_WHITE : ARROW_COLOR_BLACK;
      this._currentHint = { uci: bestUci, color, symbol: null };
      renderCtx.arrow.drawHint(bestUci, renderCtx.isFlipped(), color, null, HINT_ARROW_OPACITY);
    }
  }

  getPersistentLayer(getRenderCtx) {
    return {
      clear: () => {
        getRenderCtx().arrow.clearHint();
      },
      restore: () => {
        if (!this._currentHint) return;
        const { arrow, isFlipped } = getRenderCtx();
        arrow.drawHint(
          this._currentHint.uci,
          isFlipped(),
          this._currentHint.color,
          this._currentHint.symbol,
          HINT_ARROW_OPACITY,
        );
      },
    };
  }

  destroy() {
    this._currentHint = null;
  }
}
