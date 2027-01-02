/**
 * Auto Trade (MÔ PHỎNG) — không gửi lệnh lên sàn.
 * Các ví giả lập chạy song song, mỗi ví một cách trade, để so lợi nhuận trước khi trade thật.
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

/** Các đồng của ví V4.1 bắt đáy, theo thứ tự chữ cái. BTC chỉ dùng để so sánh. */
export const CRASH_BOUNCE_SYMBOLS = [
  '1000PEPEUSDT',
  'AAVEUSDT',
  'ADAUSDT',
  'ATOMUSDT',
  'AVAXUSDT',
  'BNBUSDT',
  'DOGEUSDT',
  'DOTUSDT',
  'ENAUSDT',
  'ETHUSDT',
  'FILUSDT',
  'LINKUSDT',
  'LTCUSDT',
  'NEARUSDT',
  'SOLUSDT',
  'SUIUSDT',
  'TAOUSDT',
  'UNIUSDT',
  'WLDUSDT',
  'XRPUSDT',
  'ZECUSDT',
] as const;

export const AUTO_TRADE_BTC = 'BTCUSDT';

export const MINUTE_MS = 60_000;
export const HOUR_MS = 3_600_000;
export const DAY_MS = 24 * HOUR_MS;

export const AUTO_RULE_IDS = ['A', 'B', 'C', 'D', 'E', 'F', 'G'] as const;
export type AutoRuleId = (typeof AUTO_RULE_IDS)[number];

interface AutoRuleBase {
  id: AutoRuleId;
  /** Ghi vào từng lệnh; đổi tham số thì đổi mã này. */
  strategyId: string;
  name: string;
  shortName: string;
  /** Độ dài nến tạo tín hiệu. */
  candleMs: number;
  /** Các đồng được xét, theo thứ tự vào lệnh. */
  symbols: readonly string[];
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
  /** Chỉ vào khi nến 4H đóng đúng phía EMA50: LONG ở trên, SHORT ở dưới. */
  closeBeyondFast: boolean;
  /**
   * Nhồi một lần cho mỗi lệnh đầu khi EMA50 và EMA200 đã cách nhau ít nhất bấy nhiêu ATR ngày
   * và giá đang có lãi so với lệnh đầu; null là không nhồi.
   */
  addAtGap: number | null;
}

/** V4.1: mua khi một đồng vừa rơi rất mạnh so với BTC và bắt đầu bật lên, nến 5 phút. */
export interface CrashBounceRule extends AutoRuleBase {
  kind: 'CRASH_BOUNCE';
  /** Đo cú giảm trên bấy nhiêu nến. */
  windowCandles: number;
  /** Đồng phải giảm nhiều hơn BTC ít nhất tỷ lệ này. */
  minDrop: number;
  /** Cú giảm chỉ là mới khi trước đó bấy nhiêu nến không có biến động mạnh nào. */
  quietCandles: number;
  /** Chờ tín hiệu đảo chiều tối đa bấy nhiêu nến sau cú giảm. */
  waitCandles: number;
  /** SL nằm dưới đáy một khoảng bằng tỷ lệ này của cú giảm. */
  stopBelowBottom: number;
  /** SL cách giá vào ít nhất tỷ lệ này. */
  minStop: number;
  /** TP cách giá vào một khoảng bằng tỷ lệ này của cú giảm. */
  takeProfitOfFall: number;
  maxHoldMs: number;
  /** Số lệnh mở cùng lúc. */
  maxOpen: number;
  /** Chỉ mua khi có lúc ít nhất bấy nhiêu đồng trong danh sách cùng giảm `minDrop`; 1 là không lọc. */
  minFalling: number;
}

/**
 * Mỗi tuần một lần: mua các đồng được mua chủ động nhiều nhất, bán khống các đồng ít nhất.
 * Đồng nào vẫn còn trong danh sách tuần sau thì giữ nguyên lệnh.
 */
