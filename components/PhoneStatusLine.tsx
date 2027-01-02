import { useEffect, useState } from 'react';
import { StyleSheet, Text } from 'react-native';
import { COLORS } from '../constants/scoring';
import { SPACING } from '../constants/theme';
import { useAutoTradeStore } from '../store/useAutoTradeStore';
import { phoneStatus } from '../utils/phoneStatus';

const LOOK = {
  ok: { color: COLORS.textMuted },
  unknown: { color: COLORS.warning },
  silent: { color: '#FFFFFF', backgroundColor: COLORS.bearish, fontSize: 14, fontWeight: '700' },
} as const;

/** Chỉ có trên web: điện thoại còn gửi dữ liệu hay không. */
export function PhoneStatusLine({ lastSyncTime }: { lastSyncTime: string | null }) {
  const lastRunAt = useAutoTradeStore((s) => s.state?.lastRunAt ?? null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(id);
  }, []);

  const current = Math.max(now, Date.now());
  const status = phoneStatus(lastRunAt, lastSyncTime ? Date.parse(lastSyncTime) : null, current);
  const at =
    lastRunAt == null
      ? 'chưa có'
      : new Date(lastRunAt).toLocaleString('vi-VN', {
          hour: '2-digit',
          minute: '2-digit',
          day: '2-digit',
          month: '2-digit',
          timeZone: 'Asia/Ho_Chi_Minh',
        });
  const text = {
    ok: `Điện thoại đang chạy · cập nhật lúc ${at}`,
    unknown: `Web chưa tải được dữ liệu mới · điện thoại cập nhật lần cuối: ${at}`,
    silent: `Điện thoại ngừng cập nhật từ ${at}. Hãy mở app TradeScore trên điện thoại và kiểm tra mạng.`,
  }[status];
  return <Text style={[styles.line, LOOK[status]]}>{text}</Text>;
}

const styles = StyleSheet.create({
  line: { fontSize: 12, textAlign: 'center', paddingVertical: SPACING.sm, paddingHorizontal: SPACING.lg },
});
