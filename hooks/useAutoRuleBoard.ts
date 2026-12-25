import { useCallback, useMemo, useRef, useState } from 'react';
import { SCAN_INTERVAL_MS } from '../constants/scanSchedule';
import {
  buildAutoRuleRow,
  loadAutoRuleSnapshots,
  type AutoRuleRow,
  type AutoRuleSnapshot,
} from '../services/autoTrade/boardView';
import type { AutoWalletId, WalletRule } from '../services/autoTrade/config';
import { createWallet } from '../services/autoTrade/engine';
import { useAutoTradeStore } from '../store/useAutoTradeStore';
import { useResumeableBinanceInterval } from './useResumeableBinanceInterval';

export interface AutoRuleBoardState {
  rows: AutoRuleRow[];
  /** openTime của nến đang dùng (1H hoặc 4H tùy quy tắc). */
  candle: number | null;
  loading: boolean;
  refresh: () => Promise<void>;
  /** Lần gần nhất phần tự động chạy trên điện thoại. */
  lastRunAt: number | null;
  lastError: string | null;
}

interface Scan {
  snapshots: AutoRuleSnapshot[];
  at: number;
}

/** Component gọi hook phải có `key` theo ví và quy tắc: đổi tab là một bảng mới. */
export function useAutoRuleBoard(walletId: AutoWalletId, walletRule: WalletRule): AutoRuleBoardState {
  const auto = useAutoTradeStore((s) => s.state);
  const [scan, setScan] = useState<Scan | null>(null);
  const [loading, setLoading] = useState(false);
  const running = useRef(false);
  const { rule } = walletRule;

  const refresh = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    setLoading(true);
    try {
      await useAutoTradeStore.getState().hydrate();
      const at = Date.now();
      setScan({ snapshots: await loadAutoRuleSnapshots(rule, at), at });
    } finally {
      running.current = false;
      setLoading(false);
    }
  }, [rule]);

  useResumeableBinanceInterval(refresh, SCAN_INTERVAL_MS, { runOnMount: true });

  const rows = useMemo(() => {
    const wallet = auto?.wallets[walletId] ?? createWallet();
    return (scan?.snapshots ?? []).map((s) => buildAutoRuleRow(walletRule, s, wallet, scan!.at));
  }, [scan, auto, walletId, walletRule]);

  return {
    rows,
    candle: scan?.snapshots[0]?.candle ?? null,
    loading,
    refresh,
    lastRunAt: auto?.lastRunAt ?? null,
    lastError: auto?.lastError ?? null,
  };
}
