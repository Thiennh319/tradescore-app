import { useCallback, useRef, useState } from 'react';
import { SHOW_V41_TAB } from '../constants/platformUi';
import { SCAN_INTERVAL_MS } from '../constants/scanSchedule';
import { isBinanceTrafficBlocked } from '../services/binanceApi';
import { notifyScanMarkPricesUpdated } from './scanMarkPriceBus';
import { useResumeableBinanceInterval } from './useResumeableBinanceInterval';
import { buildRc3ViewModelsFromScan } from '../services/v41/rc3/buildRc3ViewModel';
import type { V41Rc3SignalCardModel } from '../services/v41/rc3/rc3ViewModelTypes';
import {
  DEFAULT_SCAN_SYMBOLS_V41,
  scanV41,
  type SignalRowV41,
} from '../services/v41/scanV41';

type ScanV3V4Fn = (force?: boolean) => void | Promise<void>;

const TIMER_SLACK_MS = 5_000;

const DEFAULT_SYMBOLS: string[] = [...DEFAULT_SCAN_SYMBOLS_V41];

/**
 * Một nhịp quét 60s cho toàn app — giá và dữ liệu thị trường, rồi V4.1 (khi không ẩn).
 * ViewModel build tại biên scan (Task 10) — UI chỉ nhận cards.
 * Interval pauses while Binance 429/418 gate is active.
 */
export function useUnifiedAppScan(
  scanV3V4: ScanV3V4Fn,
  symbols: string[] = DEFAULT_SYMBOLS,
) {
  const scanV3V4Ref = useRef(scanV3V4);
  scanV3V4Ref.current = scanV3V4;
  const symbolsRef = useRef(symbols);
  symbolsRef.current = symbols;

  /** Lúc bắt đầu lượt quét gần nhất. */
  const lastUnifiedRef = useRef(0);
  const runningRef = useRef(false);

  const [v41Rows, setV41Rows] = useState<SignalRowV41[]>([]);
  const [v41Cards, setV41Cards] = useState<V41Rc3SignalCardModel[]>([]);
  const [v41Loading, setV41Loading] = useState(false);
  const [v41LastScannedAt, setV41LastScannedAt] = useState<number | null>(null);

  const runUnifiedScan = useCallback(async (force = false) => {
    if (runningRef.current) return;
    if (isBinanceTrafficBlocked()) return;

    const startedAt = Date.now();
    // Trừ hao vì bộ đếm giờ có thể gọi sớm vài ms, nếu không sẽ bỏ cách một lượt.
    if (!force && startedAt - lastUnifiedRef.current < SCAN_INTERVAL_MS - TIMER_SLACK_MS) {
      return;
    }

    runningRef.current = true;
    lastUnifiedRef.current = startedAt;
    setV41Loading(true);
    try {
      await Promise.resolve(scanV3V4Ref.current(force));
      if (SHOW_V41_TAB) {
        const v41Result = await scanV41(symbolsRef.current);
        setV41Rows(v41Result);
        setV41Cards(buildRc3ViewModelsFromScan(v41Result));
      }
      notifyScanMarkPricesUpdated();
      setV41LastScannedAt(Date.now());
    } finally {
      runningRef.current = false;
      setV41Loading(false);
    }
  }, []);

  useResumeableBinanceInterval(
    () => runUnifiedScan(false),
    SCAN_INTERVAL_MS,
    { runOnMount: true },
  );

  return { runUnifiedScan, v41Rows, v41Cards, v41Loading, v41LastScannedAt };
}
