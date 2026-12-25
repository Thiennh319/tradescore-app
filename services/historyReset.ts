import { DRIVE_FILE_NAMES } from '../types/driveSync';
import { persistRemoveItem } from './persistStorage';

/**
 * Bản 2.0.5 bắt đầu lại từ đầu: mọi nơi lưu lịch sử đều dùng khóa mới, nên dữ liệu
 * cũ không bao giờ được đọc lại. Các khóa dưới đây chỉ còn để xóa.
 */
const OLD_HISTORY_KEYS = [
  '@tradescore/v5/trade-journal',
  '@tradescore/v7/full-snapshot',
  '@tradescore/v41_trade_sessions_v1',
  '@tradescore/auto_trade_v1',
  '@tradescore/auto_trade_disk_cursor_v1',
  'capital_state',
  'gd1_trade_journal_v2',
  'gd1_daily_stats_v2',
  'gd1_open_trade',
  'gd1_journal_version',
  'gd1_skipped_setups',
  'gd1_account_history',
  'gd1_locked_plan',
  'gd1_notification_throttle',
  'gd1_recommendation_log',
];
const OLD_INDEXED_DB = 'tradescore-persist-v1';
const OLD_PENDING_UPLOADS = Object.values(DRIVE_FILE_NAMES).map((name) => `@drivesync/pending/${name}`);

/** Xóa lịch sử của các bản trước 2.0.5; gọi lại nhiều lần không ảnh hưởng dữ liệu mới. */
export async function removeOldHistory(): Promise<void> {
  await Promise.all([...OLD_HISTORY_KEYS, ...OLD_PENDING_UPLOADS].map(persistRemoveItem));
  if (typeof indexedDB !== 'undefined') indexedDB.deleteDatabase(OLD_INDEXED_DB);
}
