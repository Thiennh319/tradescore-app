import type { TradeDirection } from '../../constants/scoring';
import {
  AUTO_RULES,
  AUTO_TRADE_BTC,
  AUTO_TRADE_CONFIG as C,
  AUTO_TRADE_SYMBOLS,
  type AutoRule,
  type PullbackRule,
  type TrendRule,
  type WalletRule,
} from './config';
import { canOpen, orderNotional, signalClose, slotKey, tradeToAdd } from './engine';
import { FALLBACK_FILTERS, orderQuantity } from './exchange';
import { loadRuleSignal } from './signals';
import { emaGapAtr, resolveSignal, shouldAdd, trendEntry, trendSide } from './strategy';
import { lastClosedCandle } from './trendStop';
import type { AutoTradeInputs, AutoWallet, StrategySnapshot, TrendSnapshot } from './types';

export type AutoRuleStatus = 'RUNNING' | 'READY' | 'WAITING' | 'NO_TREND' | 'NO_DATA';

export interface AutoRuleCheck {
  label: string;
  value: string;
  ok: boolean;
}

export interface AutoRuleRow {
  symbol: string;
  status: AutoRuleStatus;
  direction: TradeDirection | null;
  close: number | null;
  checks: AutoRuleCheck[];
  note: string;
}

export interface AutoRuleSnapshot {
  symbol: string;
  candle: number;
  inputs: AutoTradeInputs | null;
}

const trendName = (s: { emaFast: number; emaSlow: number }) => (s.emaFast > s.emaSlow ? 'tăng' : 'giảm');

const signedPct = (value: number, base: number) => `${(((value - base) / base) * 100).toFixed(2)}%`;

function pullbackChecks(
  rule: PullbackRule,
  symbol: string,
  direction: TradeDirection,
  coin: StrategySnapshot,
  btc: StrategySnapshot,
): AutoRuleCheck[] {
  const long = direction === 'LONG';
  const side = long ? 'tăng' : 'giảm';
  const rsiLimit = long ? C.rsiPullback : 100 - C.rsiPullback;
  const checks: AutoRuleCheck[] = [
    { label: 'Xu hướng BTC', value: trendName(btc), ok: trendName(btc) === side },
    { label: 'Xu hướng đồng này', value: trendName(coin), ok: trendName(coin) === side },
    {
      label: long ? 'Giá trên EMA200' : 'Giá dưới EMA200',
      value: signedPct(coin.close, coin.emaSlow),
      ok: long ? coin.close > coin.emaSlow : coin.close < coin.emaSlow,
    },
    {
      label: long ? `RSI dưới ${rsiLimit}` : `RSI trên ${rsiLimit}`,
      value: coin.rsi.toFixed(1),
      ok: long ? coin.rsi < rsiLimit : coin.rsi > rsiLimit,
    },
  ];
  if (rule.minBtcMove != null) {
    checks.push({
      label: `BTC 7 ngày đi rõ hướng (trên ${rule.minBtcMove})`,
      value: btc.move7d.toFixed(2),
      ok: btc.move7d > rule.minBtcMove,
    });
  }
  return symbol === AUTO_TRADE_BTC ? checks.slice(1) : checks;
}

/** Lệnh theo vốn hiện tại nhỏ hơn mức Binance nhận. */
function isBelowMinimum(symbol: string, price: number, notional: number): boolean {
  const filters = FALLBACK_FILTERS[symbol];
  return filters != null && orderQuantity(notional, price, filters) == null;
}

/** Vì sao đồng đã đạt điều kiện vẫn chưa vào được; null là vào được. */
function obstacle(
  { rule, marginRatio, leverage }: WalletRule,
  wallet: AutoWallet,
  symbol: string,
  direction: TradeDirection,
  close: number,
): string | null {
  if (!canOpen(wallet.trades, rule.id, symbol, direction)) return `đã đủ ${C.maxSameDirection} lệnh ${direction}`;
  if (isBelowMinimum(symbol, close, orderNotional(wallet, marginRatio, leverage))) {
    return 'vốn còn trống chưa đủ mức lệnh tối thiểu của Binance';
  }
  return null;
}

type RowState = Pick<AutoRuleRow, 'status' | 'direction' | 'checks' | 'note'>;

