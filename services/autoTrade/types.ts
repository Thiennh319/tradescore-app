import type { TradeDirection } from '../../constants/scoring';

export type AutoTradeStatus = 'OPEN' | 'WIN' | 'LOSS';
export type AutoTradeExitReason = 'TP' | 'SL' | 'TIME' | 'TREND' | 'MANUAL';

/** Chỉ báo của một đồng tại nến tạo tín hiệu. */
export interface StrategySnapshot {
  close: number;
  emaFast: number;
  emaSlow: number;
  rsi: number;
  atr: number;
}

export interface AutoTrade {
  id: string;
  /** Phiên bản quy tắc đã tạo lệnh. */
  strategyId: string;
  /** Số liệu quy tắc đã dùng, để kiểm tra lại và tối ưu sau này. */
  inputs: { coin: StrategySnapshot; btc: StrategySnapshot };
  symbol: string;
  direction: TradeDirection;
  /** openTime của nến 1H tạo tín hiệu. */
  signalCandle: number;
  entryTime: number;
  entryPrice: number;
  /** SL hiện tại; với lệnh có `trail` thì chỉ dời theo hướng có lợi. */
  stopLoss: number;
  /** Chỉ có ở lệnh của quy tắc V2 trở về trước. */
  takeProfit?: number;
  /** SL chạy theo giá: khoảng cách và mức giá tốt nhất từ lúc vào lệnh. */
  trail?: { distance: number; bestPrice: number };
  marginUsdt: number;
  leverage: number;
  status: AutoTradeStatus;
  /** Mọi nến đóng trước mốc này đã được kiểm tra SL/TP. */
  checkedUntil: number;
  lastPrice?: number;
  exitTime?: number;
  exitPrice?: number;
  exitReason?: AutoTradeExitReason;
  /** Sau phí và trượt giá giả định. */
  pnlUsdt?: number;
}

export interface AutoTradeState {
  version: 1;
  strategyId: string;
  mode: 'SIMULATION';
  startedAt: number;
  startCapital: number;
  trades: AutoTrade[];
  /** symbol → openTime nến 1H gần nhất đã xét. */
  processed: Record<string, number>;
  /** Số nến 1H bỏ lỡ vì app không chạy lúc nến đóng (tính theo BTC). */
  missedHours: number;
  lastRunAt: number | null;
  lastError: string | null;
}

export interface AutoTradeStats {
  closed: number;
  wins: number;
  losses: number;
  winRate: number | null;
  pnlUsdt: number;
  avgWin: number | null;
  avgLoss: number | null;
  maxDrawdown: number;
}
