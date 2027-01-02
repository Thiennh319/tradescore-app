import { create } from 'zustand';

/**
 * Giá khớp gần nhất của Binance Futures, Binance tự đẩy về qua WebSocket (không tính vào hạn mức REST).
 * Chỉ để hiển thị trên web: quy tắc, vào lệnh và SL vẫn do điện thoại tự kiểm tra.
 */
export const LIVE_STREAM_BASE = 'wss://fstream.binance.com/market/stream?streams=';
/** Gom các giá tới gần nhau vào một lần vẽ. */
const FLUSH_MS = 250;
/** Quá lâu không có tin nào (BTC luôn có giao dịch) thì coi như mất kết nối, không hiện giá cũ như giá thật. */
export const STALE_MS = 10_000;
const WATCH_MS = 2_000;
const MAX_RETRY_MS = 30_000;

interface LivePriceState {
  live: boolean;
  /** Rỗng khi mất kết nối: màn hình tự quay về giá cập nhật mỗi phút. */
  prices: Record<string, number>;
}

export const useLivePriceStore = create<LivePriceState>(() => ({ live: false, prices: {} }));

export const liveStreamUrl = (symbols: readonly string[]): string =>
  LIVE_STREAM_BASE + symbols.map((s) => `${s.toLowerCase()}@miniTicker`).join('/');

export function parseLivePrice(raw: unknown): { symbol: string; price: number } | null {
  try {
    const { data } = JSON.parse(String(raw)) as { data?: { s?: string; c?: string } };
    const price = Number(data?.c);
    return data?.s && price > 0 && Number.isFinite(price) ? { symbol: data.s, price } : null;
  } catch {
    return null;
  }
}

export interface LivePriceStream {
  /** Đổi danh sách đồng; danh sách không đổi thì giữ nguyên kết nối. */
  watch: (symbols: readonly string[]) => void;
  stop: () => void;
}

export function startLivePriceStream(): LivePriceStream {
  let socket: WebSocket | null = null;
  let symbols: string[] = [];
  let pending: Record<string, number> = {};
  let lastMessageAt = 0;
  let openedAt = 0;
  let failures = 0;
  let flushTimer: ReturnType<typeof setTimeout> | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;

  const flush = () => {
    flushTimer = null;
    const fresh = pending;
    pending = {};
    useLivePriceStore.setState((s) => ({ live: true, prices: { ...s.prices, ...fresh } }));
  };

  const drop = () => {
    const old = socket;
    socket = null;
    if (!old) return;
    old.onmessage = null;
    old.onclose = null;
    old.onerror = null;
    old.close();
  };

  const retry = () => {
    drop();
    if (retryTimer || symbols.length === 0) return;
    const wait = Math.min(MAX_RETRY_MS, 1_000 * 2 ** failures);
    failures += 1;
    retryTimer = setTimeout(() => {
      retryTimer = null;
      connect();
    }, wait);
  };

  function connect() {
    drop();
    openedAt = Date.now();
    try {
      socket = new WebSocket(liveStreamUrl(symbols));
    } catch {
      retry();
      return;
    }
    socket.onmessage = (event) => {
      const tick = parseLivePrice(event.data);
      if (!tick) return;
      failures = 0;
      lastMessageAt = Date.now();
      pending[tick.symbol] = tick.price;
      flushTimer ??= setTimeout(flush, FLUSH_MS);
    };
    socket.onclose = retry;
    socket.onerror = retry;
  }

  const watchdog = setInterval(() => {
    const now = Date.now();
    if (now - lastMessageAt <= STALE_MS) return;
    if (useLivePriceStore.getState().live) useLivePriceStore.setState({ live: false, prices: {} });
    if (socket && now - openedAt > STALE_MS) retry();
  }, WATCH_MS);

  return {
    watch: (next) => {
      const wanted = [...new Set(next)].sort();
      if (wanted.join() === symbols.join()) return;
      symbols = wanted;
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
      if (symbols.length > 0) connect();
      else drop();
    },
    stop: () => {
      clearInterval(watchdog);
      if (flushTimer) clearTimeout(flushTimer);
      if (retryTimer) clearTimeout(retryTimer);
      symbols = [];
      drop();
      useLivePriceStore.setState({ live: false, prices: {} });
    },
  };
}
