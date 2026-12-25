import type { CapitalStatePersisted } from '../constants/capitalManagement';
import { AUTO_TRADE_CONFIG, AUTO_WALLET_IDS } from './autoTrade/config';
import { storageGetItem, storageSetItem } from './storage';

export const CAPITAL_STATE_STORAGE_KEY = 'ts205_capital_state';

/** Tổng vốn của các ví giả lập khi chưa có lệnh nào. */
export function startingCapitalState(): CapitalStatePersisted {
  const capital = AUTO_TRADE_CONFIG.startCapital * AUTO_WALLET_IDS.length;
  return {
    currentCapital: capital,
    initialCapital: capital,
    lastMilestoneCapital: capital,
    updatedAt: Date.now(),
    milestoneJournal: [],
  };
}

export async function loadCapitalState(): Promise<CapitalStatePersisted | null> {
  const raw = await storageGetItem(CAPITAL_STATE_STORAGE_KEY);
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<CapitalStatePersisted>;
    if (
      typeof parsed.currentCapital !== 'number' ||
      typeof parsed.initialCapital !== 'number' ||
      typeof parsed.lastMilestoneCapital !== 'number'
    ) {
      return null;
    }
    return {
      currentCapital: parsed.currentCapital,
      initialCapital: parsed.initialCapital,
      lastMilestoneCapital: parsed.lastMilestoneCapital,
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
      milestoneJournal: Array.isArray(parsed.milestoneJournal)
        ? parsed.milestoneJournal.filter((x): x is string => typeof x === 'string')
        : [],
    };
  } catch {
    return null;
  }
}

export async function saveCapitalState(state: CapitalStatePersisted): Promise<void> {
  await storageSetItem(CAPITAL_STATE_STORAGE_KEY, JSON.stringify(state));
}
