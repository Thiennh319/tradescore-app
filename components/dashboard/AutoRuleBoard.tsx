import { useState } from 'react';
import { ActivityIndicator, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { COLORS } from '../../constants/scoring';
import { PANEL, RADIUS, SPACING } from '../../constants/theme';
import { symbolLabelVi, vi } from '../../constants/vi';
import { useLiveMarks } from '../../hooks/useLivePrices';
import { useAutoRuleBoard } from '../../hooks/useAutoRuleBoard';
import type { AutoRuleRow, AutoRuleStatus } from '../../services/autoTrade/boardView';
import {
  HOUR_MS,
  type AutoRule,
  type AutoWalletId,
  type CrashBounceRule,
  type TakerFlowRule,
  type WalletRule,
} from '../../services/autoTrade/config';
import { weekStart } from '../../services/autoTrade/takerFlow';
import { runningPnl, type OpenPnl } from '../../services/autoTrade/walletView';
import { useAutoTradeStore } from '../../store/useAutoTradeStore';
import { formatUsdPrice } from '../../utils/formatPrice';
import { formatSignedPercent, formatSignedUsdt } from '../../utils/positionPnl';
import { pnlColor } from '../wallets/WalletSummaryCard';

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

function PairCard({ row, price, pnl }: { row: AutoRuleRow; price?: number; pnl: OpenPnl | null }) {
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
      {pnl ? (
        <View style={styles.rowBetween}>
          <Text style={styles.checkLabel}>Lãi/lỗ (chưa trừ phí)</Text>
          <Text style={[styles.pnl, { color: pnlColor(pnl.usdt) }]}>
            {formatSignedUsdt(pnl.usdt)} ({formatSignedPercent(pnl.percent)})
          </Text>
        </View>
      ) : null}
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

function exitText(rule: Exclude<AutoRule, TakerFlowRule>): string {
  if (rule.kind === 'CRASH_BOUNCE') {
    return `Thoát lệnh: SL dưới đáy ${rule.stopBelowBottom * 100}% cú giảm, TP bằng ${rule.takeProfitOfFall * 100}% cú giảm, giữ tối đa ${rule.maxHoldMs / HOUR_MS} giờ`;
  }
  return rule.kind === 'TREND_4H'
    ? `Thoát lệnh: SL cách ${rule.stopDailyAtr} ATR ngày, dời về hòa vốn khi giá đi đúng hướng ${rule.breakEvenAtr} ATR ngày, hoặc khi xu hướng 4 giờ đổi chiều`
    : `Thoát lệnh: SL đi theo giá tốt nhất, cách ${rule.trailAtr} ATR, không đặt TP, giữ tối đa ${rule.maxHoldMs / HOUR_MS} giờ`;
}

function lastRunText(lastRunAt: number | null): string {
  return lastRunAt == null
    ? 'Chưa nhận được dữ liệu tự động trade từ điện thoại'
    : `Tự động trade trên điện thoại chạy lần cuối: ${clock(lastRunAt)}, ${new Date(lastRunAt).toLocaleDateString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}`;
}

/** V4.1 tự dò trong nền: không có bảng coin, lệnh khớp hiện ở danh sách lệnh bên dưới. */
export function CrashBounceStatus({ rule }: { rule: CrashBounceRule }) {
  const lastRunAt = useAutoTradeStore((s) => s.state?.lastRunAt ?? null);
  const lastError = useAutoTradeStore((s) => s.state?.lastError ?? null);
  const stale = lastRunAt == null || Date.now() - lastRunAt > STALE_RUN_MS;
  return (
    <View style={styles.panel}>
      <Text style={styles.title}>{rule.name}: đang tự dò {rule.symbols.length} đồng</Text>
      <Text style={styles.meta}>
        Mua khi một đồng giảm hơn BTC từ {rule.minDrop * 100}% trong 30 phút rồi quay đầu. Lệnh khớp mới hiện ở bên dưới.
        {rule.minFalling > 1 ? ` Chỉ mua khi ít nhất ${rule.minFalling} đồng cùng rơi, bỏ qua đồng rơi một mình.` : ''}
      </Text>
      <Text style={styles.meta}>{exitText(rule)}</Text>
      <Text style={[styles.meta, stale && styles.warn]}>{lastRunText(lastRunAt)}</Text>
      {lastError ? <Text style={[styles.meta, styles.warn]}>Lỗi lần chạy cuối: {lastError}</Text> : null}
    </View>
  );
}

const day = (ms: number): string =>
  new Date(ms).toLocaleDateString('vi-VN', { day: '2-digit', month: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' });

/** Ví đổi danh sách mỗi tuần: các lệnh đang giữ hiện ở danh sách lệnh bên dưới. */
export function TakerFlowStatus({ rule }: { rule: TakerFlowRule }) {
  const lastRunAt = useAutoTradeStore((s) => s.state?.lastRunAt ?? null);
  const lastError = useAutoTradeStore((s) => s.state?.lastError ?? null);
  const stale = lastRunAt == null || Date.now() - lastRunAt > STALE_RUN_MS;
  const next = weekStart(Date.now()) + 7 * 24 * HOUR_MS;
  return (
    <View style={styles.panel}>
      <Text style={styles.title}>{rule.name}: lần đổi danh sách tới {clock(next)} ngày {day(next)}</Text>
      <Text style={styles.meta}>
        Trong {rule.topCoins} đồng giao dịch nhiều nhất: mua {rule.perSide} đồng được mua chủ động nhiều nhất, tính chung{' '}
        {rule.flowDays.join(', ')} ngày gần đây, bán khống {rule.perSide} đồng ít nhất. Đồng dao động mạnh được đặt ít tiền hơn.
      </Text>
      <Text style={styles.meta}>
        Tránh lệnh xấu: không mua đồng đã tăng quá {rule.maxChase * 100}% trong {rule.chaseDays} ngày, không bán khống đồng
        đã giảm quá mức đó.
      </Text>
      <Text style={styles.meta}>
        Thoát lệnh: khi đồng ra khỏi danh sách tuần mới. Không đặt SL và TP; mức SL hiện ở bảng lệnh là giá mất hết ký quỹ.
      </Text>
      <Text style={[styles.meta, stale && styles.warn]}>{lastRunText(lastRunAt)}</Text>
      {lastError ? <Text style={[styles.meta, styles.warn]}>Lỗi lần chạy cuối: {lastError}</Text> : null}
    </View>
  );
}

interface AutoRuleBoardProps {
  walletId: AutoWalletId;
  walletRule: WalletRule;
  markBySymbol: Record<string, number>;
}

/** Bảng tín hiệu theo đúng một quy tắc tự động trade của ví. */
export function AutoRuleBoard({ walletId, walletRule, markBySymbol }: AutoRuleBoardProps) {
  const rule = walletRule.rule as Exclude<AutoRule, TakerFlowRule>;
  const { rows, candle, loading, refresh, lastRunAt, lastError } = useAutoRuleBoard(walletId, walletRule);
  const wallet = useAutoTradeStore((s) => s.state?.wallets[walletId]);
  const marks = useLiveMarks(markBySymbol);
  const [onlyReady, setOnlyReady] = useState(false);

  const ready = rows.filter((r) => r.status === 'READY');
  const shown = onlyReady ? ready : rows;
  const stale = lastRunAt == null || Date.now() - lastRunAt > STALE_RUN_MS;

  return (
    <View style={styles.panel}>
      <View style={styles.rowBetween}>
        <Text style={styles.title}>Tín hiệu: {rule.name}</Text>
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
          Theo nến {rule.candleMs / HOUR_MS} giờ đóng lúc {clock(candle + rule.candleMs)} · lượt xét
          tiếp theo {clock(candle + 2 * rule.candleMs)}
        </Text>
      ) : null}
      {rule.kind === 'TREND_4H' && rule.addAtGap != null ? (
        <Text style={styles.meta}>
          Vào lệnh khi nến 4 giờ đóng đúng phía EMA50. Nhồi một lần khi EMA50 và EMA200 cách nhau từ {rule.addAtGap} ATR
          ngày và lệnh đầu đang có lãi; lệnh nhồi có SL riêng.
        </Text>
      ) : null}
      <Text style={styles.meta}>{exitText(rule)}</Text>
      <Text style={[styles.meta, stale && styles.warn]}>
        {lastRunText(lastRunAt)}
      </Text>
      {lastError ? <Text style={[styles.meta, styles.warn]}>Lỗi lần chạy cuối: {lastError}</Text> : null}

      <View style={styles.banner}>
        <Text style={styles.bannerText}>
          {ready.length > 0
            ? `🔥 ${ready.length} cặp đạt quy tắc: ${ready
                .map((r) => `${symbolLabelVi(r.symbol)} ${r.direction}`)
                .join(' · ')}`
            : 'Chưa có cặp nào đạt quy tắc này, app đang chờ'}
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
          <PairCard
            key={row.symbol}
            row={row}
            price={marks[row.symbol]}
            pnl={wallet ? runningPnl(wallet, rule.id, row.symbol, marks) : null}
          />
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
  pnl: { fontSize: 14, fontWeight: '800' },
  checkLabel: { fontSize: 12, color: COLORS.textSecondary },
  checkValue: { fontSize: 12, fontWeight: '700', color: COLORS.textSecondary },
  checkOk: { color: COLORS.bullish },
});
