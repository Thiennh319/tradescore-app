import { useEffect, useMemo, useState } from 'react';
import type { AiTradeJournalEntry } from '../constants/aiJournal';
import type { ScorerVersion } from '../constants/scoring';
import type { SignalRow } from './useSignalBoard';
import type { SignalRowV41 } from '../services/v41/scanV41';
import { useJournalMarkPrices } from './useJournalMarkPrices';
import { useLiveMarks } from './useLivePrices';
import { getScanMarkGeneration, subscribeScanMarkPricesUpdated } from './scanMarkPriceBus';
import type { JournalPnlBreakdown } from '../services/journalService';
import { buildOpenPnlBreakdownDisplay } from '../utils/journalUnrealizedDisplay';
import type { LockedTradePlan } from '../constants/aiJournal';
import type { ScoringResultV3 } from '../services/scorerV3';
import type { ScoringResultV4 } from '../services/scorerV4';
import {
  logJournalLiveSync,
  resolveJournalMarkPriceSource,
} from '../utils/journalLiveDebug';
import {
  resolveJournalActiveTradeRecommendation,
  resolveJournalUlReviewRecommendation,
} from '../utils/journalRecommendationDisplay';
import { autoRuleOfTrade } from '../services/autoTrade/config';
import { withOpenTradePrices } from '../services/autoTrade/walletView';
import { findAutoTrade, useAutoTradeStore } from '../store/useAutoTradeStore';
import { getEsmSnapshotForSymbol } from '../store/esmBridgeTypes';
import { useTradeStore } from '../store/useTradeStore';

function autoExitLabel(tradeId: string): string {
  const kind = autoRuleOfTrade(tradeId)?.kind;
  if (kind === 'CRASH_BOUNCE') return 'Tự động, TP và SL cố định, giữ tối đa 4 giờ';
  if (kind === 'TAKER_FLOW') return 'Tự động, đổi danh sách mỗi tuần, không đặt SL và TP';
  return kind === 'TREND_4H'
    ? 'Tự động, SL dời về hòa vốn khi lãi đủ xa, thoát khi xu hướng 4H đổi'
    : 'Tự động, SL chạy theo giá';
}

export function isV41JournalEntry(entry: AiTradeJournalEntry): boolean {
  const scorerVersion = entry.scoring.scorerVersion as string | undefined;
  return scorerVersion === 'v41' || entry.tags?.includes('v41');
}

export function buildMarkPricesFromSignalRows(rows: SignalRow[]): Record<string, number> {
  const map: Record<string, number> = {};
  for (const row of rows) {
    if (row.price != null && Number.isFinite(row.price)) {
      map[row.symbol] = row.price;
    }
  }
  return map;
}

/** Gộp giá mark từ Signal Board (V3/V4) và scan V4.1 — ưu tiên ticker V3/V4 (mới sau mỗi scan). */
export function mergeMarkPrices(
  signalRows: SignalRow[],
  v41Rows: SignalRowV41[] = [],
): Record<string, number> {
  const map: Record<string, number> = {};
  for (const row of v41Rows) {
    if (row.markPrice != null && Number.isFinite(row.markPrice)) {
      map[row.symbol] = row.markPrice;
    }
  }
  for (const row of signalRows) {
    if (row.price != null && Number.isFinite(row.price)) {
      map[row.symbol] = row.price;
    }
  }
  return map;
}

/** Live scan mark only — no priceAtAnalysis fallback (Current/Exit column). */
export function resolveJournalLiveMark(
  markBySymbol: Record<string, number>,
  symbol: string,
): number | undefined {
  const live = markBySymbol[symbol];
  if (live != null && Number.isFinite(live)) return live;
  return undefined;
}

/** Giá thị trường cho cột Current/Exit — không dùng entry/limit. */
export function resolveJournalMarketPrice(
  entry: AiTradeJournalEntry,
  markBySymbol: Record<string, number>,
): number | undefined {
  const live = markBySymbol[entry.symbol];
  if (live != null && Number.isFinite(live)) return live;
  const atAnalysis = entry.market.priceAtAnalysis;
  if (atAnalysis > 0 && Number.isFinite(atAnalysis)) return atAnalysis;
  return undefined;
}

