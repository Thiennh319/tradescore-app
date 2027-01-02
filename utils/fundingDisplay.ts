import { COLORS } from '../constants/scoring';
import type { AutoTrade } from '../services/autoTrade/types';
import { formatSignedUsdt } from './positionPnl';

export interface FundingDisplay {
  amount: string;
  /** Đã trả hay đã nhận, qua mấy kỳ; rỗng khi không phải lệnh AUTO. */
  note: string;
  color: string;
}

/** Funding cộng dồn từ lúc vào lệnh; số dương là được nhận. */
export function describeFunding(trade: Pick<AutoTrade, 'funding'> | undefined): FundingDisplay {
  if (!trade) return { amount: '—', note: '', color: COLORS.textMuted };
  const events = trade.funding ?? [];
  if (events.length === 0) return { amount: 'Chưa tới kỳ', note: '', color: COLORS.textMuted };
  const total = events.reduce((sum, f) => sum + f.amount, 0);
  return {
    amount: formatSignedUsdt(total, 4),
    note: `${total >= 0 ? 'đã nhận' : 'đã trả'}, ${events.length} kỳ`,
    color: total >= 0 ? COLORS.bullish : COLORS.bearish,
  };
}
