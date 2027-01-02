import { SCAN_INTERVAL_MS } from '../constants/scanSchedule';

/** Chờ vài giây sau khi sang phút để Binance chốt xong nến vừa đóng. */
export const BEAT_DELAY_MS = 5_000;
/** Header Date chỉ chính xác tới giây; lệch ít hơn mức này thì coi như đồng hồ đúng. */
const MIN_SKEW_MS = 1_500;

let aheadMs = 0;

/** Đồng hồ máy chạy nhanh hơn Binance bao nhiêu, đọc từ header Date của câu trả lời sẵn có (không gọi thêm). */
export function noteServerDate(date: string | null | undefined, sentAt: number, receivedAt: number): void {
  const server = date ? Date.parse(date) : NaN;
  if (!Number.isFinite(server)) return;
  const ahead = receivedAt - (server + 1_000) - (receivedAt - sentAt);
  aheadMs = ahead > MIN_SKEW_MS ? ahead : 0;
}

/** Giờ máy, đã trừ phần chạy nhanh: không bao giờ coi một nến đang chạy là đã đóng. */
export const marketNow = (): number => Date.now() - aheadMs;

/** Nhịp thứ mấy; mỗi nhịp bắt đầu ngay sau khi nến phút đóng. */
export const beatOf = (ms: number): number => Math.floor((ms - BEAT_DELAY_MS) / SCAN_INTERVAL_MS);

export const msUntilNextBeat = (now: number = marketNow()): number =>
  (beatOf(now) + 1) * SCAN_INTERVAL_MS + BEAT_DELAY_MS - now;
