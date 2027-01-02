import type { TradeDirection } from '../../constants/scoring';
import { fetchCoinPerpetuals, fetchDailyKlines, type ExchangeFilters, type Kline } from '../binanceApi';
import { DAY_MS, type TakerFlowRule } from './config';
import type { FlowSnapshot } from './types';

const WEEK_MS = 7 * DAY_MS;
/** Ngày 05/01/1970 là thứ Hai. */
const FIRST_MONDAY = 4 * DAY_MS;

/** Đồng neo giá hoặc đi theo vàng: không phải tiền mã hóa tự do. */
const PEGGED = new Set(['USDCUSDT', 'FDUSDUSDT', 'USDEUSDT', 'TUSDUSDT', 'USD1USDT', 'PAXGUSDT', 'XAUTUSDT']);

/** Một vài đồng lỗi thì bỏ qua; nhiều hơn mức này thì danh sách không còn tin được. */
const MAX_FAILED_SHARE = 0.02;
const WORKERS = 5;

/** 00:00 UTC thứ Hai gần nhất, tức 7 giờ sáng giờ Việt Nam. */
export const weekStart = (now: number): number =>
  Math.floor((now - FIRST_MONDAY) / WEEK_MS) * WEEK_MS + FIRST_MONDAY;

export interface FlowCoin {
  symbol: string;
  flow: FlowSnapshot;
}

export interface FlowPick extends FlowCoin {
  direction: TradeDirection;
  /** Phần tiền của đồng này trong nhóm cùng chiều; đồng dao động mạnh được ít hơn. */
  share: number;
}

const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function deviation(values: number[]): number {
  const mean = sum(values) / values.length;
  return Math.sqrt(sum(values.map((v) => (v - mean) ** 2)) / (values.length - 1));
}

/** Số liệu của một đồng tới hết ngày `candle`; null nếu đồng quá mới hoặc thiếu ngày đó. */
export function computeFlow(daily: Kline[], candle: number, rule: TakerFlowRule): FlowSnapshot | null {
  const days = daily.filter((k) => k.openTime <= candle);
  const last = days[days.length - 1];
  if (last?.openTime !== candle || days.length < rule.minListedDays) return null;
  const buyShares = rule.flowDays.map((n) => {
    const window = days.slice(-n);
    return sum(window.map((k) => k.takerBuyQuoteVolume ?? NaN)) / sum(window.map((k) => k.quoteVolume));
  });
  const closes = days.slice(-rule.volatilityDays - 1).map((k) => k.close);
  return {
    close: last.close,
    buyShare: buyShares[0]!,
    buyShares,
    recentChange: last.close / days[days.length - 1 - rule.chaseDays]!.close - 1,
    volatility: deviation(closes.slice(1).map((close, i) => close / closes[i]! - 1)),
    dailyVolume: median(days.slice(-rule.volumeDays).map((k) => k.quoteVolume)),
  };
}

/** Các đồng giao dịch nhiều nhất, đủ lâu và có dao động. */
export function topCoins(coins: FlowCoin[], rule: TakerFlowRule): FlowCoin[] {
  return coins
    .filter(
      ({ flow }) =>
        flow.buyShares.every(Number.isFinite) &&
        flow.dailyVolume >= rule.minDailyVolume &&
        flow.volatility > rule.minVolatility,
    )
    .sort((a, b) => b.flow.dailyVolume - a.flow.dailyVolume)
    .slice(0, rule.topCoins);
}

/** Hạng từ thấp lên cao, bằng nhau thì chia đều hạng. */
function ranks(values: number[]): number[] {
  return values.map((v) => {
    const below = values.filter((x) => x < v).length;
    const equal = values.filter((x) => x === v).length;
    return below + (equal + 1) / 2;
  });
}

/**
 * Điểm mua chủ động: cộng hạng của đồng trong từng khung ngày, trừ đi mức giữa.
 * Dương là được mua chủ động nhiều hơn số đông ở cả ngắn lẫn dài hạn, không chỉ nổi lên một tuần.
 */
