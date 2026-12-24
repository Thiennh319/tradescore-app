/**
 * Auto Trade (MÔ PHỎNG) — không gửi lệnh lên sàn.
 * Tham số chọn trên nến 1H 27/07–20/10/2026, kiểm tra lại trên 20/10–24/12/2026.
 * Đổi bất kỳ số nào ở đây là đổi chiến lược: phải backtest lại trước khi dùng.
 */
export const AUTO_TRADE_SYMBOLS = [
  'AVAXUSDT',
  'BNBUSDT',
  'BTCUSDT',
  'ETHUSDT',
  'LINKUSDT',
  'NEARUSDT',
  'SOLUSDT',
  'XRPUSDT',
] as const;

export const AUTO_TRADE_BTC = 'BTCUSDT';

export const AUTO_TRADE_CONFIG = {
  strategyId: 'PULLBACK_RSI35_BTC_V3',
  rsiPeriod: 14,
  rsiPullback: 35,
  emaFast: 50,
  emaSlow: 200,
  atrPeriod: 14,
  /** SL ban đầu, đồng thời là khoảng cách SL chạy theo giá tốt nhất. Không có TP. */
  trailAtr: 4,
  maxHoldMs: 48 * 3_600_000,
  maxSameDirection: 3,
  /** Số nến 1H tải về — đủ để EMA200 hội tụ. */
  klineLimit: 1000,
  minCandles: 400,
  /** Chỉ vào lệnh trong 10 phút sau khi nến 1H đóng; trễ hơn thì bỏ, không đuổi giá. */
  entryWindowMs: 10 * 60_000,
  /** Phí taker giả định mỗi chiều + trượt giá giả định mỗi chiều. */
  feeRatePerSide: 0.0005,
  slippagePerSide: 0.0001,
} as const;

/** Tổng phí + trượt giá cả hai chiều, tính trên giá trị vị thế. */
export const AUTO_TRADE_ROUND_TRIP_COST =
  2 * (AUTO_TRADE_CONFIG.feeRatePerSide + AUTO_TRADE_CONFIG.slippagePerSide);

export const HOUR_MS = 3_600_000;
export const AUTO_TRADE_STORAGE_KEY = '@tradescore/auto_trade_v1';
