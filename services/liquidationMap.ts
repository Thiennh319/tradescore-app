/**
 * Bản đồ nhiệt thanh lý ƯỚC TÍNH (chỉ để xem, không đưa vào quy tắc hay lệnh nào).
 * Open interest tăng = có lệnh mới ở giá đó; giả định tỷ lệ đòn bẩy rồi suy ra giá thanh lý.
 */
import { BINANCE_BASE_URL, type AppTradeSymbol } from '../constants/scoring';
import { binancePublicFetch } from './binanceApi';

/** Nến 5 phút: nến 15 phút làm mất các lệnh mở giữa lúc giá giật mạnh, bản đồ sau đó bị sai. */
const STEP_MS = 5 * 60_000;
const BARS_PER_DAY = 288;
/** Binance chỉ giữ open interest khoảng 30 ngày. */
const HISTORY_MS = 29 * 24 * 60 * 60_000;
const LEVERAGES = [10, 25, 50, 100] as const;
const LEVERAGE_SHARES = [0.35, 0.35, 0.2, 0.1] as const;
/** Mỗi ô giá cao 0,1%. */
export const PRICE_BIN = 0.001;

export interface LiquidationBar {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  takerBuy: number;
  /** Open interest lúc đóng nến. */
  oi: number;
}

/** Kết quả đếm dữ liệu thiếu, để tab báo rõ thay vì vẽ bản đồ sai. */
export interface LiquidationDataCheck {
  expectedBars: number;
  missingBars: number;
  expectedOi: number;
  /** Không tính mốc mới nhất, vì Binance công bố mốc này trễ vài phút. */
  missingOi: number;
  /** Lúc đóng cây nến cuối cùng lấy được. */
  lastTime: number;
}

export interface LiquidationHistory {
  symbol: AppTradeSymbol;
  startOi: number;
  bars: LiquidationBar[];
  check: LiquidationDataCheck;
  /** Giữ để lần sau chỉ tải thêm phần mới. */
  raw: { klines: (string | number)[][]; oiAt: Map<number, number> };
}

/** Thiếu hơn 2% nến hoặc open interest thì không vẽ. */
const MAX_MISSING_SHARE = 0.02;

export function isLiquidationDataUsable(check: LiquidationDataCheck): boolean {
  return (
    check.missingBars <= check.expectedBars * MAX_MISSING_SHARE &&
    check.missingOi <= check.expectedOi * MAX_MISSING_SHARE
  );
}

export interface LiquidationZone {
  price: number;
  /** % so với giá hiện tại. */
  distancePct: number;
  /** 0..1, so với vùng mạnh nhất. */
  strength: number;
}

export interface LiquidationMap {
  bars: LiquidationBar[];
  columns: number;
  rows: number;
  /** columns x rows, hàng 0 là giá thấp nhất. */
  cells: Float32Array;
  maxCell: number;
  logLow: number;
  logHigh: number;
  lastPrice: number;
  above: LiquidationZone[];
  below: LiquidationZone[];
}

async function getJson<T>(path: string): Promise<T> {
  const response = await binancePublicFetch(`${BINANCE_BASE_URL}${path}`);
  if (!response.ok) throw new Error(`Binance trả về lỗi ${response.status}`);
  return (await response.json()) as T;
}

/** Một mốc open interest nhảy quá 5% rồi về lại ngay là số liệu lỗi; nhảy thật thì giữ nguyên. */
function removeOiSpikes(values: number[]): number[] {
  const out = [...values];
  for (let i = 1; i < out.length - 1; i++) {
    const prev = out[i - 1]!;
    if (Math.abs(out[i]! / prev - 1) <= 0.05) continue;
    const back = [1, 2, 3].find((k) => i + k < out.length && Math.abs(out[i + k]! / prev - 1) < 0.0167);
    if (back) for (let k = 0; k < back; k++) out[i + k] = prev;
  }
  return out;
}

/**
 * Gọi lần lượt từng lượt để không chiếm chỗ của phần quét giá trong app.
 * Có `previous` thì chỉ tải thêm phần mới (và 1 giờ gối đầu).
 */
