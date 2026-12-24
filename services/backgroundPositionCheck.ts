/**
 * Nhịp dự phòng cho tự động trade khi dịch vụ nền bị tắt — dùng expo-background-task (Expo SDK 56).
 * Thay cho expo-background-fetch (deprecated); minimumInterval tính bằng phút, tối thiểu 15.
 */
import * as BackgroundTask from 'expo-background-task';
import * as TaskManager from 'expo-task-manager';
import { runAutoTrade } from './autoTrade/runner';

export const BACKGROUND_POSITION_TASK = 'gd1-position-check';

TaskManager.defineTask(BACKGROUND_POSITION_TASK, async () => {
  try {
    await runAutoTrade();
    return BackgroundTask.BackgroundTaskResult.Success;
  } catch (err) {
    console.error('[backgroundPositionCheck] task lỗi:', err);
    return BackgroundTask.BackgroundTaskResult.Failed;
  }
});

export async function registerBackgroundPositionCheck(): Promise<void> {
  const status = await BackgroundTask.getStatusAsync();
  if (status === BackgroundTask.BackgroundTaskStatus.Restricted) {
    console.warn('[backgroundPositionCheck] Background task bị hệ điều hành chặn');
    return;
  }

  const registered = await TaskManager.isTaskRegisteredAsync(BACKGROUND_POSITION_TASK);
  if (registered) return;

  await BackgroundTask.registerTaskAsync(BACKGROUND_POSITION_TASK, {
    minimumInterval: 15,
  });
}

export async function unregisterBackgroundPositionCheck(): Promise<void> {
  const registered = await TaskManager.isTaskRegisteredAsync(BACKGROUND_POSITION_TASK);
  if (!registered) return;
  await BackgroundTask.unregisterTaskAsync(BACKGROUND_POSITION_TASK);
}