export interface TakerFlowRule extends AutoRuleBase {
  kind: 'TAKER_FLOW';
  /** Chỉ xét bấy nhiêu đồng có giá trị giao dịch lớn nhất. */
  topCoins: number;
  /** Số đồng mua, và cũng là số đồng bán khống. */
  perSide: number;
  /** Tổng giá trị lệnh so với vốn, chia đều cho hai chiều. */
  grossExposure: number;
  flowDays: readonly number[];
  /** Không mua đồng đã tăng, không bán khống đồng đã giảm quá mức này trong `chaseDays` ngày. */
  maxChase: number;
  chaseDays: number;
  volumeDays: number;
  volatilityDays: number;
  minListedDays: number;
  /** Giá trị giao dịch mỗi ngày (trung vị), USDT. */
  minDailyVolume: number;
  /** Đồng dao động ít hơn mức này mỗi ngày là đồng neo giá. */
  minVolatility: number;
  /** Không để đồng quá êm nhận cỡ lệnh quá lớn. */
  volatilityFloor: number;
  /** Điện thoại tắt lúc đổi danh sách thì vẫn đổi bù trong khoảng này. */
  entryWindowMs: number;
}

export type AutoRule = PullbackRule | TrendRule | CrashBounceRule | TakerFlowRule;

const CRASH_BOUNCE: Omit<CrashBounceRule, keyof AutoRuleBase | 'minFalling'> = {
  kind: 'CRASH_BOUNCE',
  windowCandles: 6,
  minDrop: 0.06,
  quietCandles: 48,
  waitCandles: 12,
  stopBelowBottom: 0.1,
  minStop: 0.002,
  takeProfitOfFall: 0.3,
  maxHoldMs: 4 * HOUR_MS,
  maxOpen: 5,
};

const TREND_4H: Omit<TrendRule, keyof AutoRuleBase | 'closeBeyondFast' | 'addAtGap'> = {
  kind: 'TREND_4H',
  stopDailyAtr: 3,
  breakEvenAtr: 1,
  breakEvenCost: 0.0014,
};

export const AUTO_RULES: Record<AutoRuleId, AutoRule> = {
  A: {
    id: 'A',
    kind: 'PULLBACK',
    strategyId: 'PULLBACK_RSI35_BTC_V3',
    name: 'V3 hiện tại',
    shortName: 'V3',
    candleMs: HOUR_MS,
    symbols: AUTO_TRADE_SYMBOLS,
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
    symbols: AUTO_TRADE_SYMBOLS,
    trailAtr: 6,
    maxHoldMs: 96 * HOUR_MS,
    minBtcMove: 0.15,
  },
  C: {
    ...TREND_4H,
    id: 'C',
    strategyId: 'TREND_4H_EMA50_200_BE_V2',
    name: 'Xu hướng 4 giờ',
    shortName: 'Xu hướng 4H',
    candleMs: 4 * HOUR_MS,
    symbols: AUTO_TRADE_SYMBOLS,
    closeBeyondFast: false,
    addAtGap: null,
  },
  D: {
    ...CRASH_BOUNCE,
    id: 'D',
    strategyId: 'CRASH_BOUNCE_5M_V41',
    name: 'V4.1 bắt đáy',
    shortName: 'V4.1',
    candleMs: 5 * MINUTE_MS,
    symbols: CRASH_BOUNCE_SYMBOLS,
    minFalling: 1,
  },
  E: {
    ...CRASH_BOUNCE,
    id: 'E',
    strategyId: 'CRASH_BOUNCE_5M_MARKET_V1',
    name: 'Bắt đáy khi cả chợ rơi',
    shortName: 'Cả chợ rơi',
    candleMs: 5 * MINUTE_MS,
    symbols: CRASH_BOUNCE_SYMBOLS,
    minFalling: 2,
  },
  F: {
    id: 'F',
    kind: 'TAKER_FLOW',
    strategyId: 'TAKER_FLOW_WEEKLY_V2',
    name: 'Mua chủ động theo tuần',
    shortName: 'Mua chủ động',
    candleMs: DAY_MS,
    // Danh sách đồng đổi mỗi tuần theo giá trị giao dịch, không cố định.
    symbols: [],
    topCoins: 30,
    perSide: 5,
    grossExposure: 1,
    flowDays: [7, 14, 30],
    maxChase: 0.6,
    chaseDays: 7,
    volumeDays: 30,
    volatilityDays: 30,
    minListedDays: 60,
    minDailyVolume: 5_000_000,
    minVolatility: 0.005,
    volatilityFloor: 0.02,
    entryWindowMs: DAY_MS,
  },
  G: {
    ...TREND_4H,
    id: 'G',
    strategyId: 'TREND_4H_EMA50_ADD_V1',
    name: 'Xu hướng 4 giờ, lọc EMA50 và nhồi lệnh',
    shortName: '4H có nhồi',
    candleMs: 4 * HOUR_MS,
    symbols: AUTO_TRADE_SYMBOLS,
    closeBeyondFast: true,
    addAtGap: 0.5,
  },
};

