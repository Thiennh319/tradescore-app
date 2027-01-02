import { useEffect, useMemo } from 'react';
import { AppState, Platform } from 'react-native';
import { AUTO_TRADE_SYMBOLS } from '../services/autoTrade/config';
import { allTrades } from '../services/autoTrade/engine';
import { runAutoTrade } from '../services/autoTrade/runner';
import { watchStops } from '../services/autoTrade/stopWatch';
import { startLivePriceStream, useLivePriceStore } from '../services/livePriceStream';
import { useAutoTradeStore } from '../store/useAutoTradeStore';

/** Mở luồng giá và giữ danh sách đồng theo các lệnh đang mở; trả về hàm tắt. */
function openStream(): () => void {
  const stream = startLivePriceStream();
  const sync = () => {
    const open = allTrades(useAutoTradeStore.getState().state).filter((t) => t.status === 'OPEN');
    stream.watch([...AUTO_TRADE_SYMBOLS, ...open.map((t) => t.symbol)]);
  };
  sync();
  const stops = [useAutoTradeStore.subscribe(sync)];
  if (Platform.OS !== 'web') {
    stops.push(
      useLivePriceStore.subscribe(({ live, prices }) => {
        if (live) watchStops(prices, Date.now(), () => runAutoTrade({ urgent: true }));
      }),
    );
  }
  return () => {
    stops.forEach((stop) => stop());
    stream.stop();
  };
}

/**
 * Gọi một lần ở gốc app. Web: luôn mở. Điện thoại: chỉ mở khi app đang hiện trên màn hình,
 * lúc chạy nền thì tắt để đỡ tốn pin và dữ liệu, lượt kiểm tra mỗi phút vẫn chạy như cũ.
 */
export function useLivePriceStream(): void {
  useEffect(() => {
    if (Platform.OS === 'web') return openStream();
    let close: (() => void) | null = null;
    const apply = (state: string) => {
      if (state === 'active') close ??= openStream();
      else {
        close?.();
        close = null;
      }
    };
    apply(AppState.currentState ?? 'active');
    const subscription = AppState.addEventListener('change', apply);
    return () => {
      subscription.remove();
      close?.();
    };
  }, []);
}

/** Giá trực tiếp đè lên giá mỗi phút; đồng nào không có giá trực tiếp thì giữ giá cũ. */
export function useLiveMarks(base: Record<string, number> | undefined): Record<string, number> {
  const prices = useLivePriceStore((s) => s.prices);
  return useMemo(() => ({ ...base, ...prices }), [base, prices]);
}