export async function fetchLiquidationHistory(
  symbol: AppTradeSymbol,
  previous?: LiquidationHistory,
): Promise<LiquidationHistory> {
  // Lấy giờ của Binance, để đồng hồ máy tính chạy sai cũng không làm lệch dữ liệu.
  const { serverTime: now } = await getJson<{ serverTime: number }>('/fapi/v1/time');
  const end = Math.floor(now / STEP_MS) * STEP_MS;
  const start = end - HISTORY_MS;
  const klines = (previous?.raw.klines ?? []).filter((k) => Number(k[0]) >= start);
  const keep = klines.length > 0 ? Number(klines[klines.length - 1]![0]) - 12 * STEP_MS : start;
  const loadFrom = Math.max(start, Math.min(keep, end - STEP_MS));
  while (klines.length > 0 && Number(klines[klines.length - 1]![0]) >= loadFrom) klines.pop();
  for (let from = loadFrom; from < end; from += 1400 * STEP_MS) {
    const to = Math.min(end, from + 1400 * STEP_MS) - 1;
    klines.push(
      ...(await getJson<(string | number)[][]>(
        `/fapi/v1/klines?symbol=${symbol}&interval=5m&startTime=${from}&endTime=${to}&limit=1500`,
      )),
    );
  }
  const oiAt = new Map([...(previous?.raw.oiAt ?? [])].filter(([t]) => t >= start && t < loadFrom));
  for (let from = loadFrom; from <= end; from += 480 * STEP_MS) {
    const to = Math.min(end, from + 479 * STEP_MS);
    const rows = await getJson<{ timestamp: number; sumOpenInterest: string }[]>(
      `/futures/data/openInterestHist?symbol=${symbol}&period=5m&startTime=${from}&endTime=${to}&limit=500`,
    );
    for (const row of rows) {
      oiAt.set(Math.round(row.timestamp / STEP_MS) * STEP_MS, Number(row.sumOpenInterest));
    }
  }
  const firstOi = oiAt.get(start) ?? oiAt.values().next().value;
  if (firstOi == null || klines.length === 0) throw new Error('Binance không trả về dữ liệu');
  let oi = firstOi;
  const closes = removeOiSpikes(
    klines.map((k) => (oi = oiAt.get(Number(k[0]) + STEP_MS) ?? oi)),
  );
  const bars = klines.map((k, i): LiquidationBar => {
    const time = Number(k[0]);
    if (![k[1], k[2], k[3], k[4], k[5], k[9]].every((v) => Number.isFinite(Number(v)))) {
      throw new Error('Binance trả về nến bị hỏng');
    }
    return {
      time,
      open: Number(k[1]),
      high: Number(k[2]),
      low: Number(k[3]),
      close: Number(k[4]),
      volume: Number(k[5]),
      takerBuy: Number(k[9]),
      oi: closes[i]!,
    };
  });
  const expectedBars = HISTORY_MS / STEP_MS;
  const times = new Set(bars.map((b) => b.time));
  let missingBars = 0;
  let missingOi = 0;
  for (let t = start; t < end; t += STEP_MS) {
    if (!times.has(t)) missingBars += 1;
    if (!oiAt.has(t)) missingOi += 1;
  }
  return {
    symbol,
    startOi: firstOi,
    bars,
    raw: { klines, oiAt },
    check: {
      expectedBars,
      missingBars,
      expectedOi: expectedBars,
      missingOi,
      lastTime: bars[bars.length - 1]!.time + STEP_MS,
    },
  };
}

