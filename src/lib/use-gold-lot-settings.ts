import {useSyncExternalStore} from 'react';
import {
  clearGoldLotSettings,
  DEFAULT_GOLD_LOT_SETTINGS,
  GOLD_LOT_STORAGE_KEY,
  normalizeGoldLotSettings,
  readGoldLotSettings,
  writeGoldLotSettings,
  type GoldLotSettings,
} from './magic-real-use';

/** The card, the chart label and the phone bar read the same settings and change together. */
let cached: GoldLotSettings | undefined;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach(listener => listener());
const current = () => cached ??= readGoldLotSettings();

function subscribe(listener: () => void) {
  listeners.add(listener);
  const fromOtherTab = (event: StorageEvent) => {
    if (event.key !== null && event.key !== GOLD_LOT_STORAGE_KEY) return;
    cached = undefined;
    notify();
  };
  globalThis.addEventListener?.('storage', fromOtherTab);
  return () => {
    listeners.delete(listener);
    globalThis.removeEventListener?.('storage', fromOtherTab);
    // Nobody is showing the settings, so the next reader starts from storage again.
    if (!listeners.size) cached = undefined;
  };
}

export const useGoldLotSettings = () => useSyncExternalStore(subscribe, current, () => DEFAULT_GOLD_LOT_SETTINGS);

/** False when this browser would not keep the value. It still applies until the page closes. */
export function saveGoldLotSettings(change: Partial<GoldLotSettings>) {
  cached = normalizeGoldLotSettings({...current(), ...change});
  const stored = writeGoldLotSettings(cached);
  notify();
  return stored;
}

export function resetGoldLotSettings() {
  clearGoldLotSettings();
  cached = {...DEFAULT_GOLD_LOT_SETTINGS};
  notify();
}
