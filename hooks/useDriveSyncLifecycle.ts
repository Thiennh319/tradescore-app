import { useEffect } from 'react';
import { Platform } from 'react-native';
import {
  pullFromDrive,
  onSyncStateChange,
  getSyncState,
  schedule12hSync,
  scheduleWebPullFromApk,
  stopScheduler,
  stopWebPullFromApk,
  syncAll,
} from '../services/driveSyncService';
import { exportJournalJsonlAfterWebPull } from '../services/journalJsonlDiskExport';
import { runMarketRawCatchUpExport } from '../services/marketRawCatchUp';
import { exportAutoTradesToDisk } from '../services/autoTrade/diskExport';
import type { SyncState } from '../types/driveSync';
import { useTradeStore } from '../store/useTradeStore';

/** EXE để mở nhiều ngày vẫn phải ghi dữ liệu mới xuống máy, không chỉ lúc khởi động. */
const DISK_EXPORT_INTERVAL_MS = 60 * 60_000;

async function exportToDisk(): Promise<void> {
  await exportJournalJsonlAfterWebPull(useTradeStore.getState().aiTradeJournal).catch((err) =>
    console.warn('[JournalJsonl] export failed (non-critical):', err),
  );
  await exportAutoTradesToDisk().catch((err) =>
    console.warn('[AutoTrade] export failed (non-critical):', err),
  );
  await runMarketRawCatchUpExport().catch((err) =>
    console.warn('[MarketRaw] catch-up failed (non-critical):', err),
  );
}

export function useDriveSyncLifecycle(
  setSyncState: (state: SyncState) => void,
): void {
  const hydrated = useTradeStore((state) => state.hydrated);

  useEffect(() => {
    const unsubscribe = onSyncStateChange((newState) => {
      setSyncState(newState);
    });

    if (Platform.OS !== 'web') {
      if (!hydrated) {
        return () => {
          unsubscribe();
          stopScheduler();
        };
      }

      schedule12hSync();
      console.log('[App] GitHub Gist sync scheduler started (APK upload)');
      void syncAll();
      console.log('[App] GitHub Gist bootstrap upload (APK, after hydrate)');

      return () => {
        unsubscribe();
        stopScheduler();
      };
    }

    if (!hydrated) {
      return () => {
        unsubscribe();
        stopScheduler();
        stopWebPullFromApk();
      };
    }

    const initWebMirror = async () => {
      console.log('[WebApp] Pulling from GitHub Gist (APK master)...');

      const result = await pullFromDrive();

      if (result.success) {
        console.log(
          '[WebApp] Mirror APK:',
          `journal Δ${result.journalMerged},`,
          `positions Δ${result.positionsMerged},`,
          `capital ${result.capitalUpdated ? 'updated' : 'unchanged'}`,
        );
      } else {
        console.warn('[WebApp] Pull failed:', result.error);
      }

      await exportToDisk().catch((err) => console.warn('[Disk] export failed (non-critical):', err));

      scheduleWebPullFromApk();
      console.log('[App] Web APK mirror pull scheduler started');
    };

    void initWebMirror();
    const diskExportTimer = setInterval(() => void exportToDisk(), DISK_EXPORT_INTERVAL_MS);

    return () => {
      clearInterval(diskExportTimer);
      unsubscribe();
      stopScheduler();
      stopWebPullFromApk();
    };
  }, [setSyncState, hydrated]);
}

export function initialDriveSyncState(): SyncState {
  return getSyncState();
}
