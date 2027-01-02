import { StyleSheet, Text, View } from 'react-native';
import { COLORS } from '../../constants/scoring';
import { PANEL, SPACING } from '../../constants/theme';
import {
  AUTO_WALLETS,
  type AutoWalletId,
} from '../../services/autoTrade/config';
import { createWallet } from '../../services/autoTrade/engine';
import { percentOf, summarizeWallet, walletPositions } from '../../services/autoTrade/walletView';
import { useLiveMarks } from '../../hooks/useLivePrices';
import { useAutoTradeStore } from '../../store/useAutoTradeStore';
import { formatUsdPrice } from '../../utils/formatPrice';
import { formatSignedPercent, formatSignedUsdt } from '../../utils/positionPnl';
import { LivePriceTag } from './LivePriceTag';

export const pnlColor = (value: number): string => {
  if (Math.abs(value) < 0.005) return COLORS.textPrimary;
  return value > 0 ? COLORS.bullish : COLORS.bearish;
};

function Stat({ label, value, color }: { label: string; value: string; color?: string }) {
  return (
    <View style={styles.stat}>
      <Text style={styles.label}>{label}</Text>
      <Text style={[styles.value, color ? { color } : null]}>{value}</Text>
    </View>
  );
}

interface WalletSummaryCardProps {
  walletId: AutoWalletId;
  markBySymbol?: Record<string, number>;
}

/** Vốn và lãi/lỗ của một ví; dùng ở tab Tín hiệu và trang Cài đặt. */
export function WalletSummaryCard({ walletId, markBySymbol }: WalletSummaryCardProps) {
  const wallet = useAutoTradeStore((s) => s.state?.wallets[walletId]) ?? createWallet();
  const { name, rules } = AUTO_WALLETS[walletId];
  const marks = useLiveMarks(markBySymbol);
  const s = summarizeWallet(wallet, Date.now(), marks);
  const positions = walletPositions(wallet, marks);
  const sizes = rules
    .map(({ rule, marginRatio, addMarginRatio, leverage }) => {
      if (rule.kind === 'TAKER_FLOW') {
        return `trung bình ${marginRatio * 100}% vốn, ${rule.perSide} lệnh mua và ${rule.perSide} lệnh bán khống, đòn bẩy ${leverage}x`;
      }
      const add = addMarginRatio ? `, nhồi một lần ${addMarginRatio * 100}% vốn` : '';
      const size = `${marginRatio * 100}% vốn${add}, đòn bẩy ${leverage}x`;
      return rules.length > 1 ? `${rule.shortName} ${size}` : size;
    })
    .join('; ');

  return (
    <View style={styles.panel}>
      <Text style={styles.title}>{name}</Text>
      {s.openCount > 0 ? <LivePriceTag /> : null}
      <View style={styles.grid}>
        <Stat label="Vốn hiện tại" value={`${s.capital.toFixed(2)} USDT`} />
        <Stat
          label={`Từ lúc bắt đầu (${s.startCapital} USDT)`}
          value={`${formatSignedUsdt(s.pnl)} (${formatSignedPercent(percentOf(s.pnl, s.startCapital), 1)})`}
          color={pnlColor(s.pnl)}
        />
        <Stat
          label="7 ngày qua"
          value={`${formatSignedUsdt(s.pnl7d)} (${formatSignedPercent(percentOf(s.pnl7d, s.capital7dAgo), 1)})`}
          color={pnlColor(s.pnl7d)}
        />
        <Stat
          label={`${s.openCount} lệnh đang mở, nếu đóng ngay (đã trừ phí)`}
          value={
            s.openCount > 0
              ? `${formatSignedUsdt(s.openPnl)} (${formatSignedPercent(percentOf(s.openPnl, s.openMargin))})`
              : formatSignedUsdt(s.openPnl)
          }
          color={pnlColor(s.openPnl)}
        />
      </View>
      <Text style={styles.meta}>
        Ký quỹ mỗi lệnh: {sizes} · còn trống {s.freeCapital.toFixed(2)} USDT
      </Text>
      {positions.map((p) => (
        <Text key={`${p.symbol}-${p.direction}`} style={styles.meta}>
          Vị thế {p.direction} {p.symbol.replace('USDT', '')}: giá vào {formatUsdPrice(p.symbol, p.entryPrice)}, thanh lý
          ở {formatUsdPrice(p.symbol, p.liquidationPrice)}
          {p.orderCount > 1 ? ` (gộp ${p.orderCount} lệnh)` : ''}, lãi/lỗ{' '}
          <Text style={{ color: pnlColor(p.pnl.usdt) }}>
            {formatSignedUsdt(p.pnl.usdt)} ({formatSignedPercent(p.pnl.percent)})
          </Text>
        </Text>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { ...PANEL, padding: SPACING.lg, gap: SPACING.sm, marginBottom: SPACING.md },
  title: { fontSize: 15, fontWeight: '800', color: COLORS.textPrimary },
  grid: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACING.md },
  stat: { flexGrow: 1, flexBasis: 140, gap: 2 },
  label: { fontSize: 11, color: COLORS.textSecondary },
  value: { fontSize: 14, fontWeight: '800', color: COLORS.textPrimary },
  meta: { fontSize: 11, color: COLORS.textSecondary },
});
