/**
 * Dữ liệu tăng mãi (nhật ký, bản dự phòng, lệnh của các ví) được lưu mỗi năm một mục riêng.
 * Android chỉ đọc được khoảng 2 MB mỗi mục, và năm đã qua thì không phải ghi lại nữa.
 * Nơi đọc/ghi vẫn thấy một chuỗi JSON nguyên vẹn; dữ liệu lưu kiểu cũ được đọc như thường
 * và tự chuyển sang kiểu này ở lần ghi đầu tiên.
 */
import { AI_JOURNAL_STORAGE_KEYS } from '../constants/aiJournal';
import { AUTO_TRADE_STORAGE_KEY } from './autoTrade/config';

export interface KeyValueStore {
  multiGet(keys: string[]): Promise<readonly (readonly [string, string | null])[]>;
  /** Phải ghi hết hoặc không ghi gì. */
  multiSet(pairs: [string, string][]): Promise<void>;
  multiRemove(keys: string[]): Promise<void>;
}

type Row = Record<string, unknown>;
/** Các danh sách phải tách, theo tên. */
type Lists = Record<string, Row[]>;

interface Layout {
  time: (row: Row) => unknown;
  take: (value: unknown) => { rest: unknown; lists: Lists } | null;
  put: (rest: unknown, lists: Lists) => unknown;
}

interface MainRow {
  yearly: 1;
  /** Đổi sau mỗi lần ghi, để biết có nơi khác vừa ghi hay không. */
  stamp: string;
  years: string[];
  rest: unknown;
  /** Tên các danh sách, kể cả danh sách trống. */
  names: string[];
}

const isRecord = (v: unknown): v is Row => v != null && typeof v === 'object' && !Array.isArray(v);

const journalLayout: Layout = {
  time: (row) => row.timestamp,
  take: (value) => (Array.isArray(value) ? { rest: null, lists: { all: value as Row[] } } : null),
  put: (_rest, lists) => lists.all ?? [],
};

const snapshotLayout: Layout = {
  time: (row) => row.timestamp,
  take: (value) => {
    if (!isRecord(value) || !Array.isArray(value.aiTradeJournal)) return null;
    return { rest: { ...value, aiTradeJournal: [] }, lists: { all: value.aiTradeJournal as Row[] } };
  },
  put: (rest, lists) => ({ ...(rest as Row), aiTradeJournal: lists.all ?? [] }),
};

const walletsLayout: Layout = {
  time: (row) => row.entryTime,
  take: (value) => {
    if (!isRecord(value) || !isRecord(value.wallets)) return null;
    const lists: Lists = {};
    const wallets: Row = {};
    for (const [id, wallet] of Object.entries(value.wallets)) {
      if (!isRecord(wallet) || !Array.isArray(wallet.trades)) return null;
      lists[id] = wallet.trades as Row[];
      wallets[id] = { ...wallet, trades: [] };
    }
    return { rest: { ...value, wallets }, lists };
  },
  put: (rest, lists) => {
    const state = rest as Row & { wallets: Record<string, Row> };
    const wallets: Row = {};
    for (const [id, wallet] of Object.entries(state.wallets)) {
      wallets[id] = { ...wallet, trades: lists[id] ?? [] };
    }
    return { ...state, wallets };
  },
};

const LAYOUTS: Record<string, Layout> = {
  [AI_JOURNAL_STORAGE_KEYS.TRADE_JOURNAL]: journalLayout,
  '@tradescore/v8/full-snapshot': snapshotLayout,
  [AUTO_TRADE_STORAGE_KEY]: walletsLayout,
};

const VIETNAM_OFFSET_MS = 7 * 3_600_000;

function yearOf(time: unknown): string {
  return typeof time === 'number' && Number.isFinite(time)
    ? String(new Date(time + VIETNAM_OFFSET_MS).getUTCFullYear())
    : 'khac';
}

export const partKey = (key: string, year: string): string => `${key}/${year}`;

