import { useMemo, useState } from 'react';
import { Platform } from 'react-native';
import { TRADE_SYMBOLS } from '../constants/scoring';
import { SCAN_INTERVAL_MS } from '../constants/scanSchedule';
import { fetchTickerPrice } from '../services/binanceApi';
import type { SignalRow } from './useSignalBoard';
import { useResumeableBinanceInterval } from './useResumeableBinanceInterval';

export interface LivePrice {
  price: number;
  at: number;
}

/** Thay giá của bảng quét bằng giá mới hơn; giữ nguyên hàng nào không có giá mới. */
export function withLivePrices(
  rows: SignalRow[],
  scannedAt: number | null,
  live: Record<string, LivePrice>,
): SignalRow[] {
  return rows.map((row) => {
    const latest = live[row.symbol];
    return latest && latest.at > (scannedAt ?? 0) ? { ...row, price: latest.price } : row;
  });
}

/**
 * App web lấy bảng quét từ điện thoại nên giá có thể cũ vài phút.
 * Ở đây web tự hỏi giá mỗi phút, chỉ để hiển thị.
 */
export function useWebLivePrices(rows: SignalRow[], scannedAt: number | null): SignalRow[] {
  const [live, setLive] = useState<Record<string, LivePrice>>({});

  useResumeableBinanceInterval(
    async () => {
      const results = await Promise.allSettled(TRADE_SYMBOLS.map((s) => fetchTickerPrice(s)));
      const at = Date.now();
      const fresh: Record<string, LivePrice> = {};
      for (const r of results) {
        if (r.status === 'fulfilled' && !r.value.fromCache && Number.isFinite(r.value.price)) {
          fresh[r.value.symbol] = { price: r.value.price, at };
        }
      }
      setLive((prev) => ({ ...prev, ...fresh }));
    },
    SCAN_INTERVAL_MS,
    { enabled: Platform.OS === 'web' },
  );

  return useMemo(() => withLivePrices(rows, scannedAt, live), [rows, scannedAt, live]);
}
