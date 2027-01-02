import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildLiquidationMap, fetchLiquidationHistory, isLiquidationDataUsable, type LiquidationBar } from './liquidationMap';

const STEP = 300_000;
const bar = (i: number, p: number, oi: number, over: Partial<LiquidationBar> = {}): LiquidationBar => ({
  time: i * STEP, open: p, high: p * 1.0005, low: p * 0.9995, close: p, volume: 10, takerBuy: 5, oi, ...over,
});

describe('buildLiquidationMap', () => {
  it('đặt vùng thanh lý đúng khoảng cách theo đòn bẩy, đủ hai phía', () => {
    const bars = Array.from({ length: 96 }, (_, i) => bar(i, 100, i < 10 ? 1000 : 1050));
    const m = buildLiquidationMap({ symbol: 'BTCUSDT', startOi: 1000, bars }, 1);
    const near = (list: { distancePct: number }[], d: number) => list.some((z) => Math.abs(z.distancePct - d) < 0.25);
    for (const d of [3.6, 1.6]) {
      expect(near(m.above, d)).toBe(true);
      expect(near(m.below, -d)).toBe(true);
    }
  });
  it('xóa vùng khi giá quét qua, và không có gì khi OI không tăng', () => {
    const bars = Array.from({ length: 96 }, (_, i) => bar(i, 100, i < 10 ? 1000 : 1050));
    bars[90] = bar(90, 100, 1050, { high: 105 });
    const m = buildLiquidationMap({ symbol: 'BTCUSDT', startOi: 1000, bars }, 1);
    expect(m.above.every((z) => z.distancePct > 4.5)).toBe(true);
    const flat = buildLiquidationMap({ symbol: 'BTCUSDT', startOi: 1000, bars: bars.map((b) => ({ ...b, oi: 1000 })) }, 1);
    expect([...flat.above, ...flat.below]).toEqual([]);
  });
});

describe('fetchLiquidationHistory', () => {
  afterEach(() => vi.unstubAllGlobals());
  it('ghép nến với OI lúc đóng nến, gọi ít lượt và báo lỗi khi Binance từ chối', async () => {
    const now = 1_798_895_700_000;
    const urls: string[] = [];
    let drop = 0;
    vi.stubGlobal('fetch', async (u: string) => {
      urls.push(String(u));
      if (String(u).endsWith('/time')) return new Response(JSON.stringify({ serverTime: now }));
      const q = new URL(String(u)).searchParams;
      const rows: unknown[] = [];
      for (let t = Number(q.get('startTime')); t <= Number(q.get('endTime')); t += STEP) {
        if (!String(u).includes('klines') && t >= now - 50 * STEP && t < now - (50 - drop) * STEP) continue;
        rows.push(String(u).includes('klines') ? [t, '1', '2', '0.5', '1.5', '10', 0, 0, 0, '4'] : { timestamp: t, sumOpenInterest: String(t / STEP) });
      }
      return new Response(JSON.stringify(rows));
    });
    const h = await fetchLiquidationHistory('BTCUSDT');
    expect(h.check).toEqual({ expectedBars: 8352, missingBars: 0, expectedOi: 8352, missingOi: 0, lastTime: now });
    expect(h.bars).toHaveLength(29 * 288);
    expect(h.bars.every((b) => b.oi === b.time / STEP + 1)).toBe(true);
    expect(h.startOi).toBe(h.bars[0]!.time / STEP);
    expect(urls.length).toBeLessThanOrEqual(26);
    const before = urls.length;
    const again = await fetchLiquidationHistory('BTCUSDT', h);
    expect(urls.length - before).toBe(3);
    expect(again.bars).toEqual(h.bars);
    expect(again.check).toEqual(h.check);
    drop = 20;
    const some = await fetchLiquidationHistory('BTCUSDT');
    expect(some.check.missingOi).toBe(20);
    expect(isLiquidationDataUsable(some.check)).toBe(true);
    expect(isLiquidationDataUsable({ ...some.check, missingOi: 200 })).toBe(false);
    expect(isLiquidationDataUsable({ ...some.check, missingBars: 200 })).toBe(false);
    vi.stubGlobal('fetch', async () => new Response('{}', { status: 400 }));
    await expect(fetchLiquidationHistory('BTCUSDT')).rejects.toThrow('400');
  });
});
