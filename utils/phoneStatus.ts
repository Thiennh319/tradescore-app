/** Điện thoại gửi dữ liệu mỗi phút; im quá lâu thì coi như app trên đó đã ngừng hoặc mất mạng. */
export const PHONE_SILENT_MS = 10 * 60_000;
/** Web tải dữ liệu mỗi phút; quá lâu không tải được thì chưa biết điện thoại còn chạy hay không. */
export const WEB_OFFLINE_MS = 5 * 60_000;

export type PhoneStatus = 'ok' | 'silent' | 'unknown';

/** So với lần web tải dữ liệu gần nhất, không so với giờ hiện tại: máy tính vừa mở lại sau khi ngủ thì không báo nhầm. */
export function phoneStatus(lastRunAt: number | null, lastSyncAt: number | null, now: number): PhoneStatus {
  if (lastRunAt == null || lastSyncAt == null || now - lastSyncAt > WEB_OFFLINE_MS) return 'unknown';
  return lastSyncAt - lastRunAt > PHONE_SILENT_MS ? 'silent' : 'ok';
}
