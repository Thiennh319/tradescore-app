import { create } from 'zustand';
import { AUTO_TRADE_STORAGE_KEY } from '../services/autoTrade/config';
import type { AutoTradeState } from '../services/autoTrade/types';
import { persistGetJson, persistSetJson } from '../services/persistStorage';

export function isAutoTradeState(data: unknown): data is AutoTradeState {
  const s = data as AutoTradeState | null;
  return s != null && typeof s === 'object' && s.version === 1 && Array.isArray(s.trades);
}

interface AutoTradeStore {
  state: AutoTradeState | null;
  hydrated: boolean;
  hydrate: () => Promise<void>;
  save: (state: AutoTradeState) => Promise<void>;
}

/** SL hiện tại của lệnh AUTO (đã dời theo giá); undefined nếu không phải lệnh AUTO. */
export function useAutoStopLoss(tradeId: string | undefined): number | undefined {
  return useAutoTradeStore((s) => s.state?.trades.find((t) => t.id === tradeId)?.stopLoss);
}

export const useAutoTradeStore = create<AutoTradeStore>((set, get) => ({
  state: null,
  hydrated: false,
  hydrate: async () => {
    if (get().hydrated) return;
    const saved = await persistGetJson<unknown>(AUTO_TRADE_STORAGE_KEY);
    if (get().hydrated) return;
    set({ state: isAutoTradeState(saved) ? saved : null, hydrated: true });
  },
  save: async (state) => {
    set({ state, hydrated: true });
    await persistSetJson(AUTO_TRADE_STORAGE_KEY, state);
  },
}));
