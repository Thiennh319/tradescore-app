/**
 * Cách Binance USDⓈ-M Futures tính tiền một lệnh: phí, chênh lệch mua/bán, funding,
 * cỡ lệnh tối thiểu và thanh lý. Tài khoản giả định: VIP 0, không giảm phí bằng BNB,
 * ký quỹ cô lập (isolated), mọi lệnh đều là lệnh thị trường.
 */
import type { TradeDirection } from '../../constants/scoring';
import type { ExchangeFilters, FundingRateRecord } from '../binanceApi';
import { HOUR_MS } from './config';
import type { AutoTrade, FundingEvent } from './types';

/** Taker VIP 0; phí tính trên giá trị khớp của từng chiều. */
export const TAKER_FEE_RATE = 0.0005;
/** Trượt giá giả định khi không có giá mua/bán lúc khớp (dò lại theo nến, STOP tay). */
export const ASSUMED_SLIPPAGE = 0.0002;
/**
 * Tỷ lệ ký quỹ duy trì bậc 1 của Binance (đọc ngày 25/12/2026), dùng cho vị thế dưới 10.000 USDT.
 * Phí thanh lý của sàn (1,25% đến 1,5%) lớn hơn các mức này, nên bị thanh lý là mất hết ký quỹ.
 */
export const MAINTENANCE_MARGIN_RATE: Record<string, number> = {
  AVAXUSDT: 0.005,
  BNBUSDT: 0.005,
  BTCUSDT: 0.004,
  ETHUSDT: 0.004,
  LINKUSDT: 0.005,
  NEARUSDT: 0.01,
  SOLUSDT: 0.005,
  XRPUSDT: 0.005,
};
const DEFAULT_MAINTENANCE_MARGIN_RATE = 0.01;

/** Bản dự phòng khi không tải được exchangeInfo (lấy từ Binance ngày 25/12/2026). */
export const FALLBACK_FILTERS: Record<string, ExchangeFilters> = {
  AVAXUSDT: { tickSize: 0.001, stepSize: 1, minQty: 1, minNotional: 5 },
  BNBUSDT: { tickSize: 0.01, stepSize: 0.01, minQty: 0.01, minNotional: 5 },
  BTCUSDT: { tickSize: 0.1, stepSize: 0.001, minQty: 0.001, minNotional: 50 },
  ETHUSDT: { tickSize: 0.01, stepSize: 0.001, minQty: 0.001, minNotional: 20 },
  LINKUSDT: { tickSize: 0.001, stepSize: 0.01, minQty: 0.01, minNotional: 20 },
  NEARUSDT: { tickSize: 0.001, stepSize: 1, minQty: 1, minNotional: 5 },
  SOLUSDT: { tickSize: 0.01, stepSize: 0.01, minQty: 0.01, minNotional: 5 },
  XRPUSDT: { tickSize: 0.0001, stepSize: 0.1, minQty: 0.1, minNotional: 5 },
};

export const sign = (d: TradeDirection): 1 | -1 => (d === 'LONG' ? 1 : -1);

export const quantityOf = (t: AutoTrade): number => (t.marginUsdt * t.leverage) / t.entryPrice;

/** Làm tròn theo bước của sàn, bỏ sai số số thực (0.1 + 0.2). */
function toStep(value: number, step: number, round: (n: number) => number): number {
  return Number((round(value / step + (round === Math.floor ? 1e-9 : 0)) * step).toFixed(10));
}

export const roundPrice = (price: number, tick: number): number => toStep(price, tick, Math.round);

/** Số lượng sàn chấp nhận; null nếu lệnh nhỏ hơn mức tối thiểu và sẽ bị Binance từ chối. */
export function orderQuantity(notional: number, price: number, f: ExchangeFilters): number | null {
  const qty = toStep(notional / price, f.stepSize, Math.floor);
  return qty >= f.minQty && qty * price >= f.minNotional ? qty : null;
}

/** Số lượng nhỏ nhất sàn nhận ở giá này. */
export function smallestQuantity(price: number, f: ExchangeFilters): number {
  return Math.max(f.minQty, toStep(f.minNotional / price, f.stepSize, Math.ceil));
}

