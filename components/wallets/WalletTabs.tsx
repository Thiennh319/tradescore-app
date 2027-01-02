import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { COLORS } from '../../constants/scoring';
import { RADIUS, SPACING } from '../../constants/theme';
import { AUTO_WALLET_TAB_IDS, AUTO_WALLETS, type AutoWalletId } from '../../services/autoTrade/config';
import { createWallet, walletCapital } from '../../services/autoTrade/engine';
import { useAutoTradeStore } from '../../store/useAutoTradeStore';

const webPointer = Platform.OS === 'web' ? ({ cursor: 'pointer' } as const) : {};

interface WalletTabsProps {
  value: AutoWalletId;
  onChange: (id: AutoWalletId) => void;
}

/** Các tab ví giả lập, mỗi tab hiện vốn đã chốt. */
export function WalletTabs({ value, onChange }: WalletTabsProps) {
  const auto = useAutoTradeStore((s) => s.state);
  return (
    <View style={styles.row}>
      {AUTO_WALLET_TAB_IDS.map((id) => {
        const { shortName } = AUTO_WALLETS[id];
        const active = id === value;
        const capital = walletCapital(auto?.wallets[id] ?? createWallet());
        return (
          <Pressable
            key={id}
            accessibilityRole="tab"
            accessibilityState={{ selected: active }}
            onPress={() => onChange(id)}
            style={[styles.tab, active && styles.tabActive, webPointer]}
          >
            <Text style={[styles.name, active && styles.nameActive]} numberOfLines={1} adjustsFontSizeToFit>
              {id}. {shortName}
            </Text>
            <Text style={styles.capital}>{capital.toFixed(2)} USDT</Text>
          </Pressable>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACING.sm, marginBottom: SPACING.md },
  tab: {
    flexGrow: 1,
    flexBasis: 130,
    alignItems: 'center',
    gap: 2,
    paddingHorizontal: SPACING.sm,
    paddingVertical: SPACING.sm,
    borderRadius: RADIUS.sm,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surface,
  },
  tabActive: { borderColor: COLORS.accent, backgroundColor: '#F0B90B18' },
  name: { fontSize: 13, fontWeight: '700', color: COLORS.textSecondary },
  nameActive: { color: COLORS.accent },
  capital: { fontSize: 11, color: COLORS.textMuted },
});
