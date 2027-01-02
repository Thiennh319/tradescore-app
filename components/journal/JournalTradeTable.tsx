import { memo, useEffect, useMemo, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import type { AiTradeJournalEntry } from '../../constants/aiJournal';
import { COLORS, type AppTradeSymbol } from '../../constants/scoring';
import { PANEL, RADIUS, SPACING } from '../../constants/theme';
import { vi } from '../../constants/vi';
import { useResponsiveLayout } from '../../hooks/useResponsiveLayout';
import {
  isStalePendingOrder,
  resolveJournalCloseReasonDisplay,
  resolveJournalOpenReasonDisplay,
  resolveJournalStatusLabel,
  hasJournalPartialClose,
  type JournalPnlBreakdown,
} from '../../services/journalService';
import { autoSourceLabel } from '../../services/autoTrade/config';
import { formatUsdPrice } from '../../utils/formatPrice';
import { describeFunding } from '../../utils/fundingDisplay';
import { openPnlPercent } from '../../utils/journalUnrealizedDisplay';
import { formatSignedPercent, formatSignedUsdt } from '../../utils/positionPnl';
import { resolveJournalLiveMark } from '../../hooks/useJournalMarketSync';
import {
  resolveJournalActiveTradeRecommendation,
  resolveJournalUlReviewRecommendationColor,
} from '../../utils/journalRecommendationDisplay';
import { EsmRecommendationCell } from './EsmRecommendationCell';
import { MemoJournalTradeMobileCard } from './JournalTradeMobileCard';
import { formatJournalTime, journalCloseTime } from '../../utils/journalTime';
import { useAutoStopLoss, useAutoTradeById } from '../../store/useAutoTradeStore';
import { useTradeStore } from '../../store/useTradeStore';
import { getEsmSnapshotForSymbol, type EsmBridgeState } from '../../store/esmBridgeTypes';

const webPointer = Platform.OS === 'web' ? ({ cursor: 'pointer' } as const) : {};

export const JOURNAL_TABLE_PAGE_SIZE = 5;

const COL = {
  source: 84,
  coin: 76,
  status: 108,
  recommendation: 120,
  entry: 76,
  stopLoss: 76,
  takeProfit: 76,
  currentExit: 76,
  pnl: 108,
  funding: 96,
  openReason: 96,
  closeReason: 96,
  action: 108,
  time: 72,
} as const;

const TABLE_MIN_WIDTH =
  COL.source +
  COL.coin +
  COL.status +
  COL.recommendation +
  COL.entry +
  COL.stopLoss +
  COL.takeProfit +
  COL.currentExit +
  COL.pnl +
  COL.openReason +
  COL.closeReason +
  COL.action +
  COL.time +
  SPACING.sm * 26;

export interface JournalTradeTableProps {
  entries: AiTradeJournalEntry[];
  markBySymbol: Record<string, number>;
  unrealizedById: Record<string, number | null>;
  /** Live Position Advisor label keyed by entry id (OPEN only). */
  advisorLabelById?: Record<string, string>;
  /** PnL tách partial — OPEN only (từ useJournalMarketSync). */
  pnlBreakdownById?: Record<string, JournalPnlBreakdown>;
  onDetail?: (entry: AiTradeJournalEntry) => void;
  onStopTrade?: (entry: AiTradeJournalEntry) => void;
  onConfirmFill?: (entry: AiTradeJournalEntry) => void;
  onCancelPending?: (entry: AiTradeJournalEntry) => void;
  /** Bảng lệnh đang chạy: hiện cột Funding thay cột Close Reason (luôn trống ở bảng này). */
  showFunding?: boolean;
  /** Bật phân trang (mặc định 5 dòng/trang). */
  paginated?: boolean;
  pageSize?: number;
  /** Đổi khi filter thay đổi → reset về trang 1. */
  pageResetKey?: string;
}

function FundingCell({ tradeId }: { tradeId: string }) {
  const funding = describeFunding(useAutoTradeById(tradeId));
  return (
    <View style={{ width: COL.funding }}>
      <Text style={[styles.pnlPctCell, { color: funding.color }]} numberOfLines={1}>
        {funding.amount}
      </Text>
      {funding.note ? <Text style={styles.pnlNote}>{funding.note}</Text> : null}
    </View>
  );
}

function HeadCell({ text, width }: { text: string; width: number }) {
  return (
    <Text style={[styles.headCell, { width }]} numberOfLines={1}>
      {text}
    </Text>
  );
}

function statusColorForBase(status: AiTradeJournalEntry['outcome']['status'] | string): string {
  if (status === 'RUNNING' || status === 'OPEN') return COLORS.bullish;
  if (status === 'PENDING') return COLORS.warning;
  if (status === 'WIN') return COLORS.bullish;
  if (status === 'LOSS') return COLORS.bearish;
  if (status === 'CANCELLED') return COLORS.textMuted;
  return COLORS.textSecondary;
}

function statusColor(status: string): string {
  if (status.includes('PARTIAL')) return '#F97316';
  return statusColorForBase(status);
}

function JournalSourceCell({ entry, width }: { entry: AiTradeJournalEntry; width: number }) {
  const scorerVersion = entry.scoring.scorerVersion as string | undefined;

  if (entry.strategySource === 'AUTO') {
    return (
      <Text style={[styles.cell, styles.sourceCell, { width }]} numberOfLines={2}>
        {autoSourceLabel(entry.id)}
      </Text>
    );
  }

  if (scorerVersion === 'unified') {
    return (
      <View style={[styles.sourceBadgeWrap, { width }]}>
        <View
          style={[
            styles.sourceBadgeUnified,
            Platform.OS === 'web'
              ? ({
                  backgroundImage: 'linear-gradient(135deg, #A78BFA 0%, #8B5CF6 50%, #6D28D9 100%)',
                } as object)
              : null,
          ]}
        >
          <Text style={styles.sourceBadgeUnifiedText} numberOfLines={1}>
            ⭐ V4+V4.1
          </Text>
        </View>
      </View>
    );
  }

  if (scorerVersion === 'v41') {
    return (
      <View style={[styles.sourceBadgeWrap, { width }]}>
        <View style={styles.sourceBadgeV41}>
          <Text style={styles.sourceBadgeV41Text} numberOfLines={1}>
            V4.1
          </Text>
        </View>
      </View>
    );
  }

  if (scorerVersion === 'v4') {
    return (
      <Text style={[styles.cell, styles.sourceCell, { width }]} numberOfLines={1}>
        V4
      </Text>
    );
  }

  if (scorerVersion === 'v3') {
    return (
      <Text style={[styles.cell, styles.sourceCell, { width }]} numberOfLines={1}>
        V3
      </Text>
    );
  }

  return (
    <Text style={[styles.cell, styles.sourceMuted, { width }]} numberOfLines={1}>
      —
    </Text>
  );
}

function JournalTradeRow({
  entry,
  markPrice,
  unrealizedPnl,
  pnlBreakdown,
  advisorLabel,
  showFunding,
  esmBridge,
  onDetail,
  onStopTrade,
  onConfirmFill,
  onCancelPending,
}: {
  entry: AiTradeJournalEntry;
  markPrice?: number;
  unrealizedPnl?: number | null;
  pnlBreakdown?: JournalPnlBreakdown;
  /** Per-entry Position Advisor label (OPEN); omitted → ESM fallback. */
  advisorLabel?: string;
  showFunding?: boolean;
  esmBridge: EsmBridgeState;
  onDetail?: (entry: AiTradeJournalEntry) => void;
  onStopTrade?: (entry: AiTradeJournalEntry) => void;
  onConfirmFill?: (entry: AiTradeJournalEntry) => void;
  onCancelPending?: (entry: AiTradeJournalEntry) => void;
}) {
  const sym = entry.symbol as AppTradeSymbol;
  const stopLoss = useAutoStopLoss(entry.id) ?? entry.plan.slActual;
  const isOpen = entry.outcome.status === 'OPEN';
  const isPending = entry.outcome.status === 'PENDING';
  const isLong = entry.scoring.direction === 'LONG';
  const dirColor = isLong ? COLORS.bullish : COLORS.bearish;
  const displayStatus = resolveJournalStatusLabel(entry);
  const hasPartial = hasJournalPartialClose(entry);
  const openReason = resolveJournalOpenReasonDisplay(entry);
  const closeReason = resolveJournalCloseReasonDisplay(entry);
  const stalePending = isPending && isStalePendingOrder(entry);
  const closedAt = journalCloseTime(entry);

  const showPartialPnl = isOpen && (pnlBreakdown?.hasPartial ?? hasPartial);

  const marketPrice =
    isOpen || isPending
      ? markPrice != null && Number.isFinite(markPrice)
        ? markPrice
        : undefined
      : undefined;

  const currentExit =
    isOpen || isPending
      ? marketPrice != null
        ? formatUsdPrice(sym, marketPrice)
        : '—'
      : entry.outcome.exitPrice != null
        ? formatUsdPrice(sym, entry.outcome.exitPrice)
        : '—';

  const pnl = isOpen ? unrealizedPnl : entry.outcome.pnlUSDT;
  const pnlPercent = openPnlPercent(entry, pnl);
  const totalPnl = showPartialPnl ? pnlBreakdown?.totalPnl : pnl;
  const pnlColor =
    totalPnl == null ? COLORS.textMuted : totalPnl >= 0 ? COLORS.bullish : COLORS.bearish;
  const realizedColor =
    pnlBreakdown != null && pnlBreakdown.realizedPnl >= 0 ? COLORS.bullish : COLORS.bearish;
  const unrealizedColor =
    pnlBreakdown?.unrealizedPnl == null
      ? COLORS.textMuted
      : pnlBreakdown.unrealizedPnl >= 0
        ? COLORS.bullish
        : COLORS.bearish;

  const esmSnapshot = getEsmSnapshotForSymbol(esmBridge, entry.symbol);
  const advisorById =
    advisorLabel != null && advisorLabel.trim() !== ''
      ? { [entry.id]: advisorLabel }
      : undefined;
  const displayRec = resolveJournalActiveTradeRecommendation(
    entry,
    esmSnapshot,
    advisorById,
  );
  const recommendation =
    displayRec.label === 'Closed'
      ? vi.ulAnalytics.insightsScreen.closed
      : displayRec.label;
  const toneKey = resolveJournalUlReviewRecommendationColor(displayRec.tone);
  const recommendationColor =
    toneKey === 'close'
      ? COLORS.bearish
      : toneKey === 'hold'
        ? COLORS.bullish
        : toneKey === 'wait'
          ? COLORS.warning
          : COLORS.textSecondary;

  return (
    <View style={[styles.tableRow, stalePending && styles.rowStale]}>
      <JournalSourceCell entry={entry} width={COL.source} />
      <View style={{ width: COL.coin }}>
        <Text style={styles.coinText} numberOfLines={1}>
          {entry.symbol.replace('USDT', '')}{' '}
          <Text style={{ color: dirColor }}>{entry.scoring.direction}</Text>
        </Text>
      </View>
      <Text
        style={[styles.cell, styles.statusCell, { width: COL.status, color: statusColor(displayStatus) }]}
        numberOfLines={2}
      >
        {displayStatus}
        {closedAt ? <Text style={styles.closedAt}>{`\n${vi.journal.closedAt(closedAt)}`}</Text> : null}
      </Text>
      <EsmRecommendationCell
        recommendationLabel={recommendation}
        recommendationColor={recommendationColor}
        hintBadge={null}
        width={COL.recommendation}
        tooltipLines={displayRec.tooltipLines}
      />
      <Text style={[styles.cell, { width: COL.entry }]} numberOfLines={1}>
        {formatUsdPrice(sym, entry.market.entryPrice)}
      </Text>
      <Text style={[styles.cell, { width: COL.stopLoss }]} numberOfLines={1}>
        {formatUsdPrice(sym, stopLoss || null)}
      </Text>
      <Text style={[styles.cell, { width: COL.takeProfit }]} numberOfLines={1}>
        {formatUsdPrice(sym, entry.plan.tp1Actual || null)}
      </Text>
      <Text style={[styles.cell, { width: COL.currentExit }]} numberOfLines={1}>
        {currentExit}
      </Text>
      <View style={{ width: COL.pnl }}>
        {showPartialPnl && pnlBreakdown ? (
          <>
            <Text style={[styles.pnlLine, { color: realizedColor }]} numberOfLines={2}>
              {vi.journal.pnlRealizedLine(
                formatSignedUsdt(pnlBreakdown.realizedPnl),
                pnlBreakdown.closedPercent,
              )}
            </Text>
            <Text style={[styles.pnlLine, { color: unrealizedColor }]} numberOfLines={2}>
              {vi.journal.pnlUnrealizedLine(
                formatSignedUsdt(pnlBreakdown.unrealizedPnl),
                pnlBreakdown.remainingPercent,
              )}
            </Text>
            <Text style={[styles.pnlTotalLine, { color: pnlColor }]} numberOfLines={1}>
              {vi.journal.pnlTotalLine(formatSignedUsdt(pnlBreakdown.totalPnl))}
            </Text>
          </>
        ) : (
          <>
            <Text style={[styles.pnlCell, { color: pnlColor }]} numberOfLines={1}>
              {pnl != null ? formatSignedUsdt(pnl) : '—'}
            </Text>
            {pnlPercent != null ? (
              <>
                <Text style={[styles.pnlPctCell, { color: pnlColor }]}>{formatSignedPercent(pnlPercent)}</Text>
                <Text style={styles.pnlNote}>{vi.journal.pnlBeforeFees}</Text>
              </>
            ) : null}
            {!isOpen && !isPending && entry.outcome.pnlPct != null ? (
              <Text style={[styles.pnlPctCell, { color: pnlColor }]}>
                {formatSignedPercent(entry.outcome.pnlPct)}
              </Text>
            ) : null}
          </>
        )}
      </View>
      {showFunding ? <FundingCell tradeId={entry.id} /> : null}
      <Text style={[styles.cell, styles.reasonCell, { width: COL.openReason }]} numberOfLines={2}>
        {openReason ?? '—'}
      </Text>
      {showFunding ? null : (
        <Text style={[styles.cell, styles.reasonCell, { width: COL.closeReason }]} numberOfLines={2}>
          {closeReason ?? '—'}
        </Text>
      )}
      <View style={[styles.actionCell, { width: COL.action }]}>
        {isOpen && onStopTrade ? (
          <Pressable onPress={() => onStopTrade(entry)} style={[styles.actionBtn, styles.stopBtn, webPointer]}>
            <Text style={styles.stopText}>STOP</Text>
          </Pressable>
        ) : null}
        {isPending && onConfirmFill ? (
          <Pressable onPress={() => onConfirmFill(entry)} style={[styles.actionBtn, styles.fillBtn, webPointer]}>
            <Text style={styles.fillText}>Fill</Text>
          </Pressable>
        ) : null}
        {isPending && onCancelPending ? (
          <Pressable
            onPress={() => onCancelPending(entry)}
            style={[styles.actionBtn, styles.cancelBtn, webPointer]}
          >
            <Text style={styles.cancelText}>Huỷ</Text>
          </Pressable>
        ) : null}
        {onDetail ? (
          <Pressable onPress={() => onDetail(entry)} style={[styles.actionBtn, webPointer]}>
            <Text style={styles.detailText}>···</Text>
          </Pressable>
        ) : null}
      </View>
      <Text style={[styles.cell, styles.timeCell, { width: COL.time }]} numberOfLines={2}>
        {formatJournalTime(entry.timestamp)}
      </Text>
    </View>
  );
}

function journalRowPropsEqual(
  prev: {
    entry: AiTradeJournalEntry;
    markPrice?: number;
    unrealizedPnl?: number | null;
    pnlBreakdown?: JournalPnlBreakdown;
    advisorLabel?: string;
  },
  next: {
    entry: AiTradeJournalEntry;
    markPrice?: number;
    unrealizedPnl?: number | null;
    pnlBreakdown?: JournalPnlBreakdown;
    advisorLabel?: string;
  },
): boolean {
  if (prev.entry.id !== next.entry.id) return false;
  if (prev.entry.outcome.status !== next.entry.outcome.status) return false;
  if (prev.markPrice !== next.markPrice) return false;
  if (prev.unrealizedPnl !== next.unrealizedPnl) return false;
  if (prev.advisorLabel !== next.advisorLabel) return false;
  const p = prev.pnlBreakdown;
  const n = next.pnlBreakdown;
  if (p?.totalPnl !== n?.totalPnl) return false;
  if (p?.realizedPnl !== n?.realizedPnl) return false;
  if (p?.unrealizedPnl !== n?.unrealizedPnl) return false;
  return true;
}

const MemoJournalTradeRow = memo(JournalTradeRow, journalRowPropsEqual);

export function JournalTradeTable({
  entries,
  markBySymbol,
  unrealizedById,
  pnlBreakdownById,
  advisorLabelById,
  onDetail,
  onStopTrade,
  onConfirmFill,
  onCancelPending,
  paginated = true,
  pageSize = JOURNAL_TABLE_PAGE_SIZE,
  pageResetKey,
  showFunding = false,
}: JournalTradeTableProps) {
  const [page, setPage] = useState(1);
  const esmBridge = useTradeStore((s) => s.esmBridge);
  const { useJournalCards } = useResponsiveLayout();

  useEffect(() => {
    setPage(1);
  }, [pageResetKey]);

  const totalPages = Math.max(1, Math.ceil(entries.length / pageSize));
  const safePage = Math.min(page, totalPages);

  useEffect(() => {
    if (page !== safePage) setPage(safePage);
  }, [page, safePage]);

  const visibleEntries = useMemo(() => {
    if (!paginated) return entries;
    const start = (safePage - 1) * pageSize;
    return entries.slice(start, start + pageSize);
  }, [entries, paginated, safePage, pageSize]);

  if (entries.length === 0) return null;

  return (
    <View style={styles.wrap}>
      {useJournalCards ? (
        <View style={styles.cardList}>
          {visibleEntries.map((entry) => (
            <MemoJournalTradeMobileCard
              key={entry.id}
              entry={entry}
              markPrice={resolveJournalLiveMark(markBySymbol, entry.symbol)}
              unrealizedPnl={unrealizedById[entry.id] ?? null}
              pnlBreakdown={pnlBreakdownById?.[entry.id]}
              advisorLabel={advisorLabelById?.[entry.id]}
              esmBridge={esmBridge}
              onDetail={onDetail}
              onStopTrade={onStopTrade}
              onConfirmFill={onConfirmFill}
              onCancelPending={onCancelPending}
            />
          ))}
        </View>
      ) : (
      <ScrollView horizontal showsHorizontalScrollIndicator={Platform.OS === 'web'}>
        <View style={[styles.table, { minWidth: TABLE_MIN_WIDTH }]}>
          <View style={styles.tableHead}>
            <HeadCell text={vi.journal.colSource} width={COL.source} />
            <HeadCell text={vi.journal.colCoin} width={COL.coin} />
            <HeadCell text={vi.journal.colStatus} width={COL.status} />
            <HeadCell text={vi.journal.colRecommendation} width={COL.recommendation} />
            <HeadCell text={vi.journal.colEntry} width={COL.entry} />
            <HeadCell text="SL" width={COL.stopLoss} />
            <HeadCell text="TP" width={COL.takeProfit} />
            <HeadCell text={vi.journal.colCurrentExit} width={COL.currentExit} />
            <HeadCell text={vi.journal.colPnl} width={COL.pnl} />
            {showFunding ? <HeadCell text={vi.journal.colFunding} width={COL.funding} /> : null}
            <HeadCell text={vi.journal.colOpenReason} width={COL.openReason} />
            {showFunding ? null : <HeadCell text={vi.journal.colCloseReason} width={COL.closeReason} />}
            <HeadCell text={vi.journal.colAction} width={COL.action} />
            <HeadCell text={vi.journal.colTime} width={COL.time} />
          </View>
          {visibleEntries.map((entry) => (
            <MemoJournalTradeRow
              key={entry.id}
              entry={entry}
              markPrice={resolveJournalLiveMark(markBySymbol, entry.symbol)}
              unrealizedPnl={unrealizedById[entry.id] ?? null}
              pnlBreakdown={pnlBreakdownById?.[entry.id]}
              advisorLabel={advisorLabelById?.[entry.id]}
              showFunding={showFunding}
              esmBridge={esmBridge}
              onDetail={onDetail}
              onStopTrade={onStopTrade}
              onConfirmFill={onConfirmFill}
              onCancelPending={onCancelPending}
            />
          ))}
        </View>
      </ScrollView>
      )}
      {paginated && entries.length > pageSize ? (
        <View style={styles.pagination}>
          <Pressable
            disabled={safePage <= 1}
            onPress={() => setPage(safePage - 1)}
            style={[styles.pageBtn, safePage <= 1 && styles.pageBtnDisabled, webPointer]}
          >
            <Text style={[styles.pageBtnText, safePage <= 1 && styles.pageBtnTextDisabled]}>
              {vi.journal.prevPage}
            </Text>
          </Pressable>
          <View style={styles.pageLabelWrap}>
            <Text style={styles.pageLabelPrefix}>Trang </Text>
            <View style={styles.pageCurrentPill}>
              <Text style={styles.pageCurrentText}>{safePage}</Text>
            </View>
            <Text style={styles.pageLabelSuffix}> / {totalPages}</Text>
          </View>
          <Pressable
            disabled={safePage >= totalPages}
            onPress={() => setPage(safePage + 1)}
            style={[styles.pageBtn, safePage >= totalPages && styles.pageBtnDisabled, webPointer]}
          >
            <Text
              style={[styles.pageBtnText, safePage >= totalPages && styles.pageBtnTextDisabled]}
            >
              {vi.journal.nextPage}
            </Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    ...PANEL,
    padding: 0,
    overflow: 'visible',
  },
  cardList: {
    padding: SPACING.sm,
    gap: SPACING.sm,
  },
  table: {
    borderRadius: RADIUS.sm,
    overflow: 'visible',
  },
  tableHead: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    backgroundColor: COLORS.surfaceElevated,
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.sm,
    gap: SPACING.sm,
  },
  headCell: {
    fontSize: 10,
    fontWeight: '700',
    color: COLORS.textMuted,
    letterSpacing: 0.2,
  },
  tableRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.sm,
    gap: SPACING.sm,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    backgroundColor: COLORS.background,
  },
  rowStale: {
    backgroundColor: 'rgba(240, 185, 11, 0.04)',
    borderLeftWidth: 2,
    borderLeftColor: COLORS.warning,
  },
  cell: {
    fontSize: 10,
    fontWeight: '600',
    color: COLORS.textSecondary,
    fontVariant: ['tabular-nums'],
  },
  sourceCell: {
    fontWeight: '800',
    color: COLORS.accent,
    letterSpacing: 0.2,
  },
  sourceMuted: {
    fontWeight: '600',
    color: COLORS.textMuted,
  },
  sourceBadgeWrap: {
    alignSelf: 'flex-start',
    justifyContent: 'center',
    paddingTop: 1,
  },
  sourceBadgeV41: {
    alignSelf: 'flex-start',
    backgroundColor: '#8B5CF6',
    borderRadius: RADIUS.sm,
    paddingHorizontal: SPACING.xs,
    paddingVertical: SPACING.xs,
  },
  sourceBadgeUnified: {
    alignSelf: 'flex-start',
    backgroundColor: '#8B5CF6',
    borderRadius: RADIUS.sm,
    paddingHorizontal: SPACING.xs,
    paddingVertical: SPACING.xs,
  },
  sourceBadgeUnifiedText: {
    fontSize: 7,
    fontWeight: '800',
    color: '#FFFFFF',
    letterSpacing: 0.1,
  },
  sourceBadgeV41Text: {
    fontSize: 8,
    fontWeight: '800',
    color: '#FFFFFF',
    letterSpacing: 0.2,
  },
  coinText: {
    fontSize: 11,
    fontWeight: '800',
    color: COLORS.textPrimary,
  },
  statusCell: {
    fontWeight: '800',
    fontSize: 9,
    letterSpacing: 0.2,
  },
  closedAt: {
    fontWeight: '400',
    color: COLORS.textMuted,
  },
  reasonCell: {
    fontSize: 9,
    lineHeight: 12,
    color: COLORS.textMuted,
  },
  pnlCell: {
    fontSize: 10,
    fontWeight: '800',
    fontVariant: ['tabular-nums'],
  },
  pnlLine: {
    fontSize: 8,
    fontWeight: '700',
    lineHeight: 11,
    fontVariant: ['tabular-nums'],
  },
  pnlNote: { fontSize: 10, color: COLORS.textMuted },
  pnlTotalLine: {
    fontSize: 9,
    fontWeight: '800',
    marginTop: 1,
    fontVariant: ['tabular-nums'],
  },
  pnlPctCell: {
    fontSize: 11,
    fontWeight: '700',
    fontVariant: ['tabular-nums'],
  },
  timeCell: {
    fontSize: 9,
    color: COLORS.textMuted,
  },
  actionCell: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACING.xs,
    alignItems: 'flex-start',
  },
  actionBtn: {
    paddingHorizontal: SPACING.xs,
    paddingVertical: SPACING.xs,
    borderRadius: RADIUS.sm,
    borderWidth: 1,
    borderColor: COLORS.border,
    minWidth: 28,
    alignItems: 'center',
  },
  detailText: {
    fontSize: 10,
    fontWeight: '800',
    color: COLORS.textSecondary,
  },
  fillBtn: {
    borderColor: COLORS.bullish,
    backgroundColor: 'rgba(14, 203, 129, 0.08)',
  },
  fillText: {
    fontSize: 9,
    fontWeight: '800',
    color: COLORS.bullish,
  },
  cancelBtn: {
    borderColor: COLORS.bearishMuted,
  },
  cancelText: {
    fontSize: 9,
    fontWeight: '800',
    color: COLORS.bearish,
  },
  stopBtn: {
    borderColor: COLORS.bearish,
    backgroundColor: 'rgba(246, 70, 93, 0.08)',
  },
  stopText: {
    fontSize: 9,
    fontWeight: '800',
    color: COLORS.bearish,
  },
  pagination: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACING.md,
    paddingVertical: SPACING.sm,
    paddingHorizontal: SPACING.sm,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
    backgroundColor: COLORS.surfaceElevated,
  },
  pageBtn: {
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.xs,
    borderRadius: RADIUS.sm,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.background,
  },
  pageBtnDisabled: {
    opacity: 0.4,
  },
  pageBtnText: {
    fontSize: 10,
    fontWeight: '700',
    color: COLORS.textSecondary,
  },
  pageBtnTextDisabled: {
    color: COLORS.textMuted,
  },
  pageLabelWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    minWidth: 88,
    justifyContent: 'center',
  },
  pageLabelPrefix: {
    fontSize: 10,
    fontWeight: '600',
    color: COLORS.textMuted,
  },
  pageLabelSuffix: {
    fontSize: 10,
    fontWeight: '600',
    color: COLORS.textMuted,
  },
  pageCurrentPill: {
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.xs,
    borderRadius: RADIUS.sm,
    backgroundColor: COLORS.accent,
    marginHorizontal: SPACING.xs,
  },
  pageCurrentText: {
    fontSize: 10,
    fontWeight: '800',
    color: COLORS.background,
    fontVariant: ['tabular-nums'],
  },
});
