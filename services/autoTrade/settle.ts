import { findAutoTrade } from '../../store/useAutoTradeStore';
import { computeTradeCosts, slippedExit } from './exchange';

const round2 = (n: number) => Math.round(n * 100) / 100;

export interface AutoTradeSettlement {
  exitPrice: number;
  pnlUSDT: number;
  pnlPct: number;
}

/**
 * Lãi/lỗ của lệnh AUTO để ghi nhật ký và vốn.
 * Phần tự động đã đóng lệnh thì lấy đúng số đó; còn đang mở nghĩa là người dùng bấm STOP.
 */
export function settleAutoTrade(id: string, price: number): AutoTradeSettlement | null {
  const trade = findAutoTrade(id);
  if (!trade) return null;
  const closed = trade.status !== 'OPEN' && trade.pnlUsdt != null;
  const exitPrice = closed ? (trade.exitPrice ?? price) : slippedExit(trade.direction, price);
  const net = closed ? trade.pnlUsdt! : computeTradeCosts(trade, exitPrice).net;
  return { exitPrice, pnlUSDT: round2(net), pnlPct: round2((net / trade.marginUsdt) * 100) };
}
