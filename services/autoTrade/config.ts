/**
 * Auto Trade (MÔ PHỎNG) — không gửi lệnh lên sàn.
 * Bốn ví giả lập chạy song song, mỗi ví một cách trade, để so lợi nhuận trước khi trade thật.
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

export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;

export const AUTO_RULE_IDS = ['A', 'B', 'C'] as const;
export type AutoRuleId = (typeof AUTO_RULE_IDS)[number];

interface AutoRuleBase {
  id: AutoRuleId;
  /** Ghi vào từng lệnh; đổi tham số thì đổi mã này. */
  strategyId: string;
  name: string;
  shortName: string;
  /** Độ dài nến tạo tín hiệu. */
  candleMs: number;
}

/** Vào khi giá hồi trong xu hướng, nến 1H; SL chạy theo giá tốt nhất. */
export interface PullbackRule extends AutoRuleBase {
  kind: 'PULLBACK';
  trailAtr: number;
  maxHoldMs: number;
  /** BTC phải đi rõ một hướng trong 7 ngày; null là không xét. */
  minBtcMove: number | null;
}

/** Theo EMA50/EMA200 khung 4H của chính đồng đó; SL chỉ dời một lần về hòa vốn, giữ tới khi đổi chiều. */
export interface TrendRule extends AutoRuleBase {
  kind: 'TREND_4H';
  stopDailyAtr: number;
  /** Giá đi đúng hướng được bấy nhiêu ATR ngày thì dời SL về hòa vốn. */
  breakEvenAtr: number;
  /** SL hòa vốn cách giá vào một khoảng đủ trả phí hai chiều và trượt giá. */
  breakEvenCost: number;
}

export type AutoRule = PullbackRule | TrendRule;

export const AUTO_RULES: Record<AutoRuleId, AutoRule> = {
  A: {
    id: 'A',
    kind: 'PULLBACK',
    strategyId: 'PULLBACK_RSI35_BTC_V3',
    name: 'V3 hiện tại',
    shortName: 'V3',
    candleMs: HOUR_MS,
    trailAtr: 4,
    maxHoldMs: 48 * HOUR_MS,
    minBtcMove: null,
  },
  B: {
    id: 'B',
    kind: 'PULLBACK',
    strategyId: 'PULLBACK_RSI35_BTC7D_V1',
    name: 'Lọc BTC 7 ngày',
    shortName: 'Lọc BTC',
    candleMs: HOUR_MS,
    trailAtr: 6,
    maxHoldMs: 96 * HOUR_MS,
    minBtcMove: 0.15,
  },
  C: {
    id: 'C',
    kind: 'TREND_4H',
    strategyId: 'TREND_4H_EMA50_200_BE_V2',
    name: 'Xu hướng 4 giờ',
    shortName: 'Xu hướng 4H',
    candleMs: 4 * HOUR_MS,
    stopDailyAtr: 3,
    breakEvenAtr: 1,
    breakEvenCost: 0.0014,
  },
};

export const AUTO_WALLET_IDS = ['1', '2', '3', '4'] as const;
export type AutoWalletId = (typeof AUTO_WALLET_IDS)[number];

/** Một quy tắc chạy trong ví; ký quỹ mỗi lệnh tính theo vốn đã chốt của ví lúc vào. */
export interface WalletRule {
  rule: AutoRule;
  marginRatio: number;
  leverage: number;
}

export interface AutoWalletConfig {
  id: AutoWalletId;
  name: string;
  shortName: string;
  /** Khi vốn không đủ cho mọi tín hiệu, quy tắc đứng trước được vào trước. */
  rules: readonly WalletRule[];
}

export const AUTO_WALLETS: Record<AutoWalletId, AutoWalletConfig> = {
  1: {
    id: '1',
    name: 'Ví 1: V3 hiện tại',
    shortName: 'V3 hiện tại',
    rules: [{ rule: AUTO_RULES.A, marginRatio: 0.2, leverage: 5 }],
  },
  2: {
    id: '2',
    name: 'Ví 2: Lọc BTC 7 ngày',
    shortName: 'Lọc BTC',
    rules: [{ rule: AUTO_RULES.B, marginRatio: 0.2, leverage: 5 }],
  },
  3: {
    id: '3',
    name: 'Ví 3: Xu hướng 4 giờ',
    shortName: 'Xu hướng 4H',
    rules: [{ rule: AUTO_RULES.C, marginRatio: 0.1, leverage: 5 }],
  },
  4: {
    id: '4',
    name: 'Ví 4: Ví chung (Lọc BTC + Xu hướng 4 giờ)',
    shortName: 'Ví chung',
    rules: [
      { rule: AUTO_RULES.B, marginRatio: 0.2, leverage: 5 },
      { rule: AUTO_RULES.C, marginRatio: 0.05, leverage: 5 },
    ],
  },
};

export const AUTO_WALLET_LIST: readonly AutoWalletConfig[] = AUTO_WALLET_IDS.map((id) => AUTO_WALLETS[id]);

export const AUTO_TRADE_CONFIG = {
  /** Vốn ban đầu của mỗi ví, USDT. */
  startCapital: 100,
  rsiPeriod: 14,
  rsiPullback: 35,
  emaFast: 50,
  emaSlow: 200,
  atrPeriod: 14,
  dailyAtrPeriod: 20,
  /** Số nến 1H để đo BTC đi rõ hướng hay đi ngang. */
  moveHours: 168,
  maxSameDirection: 3,
  /** Số nến tải về — đủ để EMA200 hội tụ. */
  klineLimit: 1000,
  minCandles: 400,
  dailyKlineLimit: 400,
  minDailyCandles: 100,
  /** Chỉ vào lệnh trong 10 phút sau khi nến đóng; trễ hơn thì bỏ, không đuổi giá. */
  entryWindowMs: 10 * 60_000,
} as const;

export const AUTO_TRADE_STORAGE_KEY = '@tradescore/auto_trade_v2';

/** Mã lệnh mang tên ví và quy tắc, để cùng một đồng ở hai ví không trùng nhau. */
export const autoTradeId = (
  walletId: AutoWalletId,
  ruleId: AutoRuleId,
  symbol: string,
  signalCandle: number,
): string => `auto_${walletId}${ruleId}_${symbol}_${signalCandle}`;

/** Ví và quy tắc đã tạo lệnh; null nếu không phải lệnh AUTO của bản 2.0.5 trở đi. */
export function parseAutoTradeId(
  tradeId: string,
): { walletId: AutoWalletId; ruleId: AutoRuleId } | null {
  const m = /^auto_([1-4])([ABC])_/.exec(tradeId);
  return m && { walletId: m[1] as AutoWalletId, ruleId: m[2] as AutoRuleId };
}

export function autoRuleOfTrade(tradeId: string): AutoRule | undefined {
  const parsed = parseAutoTradeId(tradeId);
  return parsed ? AUTO_RULES[parsed.ruleId] : undefined;
}

/** Lệnh không phải AUTO không thuộc ví nào, nên hiện ở mọi ví để không bị khuất. */
export function belongsToWallet(tradeId: string, walletId: AutoWalletId): boolean {
  return (parseAutoTradeId(tradeId)?.walletId ?? walletId) === walletId;
}

export const autoSourceLabel = (tradeId: string): string =>
  ['AUTO', autoRuleOfTrade(tradeId)?.shortName].filter(Boolean).join(' · ');
