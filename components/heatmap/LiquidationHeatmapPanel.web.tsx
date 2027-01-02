import { useCallback, useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { COLORS, TRADE_SYMBOLS, type AppTradeSymbol } from '../../constants/scoring';
import { PANEL, RADIUS, SPACING } from '../../constants/theme';
import {
  buildLiquidationMap,
  fetchLiquidationHistory,
  isLiquidationDataUsable,
  PRICE_BIN,
  type LiquidationDataCheck,
  type LiquidationHistory,
  type LiquidationMap,
  type LiquidationZone,
} from '../../services/liquidationMap';
import { formatPrice } from '../../utils/formatPrice';
import { SectionHeader } from '../ui/SectionHeader';

const DAY_OPTIONS = [1, 3, 7, 14] as const;
const REFRESH_MS = 5 * 60_000;
/** Binance thỉnh thoảng bỏ trống vài mốc open interest; tới 1 giờ thì bản đồ không đổi đáng kể. */
const MINOR_OI_GAPS = 12;
/** Dữ liệu quá 30 phút thì ẩn bản đồ, không để nhìn nhầm là giá mới. */
const STALE_MS = 30 * 60_000;
const CHART_HEIGHT = 520;
const FONT = '12px system-ui, sans-serif';
const UP = '#FFFFFF';
const DOWN = '#FF7FA6';
const RAMP = [
  [11, 14, 17],
  [6, 58, 38],
  [0, 112, 72],
  [0, 168, 107],
  [95, 227, 172],
  [226, 255, 241],
] as const;
const RAMP_CSS = `linear-gradient(90deg, ${RAMP.map((c) => `rgb(${c.join()})`).join()})`;

/** Giữ dữ liệu đã tải khi chuyển tab qua lại. */
const cache = new Map<AppTradeSymbol, { at: number; data: LiquidationHistory }>();

const coin = (symbol: string) => symbol.replace('USDT', '');
const signedPct = (v: number) => `${v > 0 ? '+' : ''}${v.toFixed(1)}%`;
const timeLabel = (ms: number) =>
  new Date(ms).toLocaleString('vi-VN', {
    day: '2-digit',
    month: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });

function heatColor(value: number): number[] {
  const v = Math.max(0, Math.min(1, value)) * (RAMP.length - 1);
  const i = Math.min(RAMP.length - 2, Math.floor(v));
  return RAMP[i]!.map((a, k) => a + (RAMP[i + 1]![k]! - a) * (v - i));
}

function paintHeat(map: LiquidationMap): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = map.columns;
  canvas.height = map.rows;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  const image = ctx.createImageData(map.columns, map.rows);
  for (let x = 0; x < map.columns; x++) {
    for (let y = 0; y < map.rows; y++) {
      const color = heatColor((map.cells[x * map.rows + y]! / map.maxCell) ** 0.7);
      image.data.set([...color, 255], ((map.rows - 1 - y) * map.columns + x) * 4);
    }
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}

function HeatmapCanvas({ symbol, map }: { symbol: AppTradeSymbol; map: LiquidationMap }) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const tipRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const tip = tipRef.current;
    if (!canvas || !tip) return;
    const heat = paintHeat(map);
    const { bars, logLow, logHigh } = map;
    const count = bars.length;

    const draw = (hoverX?: number, hoverY?: number) => {
      const ratio = window.devicePixelRatio || 1;
      const width = canvas.clientWidth;
      const height = canvas.clientHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx || width === 0) return;
      canvas.width = width * ratio;
      canvas.height = height * ratio;
      ctx.scale(ratio, ratio);
      const plotW = width - 78;
      const plotH = height - 24;
      const toY = (price: number) => plotH * (1 - (Math.log(price) - logLow) / (logHigh - logLow));
      const toX = (i: number) => (i / count) * plotW;
      ctx.fillStyle = COLORS.background;
      ctx.fillRect(0, 0, width, height);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(heat, 0, 0, plotW, plotH);

      const group = Math.max(1, Math.ceil(count / (plotW / 5)));
      for (let i = 0; i < count; i += group) {
        const part = bars.slice(i, i + group);
        const open = part[0]!.open;
        const close = part[part.length - 1]!.close;
        const top = toY(Math.max(...part.map((b) => b.high)));
        const bottom = toY(Math.min(...part.map((b) => b.low)));
        const bodyTop = toY(Math.max(open, close));
        const body = Math.max(1, Math.abs(toY(open) - toY(close)));
        const x = toX(i);
        const w = Math.max(1.5, toX(group) - 1.5);
        ctx.fillStyle = COLORS.background;
        ctx.fillRect(x + w / 2 - 1.5, top - 1, 3, bottom - top + 2);
        ctx.fillRect(x - 1, bodyTop - 1, w + 2, body + 2);
        ctx.fillStyle = close >= open ? UP : DOWN;
        ctx.fillRect(x + w / 2 - 0.5, top, 1, Math.max(1, bottom - top));
        ctx.fillRect(x, bodyTop, w, body);
      }

      ctx.font = FONT;
      ctx.textBaseline = 'middle';
      ctx.fillStyle = COLORS.textSecondary;
      const lastY = toY(map.lastPrice);
      const ticks = 7;
      for (let k = 0; k < ticks; k++) {
        const y = ((k + 0.5) / ticks) * plotH;
        if (Math.abs(y - lastY) < 18) continue;
        const price = Math.exp(logHigh - (y / plotH) * (logHigh - logLow));
        ctx.fillText(formatPrice(symbol, price), plotW + 6, y);
      }
      ctx.fillStyle = '#FFFFFF';
      for (let x = 0; x < plotW; x += 7) ctx.fillRect(x, lastY - 0.5, 3, 1);
      ctx.fillRect(plotW + 1, lastY - 10, width - plotW - 1, 20);
      ctx.fillStyle = COLORS.background;
      ctx.fillText(formatPrice(symbol, map.lastPrice), plotW + 6, lastY);

      ctx.fillStyle = COLORS.textSecondary;
      ctx.textAlign = 'center';
      const labels = Math.max(2, Math.floor(plotW / 130));
      for (let k = 0; k < labels; k++) {
        const i = Math.floor(((k + 0.5) / labels) * count);
        ctx.fillText(timeLabel(bars[i]!.time), toX(i), plotH + 13);
      }
      ctx.textAlign = 'left';

      if (hoverX == null || hoverY == null || hoverX >= plotW || hoverY >= plotH || hoverX < 0 || hoverY < 0) {
        tip.style.display = 'none';
        return;
      }
      ctx.fillStyle = 'rgba(255,255,255,0.6)';
      ctx.fillRect(hoverX, 0, 1, plotH);
      ctx.fillRect(0, hoverY, plotW, 1);
      const logPrice = logHigh - (hoverY / plotH) * (logHigh - logLow);
      const price = Math.exp(logPrice);
      const row = Math.min(map.rows - 1, Math.max(0, Math.floor((logPrice - logLow) / PRICE_BIN)));
      const column = Math.min(map.columns - 1, Math.floor((hoverX / plotW) * map.columns));
      const bar = bars[Math.min(count - 1, Math.floor((hoverX / plotW) * count))]!;
      const bright = Math.min(100, (map.cells[column * map.rows + row]! / map.maxCell) * 100);
      tip.textContent =
        `${formatPrice(symbol, price)} (${signedPct((price / bar.close - 1) * 100)} so với giá lúc đó)\n` +
        `${timeLabel(bar.time)}, giá ${formatPrice(symbol, bar.close)}\n` +
        `Độ sáng: ${bright.toFixed(0)}/100`;
      tip.style.display = 'block';
      const left = hoverX + 14 + tip.offsetWidth > width ? hoverX - 14 - tip.offsetWidth : hoverX + 14;
      const topPx = hoverY > tip.offsetHeight + 18 ? hoverY - tip.offsetHeight - 12 : hoverY + 14;
      tip.style.left = `${Math.max(2, left)}px`;
      tip.style.top = `${topPx}px`;
    };

    const onMove = (e: PointerEvent) => {
      const box = canvas.getBoundingClientRect();
      draw(e.clientX - box.left, e.clientY - box.top);
    };
    const onLeave = () => draw();
    draw();
    const observer = new ResizeObserver(() => draw());
    observer.observe(canvas);
    canvas.addEventListener('pointermove', onMove);
    canvas.addEventListener('pointerleave', onLeave);
    return () => {
      observer.disconnect();
      canvas.removeEventListener('pointermove', onMove);
      canvas.removeEventListener('pointerleave', onLeave);
    };
  }, [map, symbol]);

  return (
    <div style={{ position: 'relative', height: CHART_HEIGHT, overflow: 'hidden' }}>
      <canvas
        ref={canvasRef}
        role="img"
        aria-label={`Bản đồ nhiệt thanh lý ${coin(symbol)}`}
        style={{ width: '100%', height: '100%', display: 'block' }}
      />
      <div
        ref={tipRef}
        style={{
          position: 'absolute',
          display: 'none',
          pointerEvents: 'none',
          whiteSpace: 'pre',
          background: '#FFFFFF',
          color: COLORS.background,
          font: '13px/1.45 system-ui, sans-serif',
          padding: '6px 9px',
          borderRadius: 5,
        }}
      />
    </div>
  );
}

