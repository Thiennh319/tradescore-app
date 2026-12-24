import type { MarketSnapshot } from '../constants/aiJournal';

/** Số liệu thị trường của lần quét gần nhất, để mọi bảng tín hiệu ghi cùng một bộ số vào nhật ký. */
export type MarketContext = Pick<
  MarketSnapshot,
  'cvdValue' | 'cvdTrend' | 'volumeRatio' | 'btcChangePct' | 'fundingRate' | 'topLSRatio' | 'oiChangePct'
>;

const MAX_AGE_MS = 15 * 60_000;
const cache = new Map<string, { at: number; context: MarketContext }>();

export function rememberMarketContext(symbol: string, context: MarketContext): void {
  cache.set(symbol, { at: Date.now(), context });
}

/** Rỗng khi chưa quét hoặc số liệu đã cũ. */
export function getMarketContext(symbol: string): Partial<MarketContext> {
  const hit = cache.get(symbol);
  return hit && Date.now() - hit.at <= MAX_AGE_MS ? hit.context : {};
}

export function percentChange(current: number, previous: number): number {
  return previous > 0 && Number.isFinite(current) ? ((current - previous) / previous) * 100 : 0;
}
