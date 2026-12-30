import type { AiTradeJournalEntry } from '../constants/aiJournal';

export function formatJournalTime(ts: number): string {
  return new Date(ts).toLocaleString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** Giờ đóng của lệnh đã kết thúc; null khi lệnh còn chạy, còn chờ hoặc không ghi giờ. */
export function journalCloseTime({ outcome }: AiTradeJournalEntry): string | null {
  if (outcome.status === 'OPEN' || outcome.status === 'PENDING') return null;
  return outcome.exitTimestamp ? formatJournalTime(outcome.exitTimestamp) : null;
}
