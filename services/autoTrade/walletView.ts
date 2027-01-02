import type { AutoRuleId } from './config';
import type { AutoTrade, AutoTradeState, AutoWallet } from './types';
import { allTrades, freeCapital, positionLegs, walletCapital } from './engine';
import { computeTradeCosts, liquidationPrice, quantityOf, roundPrice, slippedExit } from './exchange';

const WEEK_MS = 7 * 86_400_000;

export interface WalletSummary {
  startCapital: number;
  /** Vốn đã chốt, chưa tính lệnh đang mở. */
  capital: number;
  freeCapital: number;
  pnl: number;
  /** Lãi/lỗ các lệnh đóng trong 7 ngày qua. */
  pnl7d: number;
  capital7dAgo: number;
  openCount: number;
  /** Lãi/lỗ sau phí nếu đóng hết các lệnh đang mở ngay bây giờ. */
  openPnl: number;
  /** Tổng ký quỹ của các lệnh đang mở. */
  openMargin: number;
}

/** Lãi/lỗ chưa chốt như Binance hiện trên vị thế: chưa trừ phí, % tính trên ký quỹ. */
export interface OpenPnl {
  usdt: number;
  percent: number;
}

const livePrice = (t: AutoTrade, markBySymbol: Record<string, number>): number =>
  markBySymbol[t.symbol] ?? t.lastPrice ?? t.entryPrice;

/** Gộp các lệnh cùng một vị thế; null nếu không có lệnh nào. */
export function unrealizedPnl(
  trades: readonly AutoTrade[],
  markBySymbol: Record<string, number> = {},
): OpenPnl | null {
  if (trades.length === 0) return null;
  const usdt = trades.reduce((sum, t) => sum + computeTradeCosts(t, livePrice(t, markBySymbol)).gross, 0);
  return { usdt, percent: percentOf(usdt, trades.reduce((sum, t) => sum + t.marginUsdt, 0)) };
}

/** Lãi/lỗ của đồng đang có lệnh trên bảng tín hiệu, kể cả lệnh nhồi. */
export function runningPnl(
  wallet: AutoWallet,
  ruleId: AutoRuleId,
  symbol: string,
  markBySymbol: Record<string, number> = {},
): OpenPnl | null {
  const open = wallet.trades.filter((t) => t.status === 'OPEN' && t.ruleId === ruleId && t.symbol === symbol);
  return unrealizedPnl(open, markBySymbol);
}

export function summarizeWallet(
  wallet: AutoWallet,
  now: number,
  markBySymbol: Record<string, number> = {},
): WalletSummary {
  const capital = walletCapital(wallet);
  const open = wallet.trades.filter((t) => t.status === 'OPEN');
  const pnl7d = wallet.trades
    .filter((t) => t.status !== 'OPEN' && (t.exitTime ?? 0) > now - WEEK_MS)
    .reduce((sum, t) => sum + (t.pnlUsdt ?? 0), 0);
  const openPnl = open.reduce(
    (sum, t) => sum + computeTradeCosts(t, slippedExit(t.direction, livePrice(t, markBySymbol))).net,
    0,
  );
  return {
    startCapital: wallet.startCapital,
    capital,
    freeCapital: freeCapital(wallet),
    pnl: capital - wallet.startCapital,
    pnl7d,
    capital7dAgo: capital - pnl7d,
    openCount: open.length,
    openPnl,
    openMargin: open.reduce((sum, t) => sum + t.marginUsdt, 0),
  };
}

/** Bảng quét chỉ có giá 8 đồng chính; đồng khác lấy giá điện thoại vừa kiểm tra lệnh. */
export function withOpenTradePrices(
  markBySymbol: Record<string, number>,
  state: AutoTradeState | null,
): Record<string, number> {
  const missing = allTrades(state).filter(
    (t) => t.status === 'OPEN' && t.lastPrice != null && markBySymbol[t.symbol] == null,
  );
  if (missing.length === 0) return markBySymbol;
  return { ...markBySymbol, ...Object.fromEntries(missing.map((t) => [t.symbol, t.lastPrice!])) };
}

/** Một vị thế như Binance sẽ hiện: lệnh cùng đồng, cùng chiều gộp làm một. */
export interface WalletPosition extends Pick<AutoTrade, 'symbol' | 'direction'> {
  quantity: number;
  entryPrice: number;
  liquidationPrice: number;
  orderCount: number;
  pnl: OpenPnl;
}

export function walletPositions(
  { trades }: AutoWallet,
  markBySymbol: Record<string, number> = {},
): WalletPosition[] {
  const firstLegs = trades.filter((t) => t.status === 'OPEN' && positionLegs(trades, t)[0] === t);
  return firstLegs.map((t) => {
    const legs = positionLegs(trades, t);
    const price = (value: number) => (t.tickSize ? roundPrice(value, t.tickSize) : value);
    return {
      symbol: t.symbol,
      direction: t.direction,
      quantity: legs.reduce((sum, leg) => sum + quantityOf(leg), 0),
      entryPrice: price(t.positionEntry ?? t.entryPrice),
      liquidationPrice: price(liquidationPrice(t)),
      orderCount: legs.length,
      pnl: unrealizedPnl(legs, markBySymbol)!,
    };
  });
}

export const percentOf = (value: number, base: number): number => (base > 0 ? (value / base) * 100 : 0);