export const AUTO_WALLET_IDS = ['1', '2', '3', '4', '5', '6', '7', '8'] as const;
export type AutoWalletId = (typeof AUTO_WALLET_IDS)[number];

/** Một quy tắc chạy trong ví; ký quỹ mỗi lệnh tính theo vốn đã chốt của ví lúc vào. */
export interface WalletRule {
  rule: AutoRule;
  marginRatio: number;
  /** Ký quỹ của lệnh nhồi, với quy tắc có nhồi lệnh. */
  addMarginRatio?: number;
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
  5: {
    id: '5',
    name: 'Ví 5: V4.1 bắt đáy',
    shortName: 'V4.1 bắt đáy',
    rules: [{ rule: AUTO_RULES.D, marginRatio: 0.1, leverage: 5 }],
  },
  6: {
    id: '6',
    name: 'Ví 6: Bắt đáy khi cả chợ rơi',
    shortName: 'Cả chợ rơi',
    rules: [{ rule: AUTO_RULES.E, marginRatio: 0.1, leverage: 5 }],
  },
  7: {
    id: '7',
    name: 'Ví 7: Mua chủ động theo tuần',
    shortName: 'Mua chủ động',
    // Ký quỹ trung bình mỗi lệnh: tổng lệnh 1 lần vốn, 10 lệnh, đòn bẩy 2x.
    rules: [{ rule: AUTO_RULES.F, marginRatio: 0.05, leverage: 2 }],
  },
  8: {
    id: '8',
    name: 'Ví 8: Xu hướng 4 giờ, lọc EMA50 và nhồi lệnh',
    shortName: '4H có nhồi',
    rules: [{ rule: AUTO_RULES.G, marginRatio: 0.05, addMarginRatio: 0.025, leverage: 5 }],
  },
};

export const AUTO_WALLET_LIST: readonly AutoWalletConfig[] = AUTO_WALLET_IDS.map((id) => AUTO_WALLETS[id]);

/** Thứ tự hiện trên màn hình: ví 8 là bản thử của ví 3 nên đứng ngay cạnh để dễ so sánh. */
export const AUTO_WALLET_TAB_IDS: readonly AutoWalletId[] = ['1', '2', '3', '8', '4', '5', '6', '7'];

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

/** Các đồng mà ví có thể có lệnh. */
export const walletSymbols = (walletId: AutoWalletId): string[] => [
  ...new Set(AUTO_WALLETS[walletId].rules.flatMap(({ rule }) => rule.symbols)),
];

/** Ví và quy tắc đã tạo lệnh; null nếu không phải lệnh AUTO của bản 2.0.5 trở đi. */
export function parseAutoTradeId(
  tradeId: string,
): { walletId: AutoWalletId; ruleId: AutoRuleId } | null {
  const m = /^auto_([1-8])([A-G])_/.exec(tradeId);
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
