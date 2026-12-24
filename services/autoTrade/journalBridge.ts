import type { AiTradeJournalEntry } from '../../constants/aiJournal';
import { useTradeStore } from '../../store/useTradeStore';
import {
  buildMarketSnapshot,
  buildPlanSnapshot,
  buildScoringSnapshot,
  newAiJournalEntry,
} from '../journalService';
import { getMarketContext } from '../marketContextCache';
import { AUTO_TRADE_CONFIG as C } from './config';
import { isTrailedStop } from './engine';
import { TREND_STOP_REASON } from './trendStop';
import type { AutoTrade } from './types';

/** Lý do riêng của phần tự động; SL ban đầu, TP và STOP tay dùng nhãn sẵn có của nhật ký. */
function closeReason(trade: AutoTrade): string | undefined {
  if (trade.exitReason === 'TIME') return `Tự động: hết ${C.maxHoldMs / 3_600_000} giờ`;
  if (trade.exitReason === 'TREND') return TREND_STOP_REASON;
  if (trade.exitReason === 'SL' && isTrailedStop(trade)) return 'Tự động: giá quay đầu, chạm SL chạy theo giá';
  return undefined;
}

function openReason(trade: AutoTrade): string {
  const long = trade.direction === 'LONG';
  return `Tự động: thuận xu hướng ${long ? 'tăng' : 'giảm'} cùng BTC, RSI ${trade.inputs.coin.rsi.toFixed(0)} ${long ? '<' : '>'} ${long ? C.rsiPullback : 100 - C.rsiPullback} (${trade.strategyId})`;
}

export function toJournalEntry(trade: AutoTrade, accountSize: number): AiTradeJournalEntry {
  const reason = openReason(trade);
  return newAiJournalEntry({
    id: trade.id,
    timestamp: trade.entryTime,
    symbol: trade.symbol,
    accountSizeAtEntry: accountSize,
    market: buildMarketSnapshot({
      entryPrice: trade.entryPrice,
      priceAtAnalysis: trade.inputs.coin.close,
      now: new Date(trade.entryTime),
      ...getMarketContext(trade.symbol),
    }),
    scoring: buildScoringSnapshot({
      totalScore: 0,
      direction: trade.direction,
      layers: [],
      mandatoryViolations: [],
      decision: trade.strategyId,
      recommendationLabel: 'Tự động',
    }),
    plan: {
      ...buildPlanSnapshot({
        tradePlan: null,
        entryPrice: trade.entryPrice,
        stopLoss: trade.stopLoss,
        takeProfit1: trade.takeProfit,
        sizeActual: trade.marginUsdt,
      }),
      openReason: reason,
    },
    strategySource: 'AUTO',
  });
}

/** Người dùng bấm STOP trong bảng: nhật ký là nơi quyết định, lệnh ở đây đóng theo. */
export function applyManualStops(
  trades: AutoTrade[],
  journal: readonly AiTradeJournalEntry[],
): AutoTrade[] {
  const closed = new Map(
    journal
      .filter((e) => e.strategySource === 'AUTO' && e.outcome.status !== 'OPEN')
      .map((e) => [e.id, e.outcome]),
  );
  return trades.map((trade) => {
    const outcome = trade.status === 'OPEN' ? closed.get(trade.id) : undefined;
    if (!outcome) return trade;
    const pnlUsdt = outcome.pnlUSDT ?? 0;
    return {
      ...trade,
      status: pnlUsdt > 0 ? 'WIN' : 'LOSS',
      exitReason: 'MANUAL',
      exitPrice: outcome.exitPrice,
      exitTime: outcome.exitTimestamp,
      pnlUsdt,
    };
  });
}

/** Ghi lệnh mới mở / vừa đóng vào nhật ký; chạy lại bao nhiêu lần cũng cho cùng kết quả. */
export async function syncTradesToJournal(trades: readonly AutoTrade[]): Promise<void> {
  const byId = new Map(
    useTradeStore.getState().aiTradeJournal.map((e) => [e.id, e.outcome.status]),
  );
  for (const trade of trades) {
    const store = useTradeStore.getState();
    const status = byId.get(trade.id);
    if (status == null) {
      await store.addAutoTradeEntry(toJournalEntry(trade, store.settings.accountSize));
    }
    if (trade.status !== 'OPEN' && (status == null || status === 'OPEN')) {
      await store.closeTradeEntry(trade.id, {
        exitPrice: trade.exitPrice ?? trade.entryPrice,
        exitTimestamp: trade.exitTime,
        exitReason:
          trade.exitReason === 'TP' ? 'TP1_HIT' : trade.exitReason === 'SL' ? 'SL_HIT' : 'MANUAL_CLOSE',
        closeReason: closeReason(trade),
      });
    }
  }
}
