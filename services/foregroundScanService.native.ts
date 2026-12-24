import BackgroundService from 'react-native-background-actions';
import { SCAN_INTERVAL_MS } from '../constants/scanSchedule';
import { runPeriodicTradingWork } from './periodicTradingWork';

const TASK_NAME = 'TradeScorePeriodicScan';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function periodicScanLoop(): Promise<void> {
  await new Promise<void>(async () => {
    while (BackgroundService.isRunning()) {
      try {
        const result = await runPeriodicTradingWork(new Date());
        if (result) {
          await BackgroundService.updateNotification({
            taskDesc: `Tự động trade · theo dõi ${result.rowCount} cặp · cập nhật mỗi phút`,
          });
        }
      } catch (error) {
        console.warn('[foregroundScanService] tick failed:', error);
      }
      await sleep(SCAN_INTERVAL_MS);
    }
  });
}

/** Khởi động foreground service — giữ app quét mỗi phút khi app không bị kill. */
export async function startForegroundScanService(): Promise<void> {
  if (BackgroundService.isRunning()) return;

  await BackgroundService.start(periodicScanLoop, {
    taskName: TASK_NAME,
    taskTitle: 'TradeScore',
    taskDesc: 'Tự động trade đang chạy…',
    taskIcon: {
      name: 'ic_launcher',
      type: 'mipmap',
    },
    color: '#F0B90B',
    foregroundServiceType: ['specialUse'],
  });
}

export async function stopForegroundScanService(): Promise<void> {
  if (!BackgroundService.isRunning()) return;
  await BackgroundService.stop();
}

export function isForegroundScanServiceRunning(): boolean {
  return BackgroundService.isRunning();
}