function parseJson(raw: string | null | undefined): unknown {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

const isMainRow = (v: unknown): v is MainRow => isRecord(v) && v.yearly === 1 && Array.isArray(v.years);

export function createYearlyStorage(store: KeyValueStore) {
  /** Nội dung các mục năm ở lần ghi gần nhất, để không ghi lại năm không đổi. */
  const lastWrite = new Map<string, { stamp: string; parts: Map<string, string> }>();
  const queues = new Map<string, Promise<unknown>>();

  /** Lần ghi sau của cùng một khóa phải đợi lần trước xong thì `lastWrite` mới đúng. */
  function inOrder<T>(key: string, run: () => Promise<T>): Promise<T> {
    const next = (queues.get(key) ?? Promise.resolve()).then(run, run);
    queues.set(key, next.catch(() => undefined));
    return next;
  }

  async function readMain(key: string): Promise<{ raw: string | null; main: MainRow | null }> {
    const [[, raw]] = (await store.multiGet([key])) as [[string, string | null]];
    const value = parseJson(raw);
    return { raw, main: isMainRow(value) ? value : null };
  }

  async function read(key: string): Promise<string | null> {
    const { raw, main } = await readMain(key);
    if (!main) return raw;
    const rows = main.years.length > 0 ? await store.multiGet(main.years.map((y) => partKey(key, y))) : [];
    const lists: Lists = Object.fromEntries(main.names.map((name) => [name, []]));
    for (const [rowKey, text] of rows) {
      const part = parseJson(text);
      // Trả về thiếu một năm thì lần ghi kế tiếp sẽ xóa mất năm đó, nên thà báo lỗi.
      if (!isRecord(part)) throw new Error(`Thiếu dữ liệu ${rowKey}`);
      for (const [name, list] of Object.entries(part as Lists)) (lists[name] ??= []).push(...list);
    }
    return JSON.stringify(LAYOUTS[key]!.put(main.rest, lists));
  }

  async function write(key: string, value: string): Promise<void> {
    const layout = LAYOUTS[key]!;
    const taken = layout.take(parseJson(value));
    if (!taken) {
      await store.multiSet([[key, value]]);
      return;
    }
    const parts = new Map<string, Lists>();
    for (const [name, list] of Object.entries(taken.lists)) {
      for (const row of list) {
        const year = yearOf(layout.time(row));
        const part = parts.get(year) ?? {};
        (part[name] ??= []).push(row);
        parts.set(year, part);
      }
    }
    const years = [...parts.keys()].sort();
    const main: MainRow = {
      yearly: 1,
      stamp: `${Date.now()}-${Math.random()}`,
      years,
      rest: taken.rest,
      names: Object.keys(taken.lists),
    };
    const texts = new Map(years.map((year) => [year, JSON.stringify(parts.get(year))]));

    const { main: onDisk } = await readMain(key);
    const last = lastWrite.get(key);
    const known = last && last.stamp === onDisk?.stamp ? last.parts : new Map<string, string>();
    const changed = years
      .filter((year) => known.get(year) !== texts.get(year))
      .map((year): [string, string] => [partKey(key, year), texts.get(year)!]);
    await store.multiSet([...changed, [key, JSON.stringify(main)]]);
    lastWrite.set(key, { stamp: main.stamp, parts: texts });

    const unused = (onDisk?.years ?? []).filter((year) => !texts.has(year));
    if (unused.length > 0) await store.multiRemove(unused.map((year) => partKey(key, year)));
  }

  async function remove(key: string): Promise<void> {
    const { main } = await readMain(key);
    await store.multiRemove([key, ...(main?.years ?? []).map((year) => partKey(key, year))]);
    lastWrite.delete(key);
  }

  return {
    handles: (key: string): boolean => key in LAYOUTS,
    getItem: (key: string) => inOrder(key, () => read(key)),
    setItem: (key: string, value: string) => inOrder(key, () => write(key, value)),
    removeItem: (key: string) => inOrder(key, () => remove(key)),
  };
}
