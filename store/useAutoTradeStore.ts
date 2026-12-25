import { create } from 'zustand';
import { AUTO_TRADE_STORAGE_KEY, AUTO_WALLET_IDS, parseAutoTradeId } from '../services/autoTrade/config';
import type { AutoTrade, AutoTradeState } from '../services/autoTrade/types';
import { persistGetJson, persistSetJson } from '../services/persistStorage';

export function isAutoTradeState(data: unknown): data is AutoTradeState {
  const s = data as AutoTradeState | null;
  return (
    s != null &&
    typeof s === 'object' &&
    s.version === 2 &&
    AUTO_WALLET_IDS.every((id) => Array.isArray(s.wallets?.[id]?.trades))
  );
}

interface AutoTradeStore {
  state: AutoTradeState | null;
  hydrated: boolean;
  hydrate: () => Promise<void>;
  save: (state: AutoTradeState) => Promise<void>;
}

function findIn(state: AutoTradeState | null, tradeId: string | undefined): AutoTrade | undefined {
  const walletId = tradeId ? parseAutoTradeId(tradeId)?.walletId : undefined;
  return walletId ? state?.wallets[walletId].trades.find((t) => t.id === tradeId) : undefined;
}

export function findAutoTrade(tradeId: string): AutoTrade | undefined {
  return findIn(useAutoTradeStore.getState().state, tradeId);
}

/** Undefined nếu không phải lệnh AUTO. */
export function useAutoTradeById(tradeId: string | undefined): AutoTrade | undefined {
  return useAutoTradeStore((s) => findIn(s.state, tradeId));
}

/** SL hiện tại của lệnh AUTO (đã dời theo giá); undefined nếu không phải lệnh AUTO. */
export function useAutoStopLoss(tradeId: string | undefined): number | undefined {
  return useAutoTradeById(tradeId)?.stopLoss;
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