function pullbackState(
  walletRule: WalletRule,
  rule: PullbackRule,
  { symbol, candle }: AutoRuleSnapshot,
  coin: StrategySnapshot,
  btc: StrategySnapshot,
  wallet: AutoWallet,
  now: number,
): RowState {
  const wanted: TradeDirection = btc.emaFast > btc.emaSlow ? 'LONG' : 'SHORT';
  const checks = pullbackChecks(rule, symbol, wanted, coin, btc);
  if (resolveSignal(coin, btc, rule)) {
    const why = obstacle(walletRule, wallet, symbol, wanted, coin.close);
    const traded = wallet.trades.some((t) => t.ruleId === rule.id && t.symbol === symbol && t.signalCandle === candle);
    const note = traded
      ? 'Đã vào và đóng lệnh ở nến này'
      : why
        ? `Đạt quy tắc, nhưng ${why}`
        : now - (candle + rule.candleMs) <= C.entryWindowMs
          ? 'Đạt quy tắc, điện thoại sẽ tự vào lệnh trong ít phút'
          : 'Đạt quy tắc, nhưng đã qua 10 phút đầu giờ. Chờ nến sau';
    return { status: 'READY', direction: wanted, checks, note };
  }
  if (trendName(coin) !== trendName(btc)) {
    return {
      status: 'NO_TREND',
      direction: null,
      checks,
      note: `Đứng ngoài: đồng này đang ${trendName(coin)}, BTC đang ${trendName(btc)}`,
    };
  }
  const missing = checks.filter((c) => !c.ok).map((c) => c.label);
  return { status: 'WAITING', direction: wanted, checks, note: `Chờ ${missing.join(' và ')} để vào ${wanted}` };
}

/** Lệnh đầu đang chạy: đã nhồi chưa, hoặc còn chờ gì. */
function addNote(rule: TrendRule, trend: TrendSnapshot, wallet: AutoWallet, symbol: string): string {
  if (rule.addAtGap == null) return 'Đang có lệnh AUTO';
  const first = tradeToAdd(wallet.trades, rule.id, symbol);
  if (!first) return 'Đang có lệnh AUTO, đã nhồi hoặc hết lượt nhồi';
  return shouldAdd(rule, trend, first)
    ? 'Đang có lệnh AUTO, đủ điều kiện nhồi. Điện thoại xét nhồi khi nến 4 giờ đóng'
    : `Đang có lệnh AUTO, chờ nhồi: EMA cách nhau từ ${rule.addAtGap} ATR ngày, giá đúng phía EMA50 và đang có lãi`;
}

function trendState(
  walletRule: WalletRule,
  rule: TrendRule,
  { symbol, candle }: AutoRuleSnapshot,
  trend: TrendSnapshot,
  wallet: AutoWallet,
  now: number,
): RowState {
  const slot = slotKey(rule.id, symbol);
  const side = trendSide(trend);
  const checks: AutoRuleCheck[] = [
    { label: 'Xu hướng 4 giờ (EMA50/EMA200)', value: trendName(trend), ok: side != null },
    { label: 'EMA50 cách EMA200', value: signedPct(trend.emaFast, trend.emaSlow), ok: side != null },
  ];
  if (rule.closeBeyondFast) {
    checks.push({
      label: side === 'SHORT' ? 'Giá dưới EMA50' : 'Giá trên EMA50',
      value: signedPct(trend.close, trend.emaFast),
      ok: trendEntry(rule, trend) != null,
    });
  }
  if (rule.addAtGap != null) {
    checks.push({
      label: `Đủ rõ để nhồi (EMA cách từ ${rule.addAtGap} ATR ngày)`,
      value: emaGapAtr(trend).toFixed(2),
      ok: emaGapAtr(trend) >= rule.addAtGap,
    });
  }
  if (!side) return { status: 'NO_TREND', direction: null, checks, note: 'Đứng ngoài: chưa rõ xu hướng' };
  if (wallet.blocked[slot] === side) {
    return {
      status: 'NO_TREND',
      direction: null,
      checks,
      note: `Đứng ngoài: lệnh ${side} vừa bị dừng, chờ xu hướng 4 giờ đổi chiều`,
    };
  }
  if (!trendEntry(rule, trend)) {
    const wanted = side === 'LONG' ? 'trên' : 'dưới';
    return { status: 'WAITING', direction: side, checks, note: `Có xu hướng, chờ nến 4 giờ đóng ${wanted} EMA50` };
  }
  const why = obstacle(walletRule, wallet, symbol, side, trend.close);
  if (why) return { status: 'WAITING', direction: side, checks, note: `Có xu hướng, nhưng ${why}` };
  const entering =
    now - (candle + rule.candleMs) <= C.entryWindowMs && (wallet.processed[slot] ?? 0) < candle;
  return {
    status: 'READY',
    direction: side,
    checks,
    note: entering
      ? 'Có xu hướng, điện thoại sẽ tự vào lệnh trong ít phút'
      : `Có xu hướng, sẽ vào ${side} khi nến 4 giờ này đóng nếu chưa đổi chiều`,
  };
}

