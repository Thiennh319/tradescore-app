import { create } from 'zustand';
import { AUTO_TRADE_STORAGE_KEY, AUTO_WALLET_IDS, parseAutoTradeId, type AutoWalletId } from '../services/autoTrade/config';
import { createWallet } from '../services/autoTrade/engine';
import type { AutoTrade, AutoTradeState } from '../services/autoTrade/types';
import { persistGetJson, persistSetJson } from '../services/persistStorage';

/** Các ví có từ bản 2.0.5; thiếu một ví nào thì dữ liệu coi như hỏng. */
const FIRST_WALLET_IDS: readonly AutoWalletId[] = ['1', '2', '3', '4'];

/**
 * Trạng thái đã lưu hoặc tải về; null nếu không đọc được.
 * Bản cũ chưa có ví 5 đến ví 8: thêm ví trống, các ví kia giữ nguyên từng lệnh.
 */
export function parseAutoTradeState(data: unknown): AutoTradeState | null {
  const s = data as AutoTradeState | null;
  const has = (id: AutoWalletId) => Array.isArray(s?.wallets?.[id]?.trades);
  if (s == null || typeof s !== 'object' || s.version !== 2 || !FIRST_WALLET_IDS.every(has)) return null;
  const missing = AUTO_WALLET_IDS.filter((id) => !has(id));
  if (missing.length === 0) return s;
  const added = Object.fromEntries(missing.map((id) => [id, createWallet()]));
  return { ...s, wallets: { ...s.wallets, ...added } };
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
    set({ state: parseAutoTradeState(saved), hydrated: true });
  },
  save: async (state) => {
    set({ state, hydrated: true });
    await persistSetJson(AUTO_TRADE_STORAGE_KEY, state);
  },
}));
