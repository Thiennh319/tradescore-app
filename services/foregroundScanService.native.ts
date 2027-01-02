import BackgroundService from 'react-native-background-actions';
import { msUntilNextBeat } from './marketClock';
import { runPeriodicTradingWork } from './periodicTradingWork';
import { HEARTBEAT_MS, noteAppAlive } from './stoppedAlert';

const TASK_NAME = 'TradeScorePeriodicScan';

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function periodicScanLoop(): Promise<void> {
  await new Promise<void>(async () => {
    // Nhịp riêng: lúc mạng chậm một lượt quét có thể kéo dài, app vẫn đang chạy chứ không phải đã ngừng.
    void noteAppAlive();
    const heartbeat = setInterval(() => void noteAppAlive(), HEARTBEAT_MS);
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
      // Canh ngay sau khi nến phút đóng: vẫn mỗi phút một lượt, nhưng lệnh mới vào sát giờ đóng nến.
      await sleep(msUntilNextBeat());
    }
    clearInterval(heartbeat);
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
