import type { TradeDirection } from '../../constants/scoring';
import {
  AUTO_TRADE_BTC,
  AUTO_TRADE_CONFIG as C,
  AUTO_TRADE_SYMBOLS,
  HOUR_MS,
} from './config';
import { canOpen } from './engine';
import { resolveSignal } from './strategy';
import { lastClosedCandle, loadSnapshot } from './trendStop';
import type { AutoTrade, StrategySnapshot } from './types';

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
  coin: StrategySnapshot | null;
  btc: StrategySnapshot | null;
}

const trendName = (s: StrategySnapshot) => (s.emaFast > s.emaSlow ? 'tăng' : 'giảm');

function buildChecks(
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
      value: `${(((coin.close - coin.emaSlow) / coin.emaSlow) * 100).toFixed(2)}%`,
      ok: long ? coin.close > coin.emaSlow : coin.close < coin.emaSlow,
    },
    {
      label: long ? `RSI dưới ${rsiLimit}` : `RSI trên ${rsiLimit}`,
      value: coin.rsi.toFixed(1),
      ok: long ? coin.rsi < rsiLimit : coin.rsi > rsiLimit,
    },
  ];
  return symbol === AUTO_TRADE_BTC ? checks.slice(1) : checks;
}

function readyNote(
  symbol: string,
  direction: TradeDirection,
  candle: number,
  trades: AutoTrade[],
  now: number,
): string {
  if (trades.some((t) => t.symbol === symbol && t.signalCandle === candle)) {
    return 'Đã vào và đóng lệnh ở nến này';
  }
  if (!canOpen(trades, symbol, direction)) {
    return `Đạt quy tắc, nhưng đã đủ ${C.maxSameDirection} lệnh ${direction}`;
  }
  return now - (candle + HOUR_MS) <= C.entryWindowMs
    ? 'Đạt quy tắc, điện thoại sẽ tự vào lệnh trong ít phút'
    : 'Đạt quy tắc, nhưng đã qua 10 phút đầu giờ. Chờ nến sau';
}

/** Trạng thái đúng như phần tự động sẽ quyết định, kèm điều kiện còn thiếu. */
export function buildAutoRuleRow(
  { symbol, candle, coin, btc }: AutoRuleSnapshot,
  trades: AutoTrade[],
  now: number,
): AutoRuleRow {
  const running = trades.find((t) => t.symbol === symbol && t.status === 'OPEN');
  if (!coin || !btc) {
    return {
      symbol,
      status: running ? 'RUNNING' : 'NO_DATA',
      direction: running?.direction ?? null,
      close: null,
      checks: [],
      note: running ? 'Đang có lệnh AUTO' : 'Chưa lấy được nến mới nhất từ Binance',
    };
  }
  const wanted: TradeDirection = btc.emaFast > btc.emaSlow ? 'LONG' : 'SHORT';
  const row = {
    symbol,
    direction: running?.direction ?? wanted,
    close: coin.close,
    checks: buildChecks(symbol, running?.direction ?? wanted, coin, btc),
  };
  if (running) return { ...row, status: 'RUNNING', note: 'Đang có lệnh AUTO' };
  if (resolveSignal(coin, btc)) {
    return { ...row, status: 'READY', note: readyNote(symbol, wanted, candle, trades, now) };
  }
  if (trendName(coin) !== trendName(btc)) {
    return {
      ...row,
      status: 'NO_TREND',
      direction: null,
      note: `Đứng ngoài: đồng này đang ${trendName(coin)}, BTC đang ${trendName(btc)}`,
    };
  }
  const missing = row.checks.filter((c) => !c.ok).map((c) => c.label);
  return {
    ...row,
    status: 'WAITING',
    note: `Chờ ${missing.join(' và ')} để vào ${wanted}`,
  };
}

export async function loadAutoRuleSnapshots(now: number): Promise<AutoRuleSnapshot[]> {
  const candle = lastClosedCandle(now);
  const load = (symbol: string) => loadSnapshot(symbol, candle).catch(() => null);
  const btc = await load(AUTO_TRADE_BTC);
  return Promise.all(
    AUTO_TRADE_SYMBOLS.map(async (symbol) => ({
      symbol,
      candle,
      btc,
      coin: symbol === AUTO_TRADE_BTC ? btc : await load(symbol),
    })),
  );
}

/** Các cặp đạt quy tắc ở nến vừa đóng, dùng cho thông báo theo phiên. */
export async function loadReadyPairs(
  now: number,
): Promise<Array<{ symbol: string; direction: TradeDirection }>> {
  const ready: Array<{ symbol: string; direction: TradeDirection }> = [];
  for (const { symbol, coin, btc } of await loadAutoRuleSnapshots(now)) {
    const direction = coin && btc ? resolveSignal(coin, btc) : null;
    if (direction) ready.push({ symbol, direction });
  }
  return ready;
}