function ChoiceButton({
  label,
  active,
  onPress,
}: {
  label: string;
  active?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      style={[styles.choice, active && styles.choiceActive]}
    >
      <Text style={[styles.choiceText, active && styles.choiceTextActive]}>{label}</Text>
    </Pressable>
  );
}

function ZoneList({
  title,
  symbol,
  zones,
}: {
  title: string;
  symbol: AppTradeSymbol;
  zones: LiquidationZone[];
}) {
  return (
    <View style={styles.zoneCol}>
      <Text style={styles.zoneTitle}>{title}</Text>
      {zones.length === 0 ? <Text style={styles.muted}>Không có vùng nào trong khung này.</Text> : null}
      {zones.map((z) => (
        <View key={z.price} style={styles.zoneRow}>
          <Text style={styles.zonePrice}>{formatPrice(symbol, z.price)}</Text>
          <Text style={styles.zonePct}>{signedPct(z.distancePct)}</Text>
          <View style={styles.zoneTrack}>
            <View style={[styles.zoneBar, { width: `${Math.max(3, z.strength * 100)}%` }]} />
          </View>
        </View>
      ))}
    </View>
  );
}

/** Chỉ tải và tính khi tab này đang mở. Không ghi gì vào lệnh, ví hay nhật ký. */
export function LiquidationHeatmapPanel() {
  const [symbol, setSymbol] = useState<AppTradeSymbol>('BTCUSDT');
  const [days, setDays] = useState<number>(7);
  const [map, setMap] = useState<LiquidationMap | null>(null);
  const [check, setCheck] = useState<LiquidationDataCheck | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef(0);

  const load = useCallback(
    async (force: boolean) => {
      const id = ++requestRef.current;
      setError(null);
      let hit = cache.get(symbol);
      if (force || !hit || Date.now() - hit.at > REFRESH_MS - 5_000) {
        setLoading(true);
        try {
          hit = { at: Date.now(), data: await fetchLiquidationHistory(symbol, force ? undefined : hit?.data) };
          cache.set(symbol, hit);
        } catch (e) {
          if (id === requestRef.current) setError(e instanceof Error ? e.message : String(e));
        }
      }
      if (id !== requestRef.current) return;
      setLoading(false);
      const usable =
        hit != null && Date.now() - hit.at < STALE_MS && isLiquidationDataUsable(hit.data.check);
      setMap(usable ? buildLiquidationMap(hit!.data, days) : null);
      setCheck(hit ? hit.data.check : null);
    },
    [symbol, days],
  );

  useEffect(() => {
    void load(false);
    const timer = setInterval(() => {
      if (!document.hidden) void load(false);
    }, REFRESH_MS);
    return () => {
      requestRef.current += 1;
      clearInterval(timer);
    };
  }, [load]);

  const changeSymbol = (next: AppTradeSymbol) => {
    if (next === symbol) return;
    setMap(null);
    setCheck(null);
    setSymbol(next);
  };

  const incomplete =
    check != null && (check.missingBars > 0 || check.missingOi > MINOR_OI_GAPS);
  const counts = check
    ? `${check.expectedBars - check.missingBars}/${check.expectedBars} nến 5 phút, ` +
      `${check.expectedOi - check.missingOi}/${check.expectedOi} lần đo open interest`
    : '';
  const status = error
    ? `Không lấy được dữ liệu mới của ${coin(symbol)}: ${error}. ` +
      (map && check
        ? `Bản đồ dưới đây là dữ liệu cũ, tới ${timeLabel(check.lastTime)}. Bấm Tải lại để thử lại.`
        : 'Bấm Tải lại để thử lại.')
    : loading
      ? `Đang tải ${coin(symbol)} từ Binance...`
      : !check
        ? ''
        : !map
          ? `Dữ liệu ${coin(symbol)} thiếu nhiều (${counts}) nên không vẽ bản đồ. Bấm Tải lại để thử lại.`
          : incomplete
            ? `Dữ liệu tới ${timeLabel(check.lastTime)}, có chỗ thiếu: ${counts}. Bản đồ có thể lệch.`
            : `Dữ liệu tới ${timeLabel(check.lastTime)}, ${counts}${
                check.missingOi > 0 ? ` (Binance bỏ trống ${check.missingOi} mốc, không đáng kể)` : ''
              }. Tự tải lại mỗi 5 phút.`;
  const warn = error != null || (!loading && check != null && (!map || incomplete));

  return (
    <View style={styles.panel}>
      <SectionHeader
        title="Bản đồ nhiệt thanh lý"
        subtitle="Vùng càng sáng, ước tính càng nhiều lệnh dễ bị thanh lý ở giá đó. Vùng sáng tắt khi giá quét qua."
        badge="CHỈ ĐỂ XEM"
      />
      <View style={styles.controls}>
        <View style={styles.choices}>
          {TRADE_SYMBOLS.map((s) => (
            <ChoiceButton key={s} label={coin(s)} active={s === symbol} onPress={() => changeSymbol(s)} />
          ))}
        </View>
        <View style={styles.choices}>
          {DAY_OPTIONS.map((d) => (
            <ChoiceButton key={d} label={`${d} ngày`} active={d === days} onPress={() => setDays(d)} />
          ))}
          <ChoiceButton label="Tải lại" onPress={() => void load(true)} />
        </View>
      </View>
      <Text style={[styles.status, warn ? styles.statusError : null]}>{status}</Text>
      {map ? (
        <>
          <HeatmapCanvas symbol={symbol} map={map} />
          <View style={styles.legend}>
            <Text style={styles.muted}>ít</Text>
            <div style={{ width: 120, height: 10, background: RAMP_CSS }} />
            <Text style={styles.muted}>nhiều lệnh dễ bị thanh lý</Text>
            <View style={[styles.swatch, { backgroundColor: UP }]} />
            <Text style={styles.muted}>nến tăng</Text>
            <View style={[styles.swatch, { backgroundColor: DOWN }]} />
            <Text style={styles.muted}>nến giảm</Text>
          </View>
          <View style={styles.zones}>
            <ZoneList title="Vùng mạnh phía trên (SHORT bị thanh lý)" symbol={symbol} zones={map.above} />
            <ZoneList title="Vùng mạnh phía dưới (LONG bị thanh lý)" symbol={symbol} zones={map.below} />
          </View>
        </>
      ) : (
        <View style={styles.placeholder} />
      )}
      <Text style={styles.note}>
        Thử trên 3 năm dữ liệu cũ: giá không bị hút về vùng sáng, và phía sáng hơn chỉ bị chạm trước 50-51% số lần.
        Đừng vào hay đóng lệnh theo bản đồ này. Các ví không dùng nó. Binance không công bố đòn bẩy từng lệnh, nên bản đồ
        giả định 10x (35%), 25x (35%), 50x (20%), 100x (10%), tính từ các lệnh mở trong 29 ngày gần nhất.
        Ngay sau một cú giật rất mạnh, bản đồ kém chắc chắn hơn bình thường.
      </Text>
    </View>
  );
}