/** Trạng thái đúng như phần tự động sẽ quyết định, kèm điều kiện còn thiếu. */
export function buildAutoRuleRow(
  walletRule: WalletRule,
  snapshot: AutoRuleSnapshot,
  wallet: AutoWallet,
  now: number,
): AutoRuleRow {
  const { rule } = walletRule;
  const { symbol, inputs } = snapshot;
  const running = wallet.trades.find(
    (t) => t.ruleId === rule.id && t.symbol === symbol && t.status === 'OPEN',
  );
  if (!inputs) {
    return {
      symbol,
      status: running ? 'RUNNING' : 'NO_DATA',
      direction: running?.direction ?? null,
      close: null,
      checks: [],
      note: running ? 'Đang có lệnh AUTO' : 'Chưa lấy được nến mới nhất từ Binance',
    };
  }
  const close = signalClose(inputs);
  if (running) {
    const checks =
      rule.kind === 'PULLBACK' && 'coin' in inputs
        ? pullbackChecks(rule, symbol, running.direction, inputs.coin, inputs.btc)
        : rule.kind === 'TREND_4H' && 'trend' in inputs
          ? trendState(walletRule, rule, snapshot, inputs.trend, wallet, now).checks
          : [];
    const note =
      rule.kind === 'TREND_4H' && 'trend' in inputs
        ? addNote(rule, inputs.trend, wallet, symbol)
        : 'Đang có lệnh AUTO';
    return { symbol, close, status: 'RUNNING', direction: running.direction, checks, note };
  }
  if (rule.kind === 'PULLBACK' && 'coin' in inputs) {
    return { symbol, close, ...pullbackState(walletRule, rule, snapshot, inputs.coin, inputs.btc, wallet, now) };
  }
  if (rule.kind === 'TREND_4H' && 'trend' in inputs) {
    return { symbol, close, ...trendState(walletRule, rule, snapshot, inputs.trend, wallet, now) };
  }
  throw new Error(`Số liệu không khớp quy tắc ${rule.id}`);
}

export async function loadAutoRuleSnapshots(
  rule: AutoRule,
  now: number,
): Promise<AutoRuleSnapshot[]> {
  const candle = lastClosedCandle(now, rule.candleMs);
  // BTC trước: tám đồng cùng cần nến BTC, tải sẵn để không gọi trùng.
  await loadRuleSignal(rule, AUTO_TRADE_BTC, candle).catch(() => null);
  return Promise.all(
    rule.symbols.map(async (symbol) => ({
      symbol,
      candle,
      inputs: (await loadRuleSignal(rule, symbol, candle).catch(() => null))?.inputs ?? null,
    })),
  );
}

/** Các cặp đạt quy tắc V3 ở nến 1H vừa đóng, dùng cho thông báo theo phiên. */
export async function loadReadyPairs(
  now: number,
): Promise<Array<{ symbol: string; direction: TradeDirection }>> {
  const ready: Array<{ symbol: string; direction: TradeDirection }> = [];
  const candle = lastClosedCandle(now, AUTO_RULES.A.candleMs);
  for (const symbol of AUTO_TRADE_SYMBOLS) {
    const signal = await loadRuleSignal(AUTO_RULES.A, symbol, candle).catch(() => null);
    if (signal?.direction) ready.push({ symbol, direction: signal.direction });
  }
  return ready;
}
