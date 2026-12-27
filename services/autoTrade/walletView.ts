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
  const openPnl = open.reduce((sum, t) => {
    const price = markBySymbol[t.symbol] ?? t.lastPrice ?? t.entryPrice;
    return sum + computeTradeCosts(t, slippedExit(t.direction, price)).net;
  }, 0);
  return {
    startCapital: wallet.startCapital,
    capital,
    freeCapital: freeCapital(wallet),
    pnl: capital - wallet.startCapital,
    pnl7d,
    capital7dAgo: capital - pnl7d,
    openCount: open.length,
    openPnl,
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
}

export function walletPositions({ trades }: AutoWallet): WalletPosition[] {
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
    };
  });
}

export const percentOf = (value: number, base: number): number => (base > 0 ? (value / base) * 100 : 0);
