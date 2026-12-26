import AsyncStorage from '@react-native-async-storage/async-storage';

import { AUTO_TRADE_STORAGE_KEY } from './autoTrade/config';
import { createYearlyStorage } from './yearlyStorage';

const yearly = createYearlyStorage({
  multiGet: (keys) => AsyncStorage.multiGet(keys),
  multiSet: (pairs) => AsyncStorage.multiSet(pairs),
  multiRemove: (keys) => AsyncStorage.multiRemove(keys),
});

const backendFor = (key: string) => (yearly.handles(key) ? yearly : AsyncStorage);

const NATIVE_READ_RETRIES = 3;
const RETRY_DELAY_MS = 120;

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

export async function storageGetItem(key: string): Promise<string | null> {
  for (let i = 0; i < NATIVE_READ_RETRIES; i++) {
    try {
      return await backendFor(key).getItem(key);
    } catch (error) {
      console.warn(`[storage] getItem lỗi (${key}) lần ${i + 1}:`, error);
      if (i === NATIVE_READ_RETRIES - 1) {
        // Trả về null thì app tưởng chưa có ví và mở lại bốn ví từ 100 đô.
        if (key === AUTO_TRADE_STORAGE_KEY) throw error;
        return null;
      }
      await sleep(RETRY_DELAY_MS * (i + 1));
    }
  }
  return null;
}

export async function storageSetItem(key: string, value: string): Promise<void> {
  try {
    await backendFor(key).setItem(key, value);
  } catch (error) {
    console.error(`[storage] setItem lỗi (${key}):`, error);
    throw error;
  }
}

export async function storageRemoveItem(key: string): Promise<void> {
  try {
    await backendFor(key).removeItem(key);
  } catch (error) {
    console.warn(`[storage] removeItem lỗi (${key}):`, error);
  }
}
