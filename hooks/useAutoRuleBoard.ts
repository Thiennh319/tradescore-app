import { useCallback, useMemo, useRef, useState } from 'react';
import { SCAN_INTERVAL_MS } from '../constants/scanSchedule';
import {
  buildAutoRuleRow,
  loadAutoRuleSnapshots,
  type AutoRuleRow,
  type AutoRuleSnapshot,
} from '../services/autoTrade/boardView';
import { useAutoTradeStore } from '../store/useAutoTradeStore';
import { useResumeableBinanceInterval } from './useResumeableBinanceInterval';

export interface AutoRuleBoardState {
  rows: AutoRuleRow[];
  /** openTime của nến 1H đang dùng. */
  candle: number | null;
  loading: boolean;
  refresh: () => Promise<void>;
  /** Lần gần nhất phần tự động chạy trên điện thoại. */
  lastRunAt: number | null;
  lastError: string | null;
}

export function useAutoRuleBoard(): AutoRuleBoardState {
  const auto = useAutoTradeStore((s) => s.state);
  const [scan, setScan] = useState<{ snapshots: AutoRuleSnapshot[]; at: number } | null>(null);
  const [loading, setLoading] = useState(false);
  const running = useRef(false);

  const refresh = useCallback(async () => {
    if (running.current) return;
    running.current = true;
    setLoading(true);
    try {
      await useAutoTradeStore.getState().hydrate();
      const at = Date.now();
      setScan({ snapshots: await loadAutoRuleSnapshots(at), at });
    } finally {
      running.current = false;
      setLoading(false);
    }
  }, []);

  useResumeableBinanceInterval(refresh, SCAN_INTERVAL_MS, { runOnMount: true });

  const rows = useMemo(
    () => (scan?.snapshots ?? []).map((s) => buildAutoRuleRow(s, auto?.trades ?? [], scan!.at)),
    [scan, auto],
  );

  return {
    rows,
    candle: scan?.snapshots[0]?.candle ?? null,
    loading,
    refresh,
    lastRunAt: auto?.lastRunAt ?? null,
    lastError: auto?.lastError ?? null,
  };
}
