import { useMemo, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { COLORS } from '../../constants/scoring';
import { PANEL, SPACING } from '../../constants/theme';
import { symbolLabelVi } from '../../constants/vi';
import { AUTO_RULES, AUTO_WALLETS, HOUR_MS, type AutoWalletId } from '../../services/autoTrade/config';
import { isBreakEvenStop } from '../../services/autoTrade/engine';
import type { AutoTrade } from '../../services/autoTrade/types';
import { percentOf } from '../../services/autoTrade/walletView';
import { useAutoTradeStore } from '../../store/useAutoTradeStore';
import { formatUsdPrice } from '../../utils/formatPrice';
import { formatSignedPercent, formatSignedUsdt } from '../../utils/positionPnl';
import { pnlColor } from './WalletSummaryCard';

const PAGE_SIZE = 10;
const NO_TRADES: AutoTrade[] = [];
const webPointer = Platform.OS === 'web' ? ({ cursor: 'pointer' } as const) : {};

const time = (ms: number): string =>
  new Date(ms).toLocaleString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Asia/Ho_Chi_Minh',
  });

function exitLabel(trade: AutoTrade): string {
  switch (trade.exitReason) {
    case 'TP':
      return 'Chạm TP';
    case 'TIME':
      return `Hết ${(trade.maxHoldMs ?? 0) / HOUR_MS} giờ`;
    case 'TREND':
      return 'Đổi xu hướng';
    case 'REBALANCE':
      return 'Ra khỏi danh sách tuần';
    case 'LIQ':
      return 'Bị thanh lý';
    case 'MANUAL':
      return 'Bạn bấm STOP';
    default:
      return isBreakEvenStop(trade) ? 'Chạm SL hòa vốn' : 'Chạm SL';
  }
}

function ClosedRow({ trade, showRule }: { trade: AutoTrade; showRule: boolean }) {
  const pnl = trade.pnlUsdt ?? 0;
  return (
    <View style={styles.row}>
      <View style={styles.between}>
        <Text style={styles.symbol}>
          {symbolLabelVi(trade.symbol)}{' '}
          <Text style={{ color: trade.direction === 'LONG' ? COLORS.bullish : COLORS.bearish }}>
            {trade.direction}
          </Text>
          {trade.addedTo ? <Text style={styles.rule}> · lệnh nhồi</Text> : null}
          {showRule ? <Text style={styles.rule}> · {AUTO_RULES[trade.ruleId].shortName}</Text> : null}
        </Text>
        <Text style={[styles.pnl, { color: pnlColor(pnl) }]}>
          {formatSignedUsdt(pnl)} ({formatSignedPercent(percentOf(pnl, trade.marginUsdt), 1)})
        </Text>
      </View>
      <Text style={styles.meta}>
        {time(trade.entryTime)} giá {formatUsdPrice(trade.symbol, trade.entryPrice)} →{' '}
        {time(trade.exitTime ?? trade.entryTime)} giá {formatUsdPrice(trade.symbol, trade.exitPrice ?? null)}
      </Text>
      <Text style={styles.meta}>
        {exitLabel(trade)} · ký quỹ {trade.marginUsdt.toFixed(2)} USDT
      </Text>
    </View>
  );
}

/** Các lệnh đã đóng của một ví, mới nhất trước. */
export function WalletClosedTrades({ walletId }: { walletId: AutoWalletId }) {
  const trades = useAutoTradeStore((s) => s.state?.wallets[walletId].trades) ?? NO_TRADES;
  const [limit, setLimit] = useState(PAGE_SIZE);
  const closed = useMemo(
    () =>
      trades
        .filter((t) => t.status !== 'OPEN')
        .sort((a, b) => (b.exitTime ?? 0) - (a.exitTime ?? 0)),
    [trades],
  );

  return (
    <View style={styles.panel}>
      <Text style={styles.title}>Lệnh đã đóng ({closed.length})</Text>
      {closed.length === 0 ? <Text style={styles.empty}>Ví này chưa có lệnh nào đóng</Text> : null}
      {closed.slice(0, limit).map((trade) => (
        <ClosedRow key={trade.id} trade={trade} showRule={AUTO_WALLETS[walletId].rules.length > 1} />
      ))}
      {closed.length > limit ? (
        <Pressable onPress={() => setLimit((n) => n + PAGE_SIZE)} style={webPointer}>
          <Text style={styles.more}>Xem thêm</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { ...PANEL, padding: SPACING.lg, gap: SPACING.md },
  title: { fontSize: 15, fontWeight: '800', color: COLORS.textPrimary },
  empty: { fontSize: 12, color: COLORS.textMuted, textAlign: 'center', paddingVertical: SPACING.md },
  row: { gap: 2, paddingBottom: SPACING.sm, borderBottomWidth: 1, borderBottomColor: COLORS.border },
  between: { flexDirection: 'row', justifyContent: 'space-between', flexWrap: 'wrap', gap: SPACING.sm },
  symbol: { fontSize: 13, fontWeight: '800', color: COLORS.textPrimary },
  rule: { fontWeight: '600', color: COLORS.textSecondary },
  pnl: { fontSize: 13, fontWeight: '800' },
  meta: { fontSize: 11, color: COLORS.textSecondary },
  more: { fontSize: 12, fontWeight: '700', color: COLORS.accent, textAlign: 'center' },
});
