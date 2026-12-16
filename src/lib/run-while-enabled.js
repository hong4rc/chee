// Runs `run(signal)` while the saved `enabled` setting is on; turning it off aborts the signal.

import { SETTINGS_DEFAULTS } from '../constants.js';
import { loadSettings } from './settings.js';

export default async function runWhileEnabled(run) {
  let controller = null;
  let changed = false;

  const apply = (enabled) => {
    if (enabled === !!controller) return;
    if (enabled) {
      controller = new AbortController();
      run(controller.signal);
    } else {
      controller.abort();
      controller = null;
    }
  };

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'sync' || !changes.enabled) return;
    changed = true;
    apply(changes.enabled.newValue ?? SETTINGS_DEFAULTS.enabled);
  });
  window.addEventListener('unload', () => apply(false));

  const { enabled } = await loadSettings();
  // A change that arrived while loading is newer than the loaded value
  if (!changed) apply(enabled);
}