export function buildLiquidationMap(
  history: Pick<LiquidationHistory, 'symbol' | 'startOi' | 'bars'>,
  days: number,
): LiquidationMap {
  const all = history.bars;
  const visible = Math.min(all.length, days * BARS_PER_DAY);
  const first = all.length - visible;
  const mmr = history.symbol === 'BTCUSDT' || history.symbol === 'ETHUSDT' ? 0.004 : 0.006;
  let low = Infinity;
  let high = 0;
  let visLow = Infinity;
  let visHigh = 0;
  all.forEach((b, i) => {
    low = Math.min(low, b.low);
    high = Math.max(high, b.high);
    if (i >= first) {
      visLow = Math.min(visLow, b.low);
      visHigh = Math.max(visHigh, b.high);
    }
  });
  const base = Math.log(low) - 0.15;
  const size = Math.ceil((Math.log(high) + 0.15 - base) / PRICE_BIN) + 1;
  const bin = (price: number) => Math.floor((Math.log(price) - base) / PRICE_BIN);
  const longs = new Float64Array(size);
  const shorts = new Float64Array(size);
  const pad = Math.max(0.05, 0.25 * Math.log(visHigh / visLow));
  const rowLow = Math.max(0, bin(visLow * Math.exp(-pad)));
  const rowHigh = Math.min(size - 1, bin(visHigh * Math.exp(pad)));
  const rows = rowHigh - rowLow + 1;
  const every = Math.max(1, Math.round(visible / 480));
  const columns = Math.ceil(visible / every);
  const cells = new Float32Array(columns * rows);
  let scale = 1;
  let prevOi = history.startOi;

  all.forEach((b, t) => {
    const change = b.oi - prevOi;
    const buyShare = b.volume > 0 ? b.takerBuy / b.volume : 0.5;
    const lowBin = bin(b.low);
    const highBin = bin(b.high);
    for (let i = lowBin; i <= highBin; i++) {
      longs[i] = 0;
      shorts[i] = 0;
    }
    if (change < 0) scale *= 1 + change / prevOi;
    if (change > 0) {
      const price = (b.high + b.low + b.close) / 3;
      LEVERAGES.forEach((lev, k) => {
        const amount = (change * LEVERAGE_SHARES[k]!) / scale;
        const longBin = bin(price * (1 - 1 / lev + mmr));
        const shortBin = bin(price * (1 + 1 / lev - mmr));
        if (longBin >= 0 && longBin < lowBin) longs[longBin]! += amount * buyShare;
        if (shortBin < size && shortBin > highBin) shorts[shortBin]! += amount * (1 - buyShare);
      });
    }
    prevOi = b.oi;
    if (t < first || ((t - first) % every !== every - 1 && t !== all.length - 1)) return;
    const column = Math.floor((t - first) / every);
    for (let y = 0; y < rows; y++) {
      let sum = 0;
      for (let k = -2; k <= 2; k++) {
        const i = rowLow + y + k;
        if (i >= 0 && i < size) sum += (longs[i]! + shorts[i]!) * (3 - Math.abs(k));
      }
      cells[column * rows + y] = (sum * scale) / 9;
    }
  });

  const filled = cells.filter((v) => v > 0).sort();
  const lastPrice = all[all.length - 1]!.close;
  const logLow = base + rowLow * PRICE_BIN;
  const zones = (side: 1 | -1) => {
    const found: { price: number; distancePct: number; mass: number; y: number }[] = [];
    for (let y = 3; y < rows - 3; y++) {
      const price = Math.exp(logLow + (y + 0.5) * PRICE_BIN);
      const distancePct = (price / lastPrice - 1) * 100;
      if (side * distancePct < 0.3) continue;
      let mass = 0;
      for (let k = -3; k <= 3; k++) mass += cells[(columns - 1) * rows + y + k]!;
      if (mass > 0) found.push({ price, distancePct, mass, y });
    }
    found.sort((a, b) => b.mass - a.mass);
    const picked: typeof found = [];
    for (const z of found) {
      if (picked.length === 4) break;
      if (picked.every((p) => Math.abs(p.y - z.y) > 8)) picked.push(z);
    }
    return picked.sort((a, b) => Math.abs(a.distancePct) - Math.abs(b.distancePct));
  };
  const up = zones(1);
  const down = zones(-1);
  const top = Math.max(...[...up, ...down].map((z) => z.mass), Number.MIN_VALUE);
  const toZone = (z: (typeof up)[number]): LiquidationZone => ({
    price: z.price,
    distancePct: z.distancePct,
    strength: z.mass / top,
  });
  return {
    bars: all.slice(first),
    columns,
    rows,
    cells,
    maxCell: filled[Math.floor(filled.length * 0.995)] || 1,
    logLow,
    logHigh: base + (rowHigh + 1) * PRICE_BIN,
    lastPrice,
    above: up.map(toZone),
    below: down.map(toZone),
  };
}
