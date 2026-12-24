import { useState } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { COLORS } from '../../constants/scoring';
import { PANEL, RADIUS, SPACING } from '../../constants/theme';
import { symbolLabelVi, vi } from '../../constants/vi';
import { useAutoRuleBoard } from '../../hooks/useAutoRuleBoard';
import type { AutoRuleRow, AutoRuleStatus } from '../../services/autoTrade/boardView';
import { AUTO_TRADE_CONFIG as C, HOUR_MS } from '../../services/autoTrade/config';
import { formatUsdPrice } from '../../utils/formatPrice';

const webPointer = Platform.OS === 'web' ? ({ cursor: 'pointer' } as const) : {};
const STALE_RUN_MS = 15 * 60_000;

const STATUS: Record<AutoRuleStatus, { label: string; color: string }> = {
  RUNNING: { label: 'Đang chạy', color: COLORS.info },
  READY: { label: 'Sẵn sàng', color: COLORS.bullish },
  WAITING: { label: 'Đang chờ', color: COLORS.accent },
  NO_TREND: { label: 'Đứng ngoài', color: COLORS.textSecondary },
  NO_DATA: { label: 'Chưa có dữ liệu', color: COLORS.textMuted },
};

function clock(ms: number): string {
  return new Date(ms).toLocaleTimeString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
    timeZone: 'Asia/Ho_Chi_Minh',
  });
}

function PairCard({ row, price }: { row: AutoRuleRow; price?: number }) {
  const status = STATUS[row.status];
  return (
    <View style={[styles.card, { borderLeftColor: status.color }]}>
      <View style={styles.rowBetween}>
        <Text style={styles.symbol}>
          {symbolLabelVi(row.symbol)}
          {row.direction ? (
            <Text style={{ color: row.direction === 'LONG' ? COLORS.bullish : COLORS.bearish }}>
              {' '}
              {row.direction}
            </Text>
          ) : null}
        </Text>
        <Text style={[styles.badge, { color: status.color, borderColor: status.color }]}>
          {status.label}
        </Text>
      </View>
      <View style={styles.rowBetween}>
        <Text style={styles.note}>{row.note}</Text>
        <Text style={styles.price}>{formatUsdPrice(row.symbol, price ?? row.close)}</Text>
      </View>
      {row.checks.map((check) => (
        <View key={check.label} style={styles.rowBetween}>
          <Text style={styles.checkLabel}>
            {check.ok ? '✅' : '⬜'} {check.label}
          </Text>
          <Text style={[styles.checkValue, check.ok && styles.checkOk]}>{check.value}</Text>
        </View>
      ))}
    </View>
  );
}