export function resolveScorerVersionForEntry(
  entry: AiTradeJournalEntry,
  storeVersion: ScorerVersion,
): ScorerVersion {
  if (entry.scoring.scorerVersion === 'v3' || entry.scoring.scorerVersion === 'v4') {
    return entry.scoring.scorerVersion;
  }
  if (entry.strategySource === 'V3') return 'v3';
  if (entry.strategySource === 'V4' || entry.strategySource === 'CVDX') return 'v4';
  return storeVersion;
}

export function useJournalMarketSync(input: {
  entries: AiTradeJournalEntry[];
  signalRows: SignalRow[];
  v41Rows?: SignalRowV41[];
  leverage?: number;
  scorerVersion: ScorerVersion;
  scoringResultV4: ScoringResultV4 | null;
  scoringResultV3: ScoringResultV3 | null;
  lockedPlan: LockedTradePlan | null;
}) {
  const {
    entries,
    signalRows,
    v41Rows = [],
    leverage = 5,
  } = input;

  const scanMarks = useJournalMarkPrices(signalRows, v41Rows);
  const auto = useAutoTradeStore((s) => s.state);
  const minuteMarks = useMemo(() => withOpenTradePrices(scanMarks, auto), [scanMarks, auto]);
  const markBySymbol = useLiveMarks(minuteMarks);

  const esmBridge = useTradeStore((s) => s.esmBridge);

  const [scanGeneration, setScanGeneration] = useState(() => getScanMarkGeneration());
  useEffect(() => {
    return subscribeScanMarkPricesUpdated(() => {
      setScanGeneration(getScanMarkGeneration());
    });
  }, []);

  const pnlBreakdownById = useMemo(() => {
    const map: Record<string, JournalPnlBreakdown> = {};
    for (const entry of entries) {
      if (entry.outcome.status !== 'OPEN') continue;
      const mark = resolveJournalMarketPrice(entry, markBySymbol);
      // Ví 7 dùng đòn bẩy 2x: lấy đòn bẩy của chính lệnh, không lấy số trong Cài đặt.
      map[entry.id] = buildOpenPnlBreakdownDisplay(entry, mark, findAutoTrade(entry.id)?.leverage ?? leverage);
    }
    return map;
  }, [entries, markBySymbol, leverage, auto, scanGeneration, signalRows, v41Rows]);

  const unrealizedById = useMemo(() => {
    const map: Record<string, number | null> = {};
    for (const [id, breakdown] of Object.entries(pnlBreakdownById)) {
      map[id] = breakdown.unrealizedPnl;
    }
    return map;
  }, [pnlBreakdownById]);

  const advisorLabelById = useMemo(() => {
    const map: Record<string, string> = {};
    for (const entry of entries) {
      if (entry.outcome.status !== 'OPEN') continue;
      map[entry.id] =
        entry.strategySource === 'AUTO' ? autoExitLabel(entry.id) : 'Tự dừng khi ngược xu hướng';
    }
    return map;
  }, [entries]);

  useEffect(() => {
    const openRows = entries.filter((e) => e.outcome.status === 'OPEN');
    if (openRows.length === 0) return;

    logJournalLiveSync(
      openRows.map((entry) => {
        const mergedMark = resolveJournalMarketPrice(entry, markBySymbol);
        const esmSnapshot = getEsmSnapshotForSymbol(esmBridge, entry.symbol);
        const ulReview = resolveJournalUlReviewRecommendation(entry, esmSnapshot);
        const displayRec = resolveJournalActiveTradeRecommendation(
          entry,
          esmSnapshot,
          advisorLabelById,
        );
        return {
          entry,
          mergedMark,
          priceSource: resolveJournalMarkPriceSource(
            entry.symbol,
            mergedMark,
            signalRows,
            v41Rows,
          ),
          unrealizedPnl: unrealizedById[entry.id] ?? null,
          ulReviewLabel: ulReview.label,
          recommendationUi: displayRec.label,
          recommendationSource: displayRec.source,
          pnlBreakdown: pnlBreakdownById[entry.id],
        };
      }),
      scanGeneration,
      esmBridge,
    );
  }, [
    entries,
    markBySymbol,
    signalRows,
    v41Rows,
    scanGeneration,
    unrealizedById,
    advisorLabelById,
    pnlBreakdownById,
    esmBridge,
  ]);

  return { markBySymbol, unrealizedById, pnlBreakdownById, advisorLabelById };
}
