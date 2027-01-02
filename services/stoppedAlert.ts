import { Platform } from 'react-native';
import {
  APP_STOPPED_CHANNEL_ID,
  dismissLocalNotification,
  scheduleLocalNotification,
} from './localNotification';

/** Trùng với AppStoppedBootReceiver.kt. */
export const STOPPED_ALERT_ID = 'tradescore-app-stopped';
/** App im lặng chừng này thì coi là đã ngừng. */
export const STOPPED_AFTER_MS = 10 * 60_000;
export const HEARTBEAT_MS = 60_000;
/** Dịch vụ nền và màn hình cùng báo nhịp: mỗi phút chỉ dời giờ một lần. */
const MIN_GAP_MS = 45_000;

let lastBeatAt = 0;

/**
 * App đã tắt thì không tự báo được, nên lúc còn chạy app đặt sẵn một thông báo 10 phút sau
 * và cứ mỗi phút dời nó ra xa. App ngừng thì không ai dời nữa và Android tự hiện thông báo.
 * Không gọi từ tác vụ dự phòng của WorkManager: tác vụ đó vẫn chạy khi app đã bị tắt.
 */
export async function noteAppAlive(now: number = Date.now()): Promise<void> {
  if (Platform.OS === 'web' || Math.abs(now - lastBeatAt) < MIN_GAP_MS) return;
  lastBeatAt = now;
  const time = new Date(now).toLocaleTimeString('vi-VN', {
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Ho_Chi_Minh',
  });
  try {
    await scheduleLocalNotification({
      id: STOPPED_ALERT_ID,
      title: 'TradeScore đã ngừng chạy',
      body: `Lệnh không được kiểm tra từ ${time}. Bấm vào đây để mở lại app.`,
      channelId: APP_STOPPED_CHANNEL_ID,
      at: now + STOPPED_AFTER_MS,
    });
    await dismissLocalNotification(STOPPED_ALERT_ID);
  } catch (error) {
    lastBeatAt = 0;
    console.warn('[stoppedAlert] không đặt được thông báo:', error);
  }
}