/** Bảng tín hiệu theo đúng quy tắc tự động trade. */
export function AutoRuleBoard({ markBySymbol }: { markBySymbol: Record<string, number> }) {
  const { rows, candle, loading, refresh, lastRunAt, lastError } = useAutoRuleBoard();
  const [onlyReady, setOnlyReady] = useState(false);

  const ready = rows.filter((r) => r.status === 'READY');
  const shown = onlyReady ? ready : rows;
  const stale = lastRunAt == null || Date.now() - lastRunAt > STALE_RUN_MS;

  return (
    <View style={styles.panel}>
      <View style={styles.rowBetween}>
        <Text style={styles.title}>Bảng tín hiệu AUTO</Text>
        <Pressable
          onPress={() => void refresh()}
          disabled={loading}
          style={({ pressed }) => [styles.scanBtn, (pressed || loading) && styles.pressed, webPointer]}
        >
          <Text style={styles.scanText}>{vi.signalBoard.rescan}</Text>
        </Pressable>
      </View>
      {candle != null ? (
        <Text style={styles.meta}>
          Theo nến 1 giờ đóng lúc {clock(candle + HOUR_MS)} · lượt xét tiếp theo{' '}
          {clock(candle + 2 * HOUR_MS)}
        </Text>
      ) : null}
      <Text style={styles.meta}>
        Thoát lệnh: SL đi theo giá tốt nhất, cách {C.trailAtr} ATR, không đặt TP, giữ tối đa{' '}
        {C.maxHoldMs / HOUR_MS} giờ
      </Text>
      <Text style={[styles.meta, stale && styles.warn]}>
        {lastRunAt == null
          ? 'Chưa nhận được dữ liệu tự động trade từ điện thoại'
          : `Tự động trade trên điện thoại chạy lần cuối: ${clock(lastRunAt)}, ${new Date(lastRunAt).toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}`}
      </Text>
      {lastError ? <Text style={[styles.meta, styles.warn]}>Lỗi lần chạy cuối: {lastError}</Text> : null}

      <View style={styles.banner}>
        <Text style={styles.bannerText}>
          {ready.length > 0
            ? `🔥 ${ready.length} cặp đạt quy tắc AUTO: ${ready
                .map((r) => `${symbolLabelVi(r.symbol)} ${r.direction}`)
                .join(' · ')}`
            : 'Chưa có cặp nào đạt quy tắc AUTO, app đang chờ'}
        </Text>
      </View>

      <View style={styles.filters}>
        {[
          { ready: true, label: vi.signalBoard.filterReady(ready.length) },
          { ready: false, label: vi.signalBoard.filterAll(rows.length) },
        ].map((f) => (
          <Pressable
            key={f.label}
            onPress={() => setOnlyReady(f.ready)}
            style={[styles.filter, onlyReady === f.ready && styles.filterActive, webPointer]}
          >
            <Text style={[styles.filterText, onlyReady === f.ready && styles.filterTextActive]}>
              {f.label}
            </Text>
          </Pressable>
        ))}
      </View>

      {rows.length === 0 && loading ? <ActivityIndicator color={COLORS.accent} /> : null}
      {onlyReady && ready.length === 0 ? (
        <Text style={styles.empty}>{vi.signalBoard.filterReadyEmpty}</Text>
      ) : null}
      <View style={styles.grid}>
        {shown.map((row) => (
          <PairCard key={row.symbol} row={row} price={markBySymbol[row.symbol]} />
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { ...PANEL, padding: SPACING.lg, gap: SPACING.md },
  rowBetween: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: SPACING.sm,
  },
  title: { fontSize: 15, fontWeight: '800', color: COLORS.textPrimary },
  meta: { fontSize: 11, color: COLORS.textSecondary },
  warn: { color: COLORS.warning },
  scanBtn: {
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.sm,
    borderRadius: RADIUS.sm,
    backgroundColor: COLORS.accent,
  },
  pressed: { opacity: 0.7 },
  scanText: { fontSize: 12, fontWeight: '800', color: '#02110A' },
  banner: {
    borderWidth: 1,
    borderColor: COLORS.accent,
    borderRadius: RADIUS.sm,
    backgroundColor: '#F0B90B18',
    padding: SPACING.md,
  },
  bannerText: { fontSize: 13, fontWeight: '700', color: COLORS.accent },
  filters: { flexDirection: 'row', gap: SPACING.sm },
  filter: {
    flex: 1,
    alignItems: 'center',
    paddingVertical: SPACING.md,
    borderRadius: RADIUS.sm,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  filterActive: { borderColor: COLORS.bullish, backgroundColor: 'rgba(14, 203, 129, 0.12)' },
  filterText: { fontSize: 13, fontWeight: '700', color: COLORS.textSecondary },
  filterTextActive: { color: COLORS.bullish },
  empty: { fontSize: 12, color: COLORS.textMuted, textAlign: 'center' },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACING.md },
  card: {
    flexGrow: 1,
    flexBasis: 280,
    backgroundColor: COLORS.background,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderLeftWidth: 3,
    borderRadius: RADIUS.md,
    padding: SPACING.md,
    gap: SPACING.xs,
  },
  symbol: { fontSize: 15, fontWeight: '800', color: COLORS.textPrimary },
  badge: {
    fontSize: 11,
    fontWeight: '700',
    borderWidth: 1,
    borderRadius: RADIUS.pill,
    paddingHorizontal: SPACING.sm,
    paddingVertical: 2,
  },
  note: { flex: 1, fontSize: 12, color: COLORS.textPrimary },
  price: { fontSize: 13, fontWeight: '700', color: COLORS.textPrimary },
  checkLabel: { fontSize: 12, color: COLORS.textSecondary },
  checkValue: { fontSize: 12, fontWeight: '700', color: COLORS.textSecondary },
  checkOk: { color: COLORS.bullish },
});