export function flowScores(coins: FlowCoin[], rule: TakerFlowRule): number[] {
  const perWindow = rule.flowDays.map((_, i) => ranks(coins.map(({ flow }) => flow.buyShares[i]!)));
  const scores = coins.map((_, c) => sum(perWindow.map((r) => r[c]!)));
  const middle = median(scores);
  return scores.map((s) => s - middle);
}

/**
 * Danh sách mua và bán khống của tuần. Bỏ đồng có lệnh tối thiểu lớn hơn cỡ lệnh trung bình.
 * Tránh đuổi giá: bỏ đồng vừa tăng sốc khỏi nhóm mua, vừa giảm sốc khỏi nhóm bán, lấy đồng kế tiếp.
 * Rỗng nếu không đủ đồng cho cả hai chiều.
 */
export function pickFlow(
  coins: FlowCoin[],
  filters: Record<string, ExchangeFilters>,
  averageOrder: number,
  rule: TakerFlowRule,
): FlowPick[] {
  const eligible = topCoins(coins, rule).filter(
    ({ symbol }) => (filters[symbol]?.minNotional ?? Infinity) <= averageOrder,
  );
  if (eligible.length < 2 * rule.perSide) return [];
  const scores = flowScores(eligible, rule);
  const side = (direction: TradeDirection): FlowPick[] => {
    const s = direction === 'LONG' ? 1 : -1;
    const group = eligible
      .map((coin, i) => ({ coin, score: scores[i]! * s }))
      .filter(({ coin, score }) => score > 0 && coin.flow.recentChange * s <= rule.maxChase)
      .sort((a, b) => b.score - a.score)
      .slice(0, rule.perSide)
      .map(({ coin }) => coin);
    const weights = group.map(({ flow }) => 1 / Math.max(flow.volatility, rule.volatilityFloor));
    // Thiếu đồng thì để trống phần tiền đó, không dồn vào các đồng còn lại.
    const filled = group.length / rule.perSide;
    return group.map((coin, i) => ({ ...coin, direction, share: (weights[i]! / sum(weights)) * filled }));
  };
  return [...side('LONG'), ...side('SHORT')];
}

export interface FlowMarket {
  coins: FlowCoin[];
  /** Quy định cỡ lệnh của mọi đồng đang giao dịch; đồng đã bị gỡ thì không có ở đây. */
  filters: Record<string, ExchangeFilters>;
}

let scan: { candle: number; filters: Record<string, ExchangeFilters>; flows: Map<string, FlowSnapshot | null> } | null =
  null;

/** Quét cả sàn một lần cho mỗi tuần; đứt mạng giữa chừng thì lượt sau chỉ tải phần còn thiếu. */
export async function loadFlowMarket(rule: TakerFlowRule, candle: number): Promise<FlowMarket> {
  if (scan?.candle !== candle) scan = { candle, filters: await fetchCoinPerpetuals(), flows: new Map() };
  const { filters, flows } = scan;
  const symbols = Object.keys(filters).filter((s) => !PEGGED.has(s));
  const queue = symbols.filter((s) => !flows.has(s));
  const worker = async () => {
    for (let symbol = queue.pop(); symbol; symbol = queue.pop()) {
      try {
        // Thêm một nến cho ngày đang chạy và một nến cho ngày vừa qua nếu đổi danh sách trễ.
        const daily = await fetchDailyKlines(symbol, rule.minListedDays + 2);
        flows.set(symbol, computeFlow(daily, candle, rule));
      } catch (e) {
        console.warn('[autoTrade] nến ngày', symbol, e);
      }
    }
  };
  await Promise.all(Array.from({ length: WORKERS }, worker));
  const failed = symbols.filter((s) => !flows.has(s)).length;
  if (symbols.length === 0 || failed > symbols.length * MAX_FAILED_SHARE) {
    throw new Error(`chưa tải đủ nến ngày (thiếu ${failed}/${symbols.length} đồng)`);
  }
  const coins = symbols.flatMap((symbol) => {
    const flow = flows.get(symbol);
    return flow ? [{ symbol, flow }] : [];
  });
  return { coins, filters };
}

export function clearFlowCache(): void {
  scan = null;
}
