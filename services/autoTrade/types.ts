import type { TradeDirection } from '../../constants/scoring';
import type { AutoRuleId, AutoWalletId } from './config';

export type AutoTradeStatus = 'OPEN' | 'WIN' | 'LOSS';
export type AutoTradeExitReason = 'SL' | 'TP' | 'TIME' | 'TREND' | 'MANUAL' | 'LIQ' | 'REBALANCE';

/** Chỉ báo của một đồng tại nến tạo tín hiệu. */
export interface StrategySnapshot {
  close: number;
  emaFast: number;
  emaSlow: number;
  rsi: number;
  atr: number;
  /** Quãng đi được / tổng quãng dao động trong 7 ngày: gần 0 là đi ngang, gần 1 là đi thẳng. */
  move7d: number;
}

/** Chỉ báo khung 4H của quy tắc xu hướng. */
export interface TrendSnapshot {
  close: number;
  emaFast: number;
  emaSlow: number;
  /** ATR ngày tại ngày UTC đã khép gần nhất. */
  dailyAtr: number;
}

/** Cú rơi mạnh mà quy tắc bắt đáy vừa thấy quay đầu. */
export interface BounceSnapshot {
  close: number;
  /** openTime của nến mà cú giảm so với BTC đạt ngưỡng. */
  triggerCandle: number;
  /** Mức giảm so với BTC tại nến đó, số âm. */
  drop: number;
  /** Giá cao nhất trước cú giảm và giá thấp nhất tới lúc quay đầu. */
  top: number;
  bottom: number;
}

/** Vì sao một đồng nằm trong danh sách tuần của quy tắc mua chủ động. */
export interface FlowSnapshot {
  close: number;
  /** Phần giá trị giao dịch 7 ngày do người mua chủ động khớp: 0,5 là cân bằng. */
  buyShare: number;
  /** Cùng tỷ lệ đó, tính trên từng khung ngày của quy tắc (ngắn trước). */
  buyShares: number[];
  /** Giá thay đổi trong tuần vừa qua; 0.1 là tăng 10%. */
  recentChange: number;
  /** Độ lệch chuẩn lãi/lỗ mỗi ngày trong 30 ngày. */
  volatility: number;
  /** Giá trị giao dịch mỗi ngày (trung vị 30 ngày), USDT. */
  dailyVolume: number;
}

export type AutoTradeInputs =
  | { coin: StrategySnapshot; btc: StrategySnapshot }
  | { trend: TrendSnapshot }
  | { bounce: BounceSnapshot }
  | { flow: FlowSnapshot };

/** Một kỳ thanh toán funding trong lúc giữ lệnh; amount dương là được nhận. */
export interface FundingEvent {
  time: number;
  rate: number;
  amount: number;
}

export interface AutoTrade {
  id: string;
  walletId: AutoWalletId;
  ruleId: AutoRuleId;
  /** Phiên bản quy tắc đã tạo lệnh. */
  strategyId: string;
  /** Số liệu quy tắc đã dùng, để kiểm tra lại và tối ưu sau này. */
  inputs: AutoTradeInputs;
  symbol: string;
  direction: TradeDirection;
  /** Lệnh nhồi: mã của lệnh đầu mà nó thêm vào. */
  addedTo?: string;
  /** openTime của nến tạo tín hiệu. */
  signalCandle: number;
  entryTime: number;
  /** Giá khớp thật: giá bán (LONG) hoặc giá mua (SHORT) tốt nhất lúc vào. */
  entryPrice: number;
  /**
   * Giá vào trung bình của vị thế trên sàn, khi hai lệnh cùng đồng, cùng chiều gộp làm một.
   * Không có nghĩa là lệnh đứng riêng, giá vào của vị thế chính là `entryPrice`.
   */
  positionEntry?: number;
  /** SL hiện tại; với lệnh có `trail` thì chỉ dời theo hướng có lợi. */
  stopLoss: number;
  /** Giá chốt lời đặt sẵn; không có là quy tắc không dùng TP. */
  takeProfit?: number;
  /** Hết thời gian này thì đóng; không có là giữ tới khi đổi xu hướng. */
  maxHoldMs?: number;
  /** SL chạy theo giá: khoảng cách và mức giá tốt nhất từ lúc vào lệnh. */
  trail?: { distance: number; bestPrice: number };
  /** Bước giá của sàn, để làm tròn SL. */
  tickSize?: number;
  marginUsdt: number;
  leverage: number;
  status: AutoTradeStatus;
  /** Mọi nến đóng trước mốc này đã được kiểm tra SL. */
  checkedUntil: number;
  lastPrice?: number;
  exitTime?: number;
  exitPrice?: number;
  exitReason?: AutoTradeExitReason;
  funding?: FundingEvent[];
  /** Mọi kỳ funding trước mốc này đã được ghi. */
  fundingCheckedUntil?: number;
  /** Phí hai chiều đã trả, có khi lệnh đóng. */
  feeUsdt?: number;
  /** Sau phí và funding. */
  pnlUsdt?: number;
}

/** Một ví giả lập. Vốn hiện tại = vốn ban đầu + lãi/lỗ các lệnh đã đóng. */
export interface AutoWallet {
  startCapital: number;
  trades: AutoTrade[];
  /** slotKey → openTime nến tín hiệu gần nhất đã xét. */
  processed: Record<string, number>;
  /** slotKey → chiều vừa bị dừng; chỉ vào lại khi xu hướng 4H của đồng đó đổi chiều. */
  blocked: Record<string, TradeDirection>;
}

export interface AutoTradeState {
  version: 2;
  mode: 'SIMULATION';
  startedAt: number;
  wallets: Record<AutoWalletId, AutoWallet>;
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
