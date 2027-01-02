import type { AccountHistoryPoint, AiTradeJournalEntry, TradeExitReason } from '../../constants/aiJournal';
import { useAutoTradeStore } from '../../store/useAutoTradeStore';
import { useTradeStore } from '../../store/useTradeStore';
import {
  buildMarketSnapshot,
  buildPlanSnapshot,
  buildScoringSnapshot,
  newAiJournalEntry,
  rebuildAccountHistoryFromJournal,
} from '../journalService';
import { getMarketContext } from '../marketContextCache';
import { AUTO_RULES, AUTO_WALLET_IDS, AUTO_TRADE_CONFIG as C, HOUR_MS, type AutoWalletId } from './config';
import { allTrades, blockStopped, createWallet, isBreakEvenStop, isTrailedStop, signalClose, walletCapital } from './engine';
import { computeTradeCosts } from './exchange';
import { TREND_4H_EXIT_REASON, TREND_STOP_REASON } from './trendStop';
import { emaGapAtr } from './strategy';
import type { AutoTrade, AutoTradeState, AutoWallet, TrendSnapshot } from './types';

/** Lý do riêng của phần tự động; SL chưa dời và STOP tay dùng nhãn sẵn có của nhật ký. */
function closeReason(trade: AutoTrade): string | undefined {
  if (trade.exitReason === 'TIME') return `Tự động: hết ${(trade.maxHoldMs ?? 0) / HOUR_MS} giờ`;
  if (trade.exitReason === 'TP') return 'Tự động: chạm TP';
  if (trade.exitReason === 'LIQ') return 'Tự động: bị thanh lý, mất hết ký quỹ của lệnh';
  if (trade.exitReason === 'REBALANCE') return 'Tự động: không còn trong danh sách tuần mới';
  if (trade.exitReason === 'TREND') {
    return AUTO_RULES[trade.ruleId].kind === 'TREND_4H' ? TREND_4H_EXIT_REASON : TREND_STOP_REASON;
  }
  if (trade.exitReason === 'SL' && isBreakEvenStop(trade)) return 'Tự động: chạm SL đã dời về hòa vốn';
  if (trade.exitReason === 'SL' && isTrailedStop(trade)) return 'Tự động: giá quay đầu, chạm SL chạy theo giá';
  return undefined;
}

function journalExitReason({ exitReason }: AutoTrade): TradeExitReason {
  if (exitReason === 'TP') return 'TP1_HIT';
  return exitReason === 'SL' || exitReason === 'LIQ' ? 'SL_HIT' : 'MANUAL_CLOSE';
}

