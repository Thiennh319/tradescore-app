import { useCallback, useEffect, useRef, useState } from 'react';
import { DEFAULT_SETTINGS } from '../constants/scoring';
import { loadReadyPairs } from '../services/autoTrade/boardView';
import {
  disableSessionNotifications,
  enableSessionNotifications,
  getNotificationPermissionStatus,
  isNotificationSupported,
  isSessionNotificationsEnabled,
  showSessionCheckNotification,
  type NotificationPermissionStatus,
} from '../services/sessionNotification';
import {
  buildAutoRefreshLockKey,
  getVietnamDateParts,
} from '../store/useTradeStore';

interface UseAutoSessionNotificationArgs {
  autoTriggeredAt: number | null;
  openTradeCount: number;
}

interface UseAutoSessionNotificationResult {
  supported: boolean;
  enabled: boolean;
  permission: NotificationPermissionStatus;
  enable: () => Promise<boolean>;
  disable: () => Promise<void>;
  refresh: () => Promise<void>;
  sendTest: () => Promise<boolean>;
}

/** Gửi thông báo một lần mỗi phiên :02 sau khi quét tự động xong (web + native). */
export function useAutoSessionNotification({
  autoTriggeredAt,
  openTradeCount,
}: UseAutoSessionNotificationArgs): UseAutoSessionNotificationResult {
  const notifiedKeyRef = useRef<string | null>(null);
  const [supported] = useState(isNotificationSupported);
  const [enabled, setEnabled] = useState(false);
  const [permission, setPermission] = useState<NotificationPermissionStatus>('unsupported');

  const refresh = useCallback(async () => {
    setEnabled(await isSessionNotificationsEnabled());
    setPermission(await getNotificationPermissionStatus());
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const enable = useCallback(async () => {
    const ok = await enableSessionNotifications();
    await refresh();
    return ok;
  }, [refresh]);

  const disable = useCallback(async () => {
    await disableSessionNotifications();
    await refresh();
  }, [refresh]);

  const sendTest = useCallback(async () => {
    if (!supported) return false;

    let granted = (await getNotificationPermissionStatus()) === 'granted';
    if (!granted) {
      granted = await enable();
    }
    if (!granted) return false;

    const setups = await loadReadyPairs(Date.now());

    return showSessionCheckNotification(
      {
        time: new Date(),
        setups,
        openTradeCount,
      },
      { force: true },
    );
  }, [openTradeCount, enable, supported]);

  useEffect(() => {
    if (autoTriggeredAt == null) return;

    const key = buildAutoRefreshLockKey(
      getVietnamDateParts(new Date(autoTriggeredAt)),
      DEFAULT_SETTINGS.triggerMinute,
    );
    if (notifiedKeyRef.current === key) return;
    notifiedKeyRef.current = key;

    void loadReadyPairs(autoTriggeredAt)
      .then((setups) =>
        showSessionCheckNotification({ time: new Date(autoTriggeredAt), setups, openTradeCount }),
      )
      .catch((error) => console.warn('[sessionNotification] failed:', error));
  }, [autoTriggeredAt, openTradeCount]);

  return { supported, enabled, permission, enable, disable, refresh, sendTest };
}
