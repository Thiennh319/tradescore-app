import { useAutoTradeStore } from '../../store/useAutoTradeStore';
import { appendDiskJsonlViaBridge, isDiskJsonlBridgeAvailable } from '../journalJsonlBridge';
import { formatJournalJsonlDateVn } from '../journalJsonlExport';
import { persistGetJson, persistSetJson } from '../persistStorage';
import { allTrades } from './engine';

const CURSOR_KEY = '@tradescore/auto_trade_disk_cursor_v2';

/**
 * Web EXE: ghi lệnh mô phỏng mới mở / vừa đóng vào data/auto-trade/.
 * Mỗi lệnh có tối đa hai dòng (OPEN rồi WIN/LOSS); khi đọc, lấy dòng cuối theo id.
 */
export async function exportAutoTradesToDisk(): Promise<number> {
  const state = useAutoTradeStore.getState().state;
  if (!state || !isDiskJsonlBridgeAvailable()) return 0;
  const cursor = (await persistGetJson<Record<string, string>>(CURSOR_KEY)) ?? {};
  const pending = allTrades(state).filter((t) => cursor[t.id] !== t.status);
  if (pending.length === 0) return 0;

  const result = await appendDiskJsonlViaBridge({
    subdir: 'auto-trade',
    filePrefix: 'auto_trade',
    date: formatJournalJsonlDateVn(new Date()),
    lines: pending.map((trade) =>
      JSON.stringify({
        v: 2,
        startedAt: state.startedAt,
        startCapital: state.wallets[trade.walletId].startCapital,
        trade,
      }),
    ),
  });
  if (!result.ok) {
    console.warn('[AutoTrade] Disk append failed:', result.error);
    return 0;
  }
  await persistSetJson(CURSOR_KEY, {
    ...cursor,
    ...Object.fromEntries(pending.map((t) => [t.id, t.status])),
  });
  return pending.length;
}