function openReason(trade: AutoTrade): string {
  const long = trade.direction === 'LONG';
  const side = long ? 'tăng' : 'giảm';
  if ('bounce' in trade.inputs) {
    const { drop } = trade.inputs.bounce;
    return `Tự động: giảm hơn BTC ${(-drop * 100).toFixed(1)}% trong 30 phút rồi quay đầu (${trade.strategyId})`;
  }
  if ('flow' in trade.inputs) {
    const share = (trade.inputs.flow.buyShare * 100).toFixed(1);
    return `Tự động: phần mua chủ động 7 ngày là ${share}%, thuộc nhóm ${long ? 'cao' : 'thấp'} nhất (${trade.strategyId})`;
  }
  if (trade.addedTo) {
    return `Tự động: nhồi thêm vì xu hướng ${side} khung 4 giờ đã rõ, EMA50 và EMA200 cách nhau ${emaGapAtr((trade.inputs as { trend: TrendSnapshot }).trend).toFixed(2)} ATR ngày (${trade.strategyId})`;
  }
  if (!('coin' in trade.inputs)) {
    return `Tự động: EMA50 ${long ? 'trên' : 'dưới'} EMA200 khung 4 giờ, xu hướng ${side} (${trade.strategyId})`;
  }
  const { coin, btc } = trade.inputs;
  const rule = AUTO_RULES[trade.ruleId];
  const move =
    rule.kind === 'PULLBACK' && rule.minBtcMove != null
      ? `, BTC 7 ngày đi rõ hướng ${btc.move7d.toFixed(2)} > ${rule.minBtcMove}`
      : '';
  return `Tự động: thuận xu hướng ${side} cùng BTC, RSI ${coin.rsi.toFixed(0)} ${long ? '<' : '>'} ${long ? C.rsiPullback : 100 - C.rsiPullback}${move} (${trade.strategyId})`;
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
      priceAtAnalysis: signalClose(trade.inputs),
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

/** Người dùng bấm STOP trong bảng: nhật ký là nơi quyết định, lệnh trong ví đóng theo. */
export function applyManualStops(
  state: AutoTradeState,
  journal: readonly AiTradeJournalEntry[],
): AutoTradeState {
  const closed = new Map(
    journal
      .filter((e) => e.strategySource === 'AUTO' && e.outcome.status !== 'OPEN')
      .map((e) => [e.id, e.outcome]),
  );
  const stop = (trade: AutoTrade): AutoTrade => {
    const outcome = trade.status === 'OPEN' ? closed.get(trade.id) : undefined;
    if (!outcome) return trade;
    const pnlUsdt = outcome.pnlUSDT ?? 0;
    const { entryFee, exitFee } = computeTradeCosts(trade, outcome.exitPrice ?? trade.entryPrice);
    return {
      ...trade,
      status: pnlUsdt > 0 ? 'WIN' : 'LOSS',
      exitReason: 'MANUAL',
      exitPrice: outcome.exitPrice,
      exitTime: outcome.exitTimestamp,
      feeUsdt: entryFee + exitFee,
      pnlUsdt,
    };
  };
  const wallets = { ...state.wallets };
  for (const id of AUTO_WALLET_IDS) {
    const wallet = wallets[id];
    const trades = wallet.trades.map(stop);
    const stopped = trades.filter((t, i) => t !== wallet.trades[i]);
    if (stopped.length > 0) wallets[id] = blockStopped({ ...wallet, trades }, stopped);
  }
  return { ...state, wallets };
}

/** Vốn của ví lúc vào lệnh: chỉ tính các lệnh đã đóng trước đó. */
function capitalAtEntry(wallet: AutoWallet, trade: AutoTrade): number {
  const before = wallet.trades.filter((t) => t.exitTime != null && t.exitTime <= trade.entryTime);
  return walletCapital({ ...wallet, trades: before });
}

/** Ghi lệnh mới mở / vừa đóng vào nhật ký; chạy lại bao nhiêu lần cũng cho cùng kết quả. */
export async function syncTradesToJournal(state: AutoTradeState): Promise<void> {
  const byId = new Map(
    useTradeStore.getState().aiTradeJournal.map((e) => [e.id, e.outcome.status]),
  );
  for (const trade of allTrades(state)) {
    const store = useTradeStore.getState();
    const status = byId.get(trade.id);
    if (status == null) {
      const capital = capitalAtEntry(state.wallets[trade.walletId], trade);
      await store.addAutoTradeEntry(toJournalEntry(trade, capital));
    }
    if (trade.status !== 'OPEN' && (status == null || status === 'OPEN')) {
      await store.closeTradeEntry(trade.id, {
        exitPrice: trade.exitPrice ?? trade.entryPrice,
        exitTimestamp: trade.exitTime,
        exitReason: journalExitReason(trade),
        closeReason: closeReason(trade),
      });
    }
  }
}

/** Diễn biến vốn của một ví, tính từ các lệnh của ví đó trong nhật ký. */
export function accountHistoryOfWallet(
  walletId: AutoWalletId,
  entries: AiTradeJournalEntry[],
): AccountHistoryPoint[] {
  const wallet = useAutoTradeStore.getState().state?.wallets[walletId];
  return rebuildAccountHistoryFromJournal(
    entries.filter((e) => e.strategySource === 'AUTO'),
    walletCapital(wallet ?? createWallet()),
  );
}
