import { StyleSheet, Text } from 'react-native';
import { COLORS } from '../../constants/scoring';
import { useLivePriceStore } from '../../services/livePriceStream';

/** Cho biết giá đang chạy trực tiếp hay chỉ cập nhật mỗi phút. */
export function LivePriceTag() {
  const live = useLivePriceStore((s) => s.live);
  return (
    <Text style={[styles.tag, { color: live ? COLORS.bullish : COLORS.warning }]}>
      {live ? '● Giá trực tiếp từ Binance' : '● Đang nối giá trực tiếp, tạm dùng giá mỗi phút'}
    </Text>
  );
}

const styles = StyleSheet.create({ tag: { fontSize: 11, fontWeight: '700' } });