const styles = StyleSheet.create({
  panel: { ...PANEL, padding: SPACING.lg },
  controls: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    gap: SPACING.sm,
  },
  choices: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACING.xs },
  choice: {
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    borderRadius: RADIUS.sm,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.background,
  },
  choiceActive: { borderColor: COLORS.accent, backgroundColor: '#F0B90B18' },
  choiceText: { fontSize: 12, fontWeight: '700', color: COLORS.textSecondary },
  choiceTextActive: { color: COLORS.accent },
  status: { fontSize: 12, color: COLORS.textSecondary, marginVertical: SPACING.sm },
  statusError: { color: COLORS.bearish },
  placeholder: { height: CHART_HEIGHT, backgroundColor: COLORS.background },
  legend: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: SPACING.sm,
    marginTop: SPACING.sm,
    marginBottom: SPACING.lg,
  },
  swatch: { width: 8, height: 14, marginLeft: SPACING.sm },
  muted: { fontSize: 12, color: COLORS.textSecondary },
  zones: { flexDirection: 'row', flexWrap: 'wrap', gap: SPACING.xxl },
  zoneCol: { flexGrow: 1, flexBasis: 280 },
  zoneTitle: { fontSize: 13, fontWeight: '700', color: COLORS.textPrimary, marginBottom: SPACING.xs },
  zoneRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    paddingVertical: 6,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  zonePrice: { width: 92, fontSize: 14, fontWeight: '700', color: COLORS.textPrimary },
  zonePct: { width: 56, fontSize: 12, color: COLORS.textSecondary },
  zoneTrack: { flex: 1 },
  zoneBar: { height: 8, borderRadius: 3, backgroundColor: 'rgb(95, 227, 172)' },
  note: { marginTop: SPACING.lg, fontSize: 12, lineHeight: 18, color: COLORS.textSecondary },
});