/** Khớp thị trường khi đóng lệnh mà không biết giá mua/bán: xấu hơn giá tham chiếu một chút. */
export function slippedExit(direction: TradeDirection, price: number): number {
  return price * (1 - sign(direction) * ASSUMED_SLIPPAGE);
}

type PositionTerms = Pick<AutoTrade, 'symbol' | 'direction' | 'entryPrice' | 'positionEntry' | 'leverage'>;

/** Giá mà tại đó vị thế mất đúng bằng ký quỹ của nó. */
const bankruptcyPrice = (t: PositionTerms): number =>
  (t.positionEntry ?? t.entryPrice) * (1 - sign(t.direction) / t.leverage);

/** Hai lệnh đã gộp thành một vị thế thì có chung một giá thanh lý. */
export function liquidationPrice(t: PositionTerms): number {
  const rate = MAINTENANCE_MARGIN_RATE[t.symbol] ?? DEFAULT_MAINTENANCE_MARGIN_RATE;
  return bankruptcyPrice(t) / (1 - sign(t.direction) * rate);
}

export interface TradeCosts {
  gross: number;
  entryFee: number;
  exitFee: number;
  /** Dương là được nhận, âm là phải trả. */
  funding: number;
  net: number;
}

export function computeTradeCosts(trade: AutoTrade, exitPrice: number): TradeCosts {
  const qty = quantityOf(trade);
  const gross = sign(trade.direction) * qty * (exitPrice - trade.entryPrice);
  const entryFee = qty * trade.entryPrice * TAKER_FEE_RATE;
  const exitFee = qty * exitPrice * TAKER_FEE_RATE;
  const funding = (trade.funding ?? []).reduce((sum, f) => sum + f.amount, 0);
  return { gross, entryFee, exitFee, funding, net: gross - entryFee - exitFee + funding };
}

/** Bị thanh lý: vị thế mất toàn bộ ký quỹ, phần dư sau thanh lý sàn thu làm phí. */
export function liquidationCosts(trade: AutoTrade): TradeCosts {
  const { gross, entryFee, funding } = computeTradeCosts(trade, bankruptcyPrice(trade));
  return { gross, entryFee, exitFee: 0, funding, net: gross - entryFee + funding };
}

/**
 * Funding của mọi kỳ thanh toán trong lúc giữ lệnh: số lượng × giá mark × tỷ lệ.
 * Tỷ lệ dương thì LONG trả SHORT, âm thì ngược lại.
 * `complete` = false khi kỳ vừa qua chưa có trong dữ liệu; kỳ đó tạm tính theo tỷ lệ trước đó.
 */
export function fundingEvents(
  trade: AutoTrade,
  records: readonly FundingRateRecord[],
  until: number,
): { events: FundingEvent[]; complete: boolean } {
  const sorted = [...records].sort((a, b) => a.fundingTime - b.fundingTime);
  const last = sorted[sorted.length - 1];
  const prev = sorted[sorted.length - 2];
  if (!last || !prev) return { events: trade.funding ?? [], complete: false };
  const qty = quantityOf(trade);
  const amount = (rate: number, mark: number) => -sign(trade.direction) * qty * mark * rate;
  const event = (r: FundingRateRecord): FundingEvent => ({
    time: r.fundingTime,
    rate: r.fundingRate,
    amount: amount(r.fundingRate, r.markPrice > 0 ? r.markPrice : trade.entryPrice),
  });
  const during = (time: number) => time > trade.entryTime && time <= until;
  // Lệnh giữ nhiều tuần: các kỳ cũ hơn dữ liệu vừa tải thì giữ như đã ghi.
  const older = (trade.funding ?? []).filter((f) => f.time < sorted[0]!.fundingTime - HOUR_MS / 2);
  const events = [...older, ...sorted.filter((r) => during(r.fundingTime)).map(event)];

  // fundingTime lệch vài mili giây so với giờ tròn.
  const hour = (ms: number) => Math.round(ms / HOUR_MS) * HOUR_MS;
  const interval = Math.max(HOUR_MS, hour(last.fundingTime) - hour(prev.fundingTime));
  let complete = true;
  for (let t = hour(last.fundingTime) + interval; t <= until; t += interval) {
    complete = false;
    if (during(t)) {
      events.push(event({ ...last, fundingTime: t, markPrice: trade.lastPrice ?? trade.entryPrice }));
    }
  }
  return { events, complete };
}
