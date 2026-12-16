import {
  describe, it, expect, vi, beforeEach, afterEach,
} from 'vitest';
import runWhileEnabled from '../../src/lib/run-while-enabled.js';

describe('runWhileEnabled', () => {
  let stored;
  let emitChange;
  let originalChrome;

  beforeEach(() => {
    stored = {};
    originalChrome = globalThis.chrome;
    globalThis.chrome = {
      storage: {
        sync: { get: (defaults, cb) => cb({ ...defaults, ...stored }) },
        onChanged: { addListener: (fn) => { emitChange = fn; } },
      },
    };
    vi.stubGlobal('window', { addEventListener: vi.fn() });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    globalThis.chrome = originalChrome;
  });

  it('runs by default', async () => {
    const run = vi.fn();
    await runWhileEnabled(run);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0][0].aborted).toBe(false);
  });

  it('stays idle on a new page when it was turned off earlier', async () => {
    stored = { enabled: false };
    const run = vi.fn();
    await runWhileEnabled(run);
    expect(run).not.toHaveBeenCalled();
  });

  it('aborts when turned off and runs again when turned on', async () => {
    const run = vi.fn();
    await runWhileEnabled(run);

    emitChange({ enabled: { newValue: false } }, 'sync');
    expect(run.mock.calls[0][0].aborted).toBe(true);

    emitChange({ enabled: { newValue: true } }, 'sync');
    expect(run).toHaveBeenCalledTimes(2);
    expect(run.mock.calls[1][0].aborted).toBe(false);
  });

  it('ignores other settings and other storage areas', async () => {
    const run = vi.fn();
    await runWhileEnabled(run);
    emitChange({ theme: { newValue: 'mocha' } }, 'sync');
    emitChange({ enabled: { newValue: false } }, 'local');
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0][0].aborted).toBe(false);
  });

  it('keeps a change that arrives while settings are loading', async () => {
    let finishLoad;
    chrome.storage.sync.get = (defaults, cb) => { finishLoad = () => cb({ ...defaults, enabled: true }); };
    const run = vi.fn();
    const ready = runWhileEnabled(run);
    emitChange({ enabled: { newValue: false } }, 'sync');
    finishLoad();
    await ready;
    expect(run).not.toHaveBeenCalled();
  });
});
