import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StatusBar } from 'expo-status-bar';
import { Alert, Platform, Pressable, SafeAreaView, ScrollView, StyleSheet, Text, View } from 'react-native';
import { AppHydrationGate } from './components/AppHydrationGate';
import { ErrorBoundary } from './components/ErrorBoundary';
import { RealTimeClock } from './components/RealTimeClock';
import { HeaderBar } from './components/dashboard/HeaderBar';
import {
  TradeAppDisabledOverlay,
  useTradeAppKeyboardLock,
} from './components/dashboard/TradeAppDisabledOverlay';
import { WalletClosedTrades } from './components/wallets/WalletClosedTrades';
import { WalletSummaryCard } from './components/wallets/WalletSummaryCard';
import { WalletTabs } from './components/wallets/WalletTabs';
import { AUTO_WALLETS, type AutoWalletId } from './services/autoTrade/config';
import { AutoRuleBoard, CrashBounceStatus, TakerFlowStatus } from './components/dashboard/AutoRuleBoard';
import { V41BoardRC3 } from './components/v41/V41BoardRC3';
import { LiquidationHeatmapPanel } from './components/heatmap/LiquidationHeatmapPanel';
import { ActiveTradesPanel } from './components/journal/ActiveTradesPanel';
import { MilestoneUpgradeModal } from './components/capital/MilestoneUpgradeModal';
import { SettingsScreen } from './screens/SettingsScreen';
import { runAutoTrade } from './services/autoTrade/runner';
import { countJournalOrders } from './services/journalService';
import { IS_APK_THIN_CLIENT, IS_DESKTOP_ANALYSIS_UI, SHOW_V41_TAB } from './constants/platformUi';
import {
  COLORS,
  DEFAULT_SETTINGS,
  type AnalysisTimeframe,
  type AppTradeSymbol,
  type MarketRegime,
} from './constants/scoring';
import { RADIUS, SPACING } from './constants/theme';
import { vi } from './constants/vi';
import { useAutoSessionNotification } from './hooks/useAutoSessionNotification';
import { usePriceLevelAlerts } from './hooks/usePriceLevelAlerts';
import { usePendingOrderFill } from './hooks/usePendingOrderFill';
import { useMarketAnalysis } from './hooks/useMarketAnalysis';
import { useSignalBoard } from './hooks/useSignalBoard';
import { useUnifiedAppScan } from './hooks/useUnifiedAppScan';
import { useWebLivePrices } from './hooks/useWebLivePrices';
import { msUntilNextBeat } from './services/marketClock';
import { noteAppAlive } from './services/stoppedAlert';
import { PhoneStatusLine } from './components/PhoneStatusLine';
import { useLivePriceStream } from './hooks/useLivePrices';
import { useV41TradeSessionAdviser } from './hooks/useV41TradeSessionAdviser';
import { WhaleRadarToast } from './components/WhaleRadarToast';
import { useWhaleRadar } from './hooks/useWhaleRadar';
import { useWebVisibilityRescan } from './hooks/useWebVisibilityRescan';
import { useResponsiveLayout } from './hooks/useResponsiveLayout';
import { SessionNotificationToggle } from './components/SessionNotificationToggle';
import { startForegroundScanService } from './services/foregroundScanService';
import { installNotificationHandler } from './services/localNotification';
import { requestNotificationPermission } from './services/notificationService';
import { registerBackgroundPositionCheck } from './tasks/backgroundPositionTask';
import { syncBackgroundSessionTaskRegistration } from './services/sessionNotification';
import { registerWebPersistGuard } from './services/webPersistGuard';
import { registerNativePersistGuard } from './services/nativePersistGuard';
import { registerWebTabSync } from './services/webDataSync';
import { computeDailyLossUsdt, derivePsychology, startAutoRefresh, toScoringPsychologyChecklist, useTradeStore } from './store/useTradeStore';
import {
  registerV41DriveSyncBridge,
  useV41TradeSessionStore,
} from './store/useV41TradeSessionStore';
import { useTradeAppState } from './store/useTradeAppState';
import {
  initialDriveSyncState,
  useDriveSyncLifecycle,
} from './hooks/useDriveSyncLifecycle';
import { pullFromDrive, syncAll } from './services/driveSyncService';
import type { SyncState } from './types/driveSync';
import { JournalScreen } from './screens/JournalScreen';
import {
  loadScoringPanels,
  saveScoringPanels,
  type ScoringPanelKey,
} from './components/dashboard/ScoringVisibilityBar';

type AppTab = 'signals' | 'liquidation' | 'journal' | 'settings';

const DESKTOP_TABS: readonly { id: AppTab; label: string; shortLabel: string }[] = [
  { id: 'signals', label: 'Tín hiệu', shortLabel: 'Tín hiệu' },
  { id: 'liquidation', label: 'Thanh lý', shortLabel: 'TL' },
  { id: 'journal', label: 'Nhật ký', shortLabel: 'NK' },
  { id: 'settings', label: 'Cài đặt', shortLabel: 'Cài đặt' },
];

/** APK thin client — Signal + Settings only (Task 14.5). */
const APK_TABS: readonly { id: AppTab; label: string; shortLabel: string }[] = [
  { id: 'signals', label: 'Tín hiệu', shortLabel: 'Tín hiệu' },
  { id: 'settings', label: 'Cài đặt', shortLabel: 'Cài đặt' },
];

const webPointer = Platform.OS === 'web' ? ({ cursor: 'pointer' } as const) : {};

const fmt = (n: number, digits = 2) =>
  n.toLocaleString('en-US', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });

export default function App() {
  const hydrated = useTradeStore((st) => st.hydrated);
  const journal = useTradeStore((st) => st.aiTradeJournal);
  const orderCounts = useMemo(() => countJournalOrders(journal), [journal]);
  const tradeAppEnabled = useTradeAppState((st) => st.tradeAppEnabled);
  useTradeAppKeyboardLock(!tradeAppEnabled);
  const [prefsReady, setPrefsReady] = useState(false);
  const [symbol, setSymbol] = useState<AppTradeSymbol>('BTCUSDT');
  const [analysisTimeframe, setAnalysisTimeframe] = useState<AnalysisTimeframe>('1h');
  const [regime, setRegime] = useState<MarketRegime>('TRENDING_BULL');
  const [scoringPanels, setScoringPanels] = useState(loadScoringPanels);
  const [showMatrix, setShowMatrix] = useState(false);
  const [activeTab, setActiveTab] = useState<AppTab>('signals');
  const [signalBoardTab, setSignalBoardTab] = useState<'auto' | 'v41'>('auto');
  const [walletId, setWalletId] = useState<AutoWalletId>('1');
  const [settingsFocusCapital, setSettingsFocusCapital] = useState(false);

  useEffect(() => {
    if (!IS_APK_THIN_CLIENT) return;
    if (activeTab !== 'signals' && activeTab !== 'settings') {
      setActiveTab('signals');
      setSettingsFocusCapital(false);
    }
  }, [activeTab]);
  const [syncState, setSyncState] = useState<SyncState>(initialDriveSyncState);
  const aiTradeJournal = useTradeStore((st) => st.aiTradeJournal);
  const getStaleOpenTrades = useTradeStore((st) => st.getStaleOpenTrades);
  const tradeJournalForPsy = useTradeStore((st) => st.tradeJournal);
  const settingsForPsy = useTradeStore((st) => st.settings);
  const capitalManagement = useTradeStore((st) => st.capitalManagement);
  const milestoneUpgradePreview = useTradeStore((st) => st.milestoneUpgradePreview);
  const confirmMilestoneUpgrade = useTradeStore((st) => st.confirmMilestoneUpgrade);
  const fetchAndAnalyze = useTradeStore((st) => st.fetchAndAnalyze);
  const psychologyChecklist = useTradeStore((st) => st.psychologyChecklist);
  const psychology = useMemo(
    () => derivePsychology(tradeJournalForPsy, settingsForPsy),
    [tradeJournalForPsy, settingsForPsy],
  );
  const scoringPsychology = useMemo(
    () => toScoringPsychologyChecklist(psychologyChecklist, tradeJournalForPsy, settingsForPsy),
    [psychologyChecklist, tradeJournalForPsy, settingsForPsy],
  );
  const scoringContext = useMemo(
    () => ({
      consecutiveLosses: psychology.consecutiveLosses,
      consecutiveLossesIn24h: psychology.consecutiveLossesIn24h,
      lossStreakLocked: psychology.lossStreakLocked,
      lossStreakLockUntil: psychology.lossStreakLockUntil,
      dailyLossUSDT: computeDailyLossUsdt(tradeJournalForPsy),
      recentJournal: aiTradeJournal.slice(-30).map((e) => ({ outcome: e.outcome })),
      currentCapital: settingsForPsy.accountSize,
      initialCapital: settingsForPsy.initialCapital,
    }),
    [
      psychology.consecutiveLosses,
      psychology.consecutiveLossesIn24h,
      psychology.lossStreakLocked,
      psychology.lossStreakLockUntil,
      tradeJournalForPsy,
      aiTradeJournal,
      settingsForPsy.accountSize,
      settingsForPsy.initialCapital,
    ],
  );
  const market = useMarketAnalysis(
    symbol,
    analysisTimeframe,
    psychology,
    scoringPsychology,
    scoringContext,
  );
  const signalBoard = useSignalBoard(analysisTimeframe, { pauseAutoScan: true });
  const { runUnifiedScan, v41Rows, v41Cards, v41Loading, v41LastScannedAt } = useUnifiedAppScan(
    signalBoard.scan,
    ['NEARUSDT', 'SOLUSDT', 'BNBUSDT', 'BTCUSDT'],
  );
  const signalRows = useWebLivePrices(signalBoard.rows, signalBoard.lastScannedAt);
  useV41TradeSessionAdviser(v41Rows, v41Loading);
  const whaleRadar = useWhaleRadar();
  useWebVisibilityRescan(() => void runUnifiedScan(true), signalBoard.lastScannedAt);
  const s = settingsForPsy;
  const riskPct = ((s.maxLossPerTrade / s.accountSize) * 100).toFixed(1);

  const goToCapitalSettings = () => {
    setSettingsFocusCapital(true);
    setActiveTab('settings');
  };

  const handleMilestoneConfirm = () => {
    void confirmMilestoneUpgrade().then(() => {
      void runUnifiedScan(true);
      void fetchAndAnalyze();
    });
  };
  const isLive = market.market != null && !market.market.fromCache;

  useEffect(() => {
    if (market.analysis?.regime.regime) {
      setRegime(market.analysis.regime.regime);
    }
  }, [market.analysis?.regime.regime]);

  const setScoringPanelVisible = (key: ScoringPanelKey, visible: boolean) => {
    setScoringPanels((prev) => {
      const next = { ...prev, [key]: visible };
      saveScoringPanels(next);
      return next;
    });
  };

  const sidePanelsVisible =
    scoringPanels.spectrum || scoringPanels.mtf || scoringPanels.engine;

  const openTradeCount = aiTradeJournal.filter((e) => e.outcome.status === 'OPEN').length;

  const sessionNotify = useAutoSessionNotification({
    autoTriggeredAt: signalBoard.autoTriggeredAt,
    openTradeCount,
  });

  // Dự phòng khi dịch vụ nền không khởi động được; runner tự chống chạy chồng.
  useEffect(() => {
    if (Platform.OS === 'web' || !hydrated) return;
    const tick = () =>
      void runAutoTrade().catch((error) =>
        console.warn('[AutoTrade] tick failed:', error),
      );
    let id: ReturnType<typeof setTimeout>;
    const arm = () => {
      void noteAppAlive();
      id = setTimeout(() => {
        tick();
        arm();
      }, msUntilNextBeat());
    };
    tick();
    arm();
    return () => clearTimeout(id);
  }, [hydrated]);

  useLivePriceStream();
  usePriceLevelAlerts();
  usePendingOrderFill();

  const markPricesBySymbol = useMemo(() => {
    const map: Record<string, number> = {};
    for (const row of signalRows) {
      if (row.price != null && Number.isFinite(row.price)) {
        map[row.symbol] = row.price;
      }
    }
    return map;
  }, [signalRows]);

  useEffect(() => {
    if (Object.keys(markPricesBySymbol).length === 0) return;
    void useTradeStore.getState().refreshSkippedSetupMarkPrices(markPricesBySymbol);
  }, [markPricesBySymbol]);

  useDriveSyncLifecycle(setSyncState);

  const handleManualSyncPress = useCallback(() => {
    if (Platform.OS === 'web') {
      void pullFromDrive();
      return;
    }
    void syncAll();
  }, []);

  useEffect(() => {
    let stopAutoRefresh = () => {};
    let unregisterWebPersist = () => {};
    let unregisterTabSync = () => {};
    let unregisterNativePersist = () => {};

    void (async () => {
      registerV41DriveSyncBridge();
      await useTradeStore.getState().hydrate();
      await useV41TradeSessionStore.getState().hydrate();

      if (Platform.OS !== 'web') {
        try {
          installNotificationHandler();
          const granted = await requestNotificationPermission();
          await syncBackgroundSessionTaskRegistration();
          if (granted) {
            await registerBackgroundPositionCheck();
          }
          await startForegroundScanService();
        } catch {
          // Native notifications optional on this platform
        }
        unregisterNativePersist = registerNativePersistGuard(useTradeStore);
      }

      unregisterWebPersist = registerWebPersistGuard(useTradeStore);
      unregisterTabSync = registerWebTabSync(useTradeStore);
      stopAutoRefresh = startAutoRefresh(useTradeStore);
    })();

    return () => {
      unregisterNativePersist();
      unregisterWebPersist();
      unregisterTabSync();
      stopAutoRefresh();
    };
  }, []);

  useEffect(() => {
    if (!hydrated || prefsReady) return;
    const st = useTradeStore.getState();
    setSymbol(st.selectedSymbol);
    setAnalysisTimeframe(st.analysisTimeframe);
    setPrefsReady(true);
  }, [hydrated, prefsReady]);

  const staleAlertShown = useRef(false);

  useEffect(() => {
    if (!hydrated || staleAlertShown.current) return;
    const stale = getStaleOpenTrades();
    if (stale.length === 0) return;
    staleAlertShown.current = true;
    const e = stale[0]!;
    Alert.alert(
      'Lệnh đang mở',
      `Bạn có lệnh ${e.symbol.replace('USDT', '')} ${e.scoring.direction} đang mở từ hơn 24h. Hãy cập nhật kết quả trong Nhật ký.`,
    );
  }, [hydrated, aiTradeJournal, getStaleOpenTrades]);

  useEffect(() => {
    if (!prefsReady) return;
    useTradeStore.getState().setSelectedSymbol(symbol);
  }, [symbol, prefsReady]);

  useEffect(() => {
    if (!prefsReady) return;
    useTradeStore.getState().setAnalysisTimeframe(analysisTimeframe);
  }, [analysisTimeframe, prefsReady]);

  const suggestedDirection =
    market.suggestedDirection ??
    market.fullAnalysis?.suggestedDirection ??
    (market.analysis?.smc.trend === 'BEARISH' ? 'SHORT' : 'LONG');

  const scorerVersion = useTradeStore((st) => st.scorerVersion);
  const storeScoringV3 = useTradeStore((st) => st.scoringResultV3);
  const scoreSide = suggestedDirection === 'LONG' ? 'long' : 'short';

  const activeScoreV4 = market.scoringResultV4?.[scoreSide] ?? null;
  const activeScoreV3 = storeScoringV3?.[scoreSide] ?? null;

  const scoringBadge =
    scorerVersion === 'v4'
      ? activeScoreV4?.awaitingRescore
        ? activeScoreV4.decisionLabel
        : activeScoreV4?.decisionLabel
      : activeScoreV3?.decisionLabel;

  const activeTotalScoreDisplay =
    scorerVersion === 'v4'
      ? activeScoreV4?.awaitingRescore
        ? null
        : (activeScoreV4?.officialTotalScore ?? activeScoreV4?.referenceTotalScore ?? null)
      : (activeScoreV3?.totalScore ?? null);

  const { isCompact, isMobile, contentPadding } = useResponsiveLayout();

  return (
    <ErrorBoundary>
      <AppHydrationGate ready={hydrated}>
      <SafeAreaView style={styles.root}>
        {orderCounts.open + orderCounts.pending + orderCounts.closed > 0 ? (
          <View style={styles.persistBanner}>
            <Text style={styles.persistBannerText}>
              {vi.app.persistRestored(
                orderCounts.open,
                orderCounts.pending,
                orderCounts.closed,
              )}
            </Text>
          </View>
        ) : null}
        <WhaleRadarToast items={whaleRadar.toasts} />
        <StatusBar style="light" />
        <HeaderBar
          timezone={s.timezone}
          refreshInterval={s.refreshInterval}
          isLive={isLive}
          tierName={capitalManagement.currentTier.tierName}
          onTierPress={goToCapitalSettings}
          syncState={syncState}
          onSyncPress={handleManualSyncPress}
        />
        {Platform.OS === 'web' ? <PhoneStatusLine lastSyncTime={syncState.lastSyncTime} /> : null}

        <View style={styles.interactionShell}>
          <View
            style={styles.interactionContent}
            pointerEvents={tradeAppEnabled ? 'auto' : 'none'}
          >
        <View style={[styles.tabBar, isMobile && { paddingHorizontal: contentPadding }]}>
          {(IS_DESKTOP_ANALYSIS_UI ? DESKTOP_TABS : APK_TABS).map(({ id: tab, label, shortLabel }) => (
            <Pressable
              key={tab}
              onPress={() => {
                setActiveTab(tab);
                if (tab !== 'settings') setSettingsFocusCapital(false);
              }}
              style={[
                styles.tabBtn,
                isCompact && styles.tabBtnCompact,
                activeTab === tab && styles.tabBtnActive,
                webPointer,
              ]}
            >
              <Text
                style={[
                  styles.tabText,
                  isCompact && styles.tabTextCompact,
                  activeTab === tab && styles.tabTextActive,
                ]}
                numberOfLines={1}
                adjustsFontSizeToFit={isCompact}
                minimumFontScale={0.85}
              >
                {isCompact ? shortLabel : label}
              </Text>
            </Pressable>
          ))}
        </View>

        <ScrollView
          style={styles.scroll}
          contentContainerStyle={[
            styles.content,
            { padding: contentPadding, paddingBottom: SPACING.xxl + SPACING.md },
          ]}
          showsVerticalScrollIndicator={false}
        >
          {IS_DESKTOP_ANALYSIS_UI && activeTab === 'journal' ? (
            <View style={styles.section}>
              <JournalScreen walletId={walletId} onWalletChange={setWalletId} signalRows={signalRows} v41Rows={v41Rows} />
            </View>
          ) : IS_DESKTOP_ANALYSIS_UI && activeTab === 'liquidation' ? (
            <View style={styles.section}>
              <ErrorBoundary scope="LiquidationHeatmap" fallbackTitle="Lỗi bản đồ nhiệt thanh lý">
                <LiquidationHeatmapPanel />
              </ErrorBoundary>
            </View>
          ) : activeTab === 'settings' ? (
            <View style={styles.section}>
              <SettingsScreen focusCapital={settingsFocusCapital} />
            </View>
          ) : (
          <>
          <View style={styles.dashBar}>
            <RealTimeClock />
            <View style={styles.dashActions}>
              <SessionNotificationToggle
                supported={sessionNotify.supported}
                enabled={sessionNotify.enabled}
                permission={sessionNotify.permission}
                onEnable={() => void sessionNotify.enable()}
                onDisable={() => void sessionNotify.disable()}
                onTest={() => sessionNotify.sendTest()}
              />
            </View>
          </View>

          <View style={styles.section}>
            {SHOW_V41_TAB ? (
            <View style={styles.signalBoardTabRow}>
              {(
                [
                  { id: 'auto' as const, label: 'AUTO' },
                  { id: 'v41' as const, label: 'V4.1' },
                ] as const
              ).map(({ id, label }) => {
                const active = signalBoardTab === id;
                return (
                  <Pressable
                    key={id}
                    onPress={() => setSignalBoardTab(id)}
                    style={[
                      styles.signalBoardTabBtn,
                      active && styles.signalBoardTabBtnActive,
                      webPointer,
                    ]}
                  >
                    <Text
                      style={[
                        styles.signalBoardTabText,
                        active && styles.signalBoardTabTextActive,
                      ]}
                    >
                      {label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>
            ) : null}

            {signalBoardTab === 'auto' ? (
              <ErrorBoundary scope="AutoRuleBoard" fallbackTitle="Lỗi bảng tín hiệu">
                <WalletTabs value={walletId} onChange={setWalletId} />
                <WalletSummaryCard walletId={walletId} markBySymbol={markPricesBySymbol} />
                <View style={styles.ruleBoards}>
                  {AUTO_WALLETS[walletId].rules.map((walletRule) =>
                    walletRule.rule.kind === 'CRASH_BOUNCE' ? (
                      <CrashBounceStatus key={walletRule.rule.id} rule={walletRule.rule} />
                    ) : walletRule.rule.kind === 'TAKER_FLOW' ? (
                      <TakerFlowStatus key={walletRule.rule.id} rule={walletRule.rule} />
                    ) : (
                      <AutoRuleBoard
                        key={`${walletId}${walletRule.rule.id}`}
                        walletId={walletId}
                        walletRule={walletRule}
                        markBySymbol={markPricesBySymbol}
                      />
                    ),
                  )}
                </View>
              </ErrorBoundary>
            ) : (
              <V41BoardRC3
                cards={v41Cards}
                rows={v41Rows}
                loading={v41Loading}
                lastScannedAt={v41LastScannedAt}
                onRequestScan={() => void runUnifiedScan(true)}
              />
            )}
          </View>

          <View style={styles.section}>
            <ActiveTradesPanel walletId={walletId} signalRows={signalRows} v41Rows={v41Rows} />
          </View>

          <View style={styles.section}>
            <WalletClosedTrades key={walletId} walletId={walletId} />
          </View>

          {/* Task 14.6.1 — Signal tab trading-only: Intelligence / advanced analysis panels removed. */}

          </>
          )}

          <Text style={styles.footer}>{vi.app.footer()}</Text>
        </ScrollView>

        <MilestoneUpgradeModal
          visible={milestoneUpgradePreview != null}
          preview={milestoneUpgradePreview}
          onConfirm={handleMilestoneConfirm}
        />

          </View>
          {!tradeAppEnabled ? <TradeAppDisabledOverlay /> : null}
        </View>
      </SafeAreaView>
      </AppHydrationGate>
    </ErrorBoundary>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  interactionShell: {
    flex: 1,
    position: 'relative',
  },
  interactionContent: {
    flex: 1,
  },
  persistBanner: {
    backgroundColor: 'rgba(14, 203, 129, 0.1)',
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(14, 203, 129, 0.25)',
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.sm,
  },
  persistBannerText: {
    fontSize: 11,
    fontWeight: '700',
    color: COLORS.bullish,
    textAlign: 'center',
  },
  scroll: {
    flex: 1,
  },
  content: {
    padding: SPACING.xl,
    paddingBottom: SPACING.xxl + SPACING.md,
    maxWidth: 1240,
    width: '100%',
    alignSelf: 'center',
  },
  section: {
    marginBottom: SPACING.xxl,
  },
  ruleBoards: {
    gap: SPACING.md,
  },
  signalBoardTabRow: {
    flexDirection: 'row',
    gap: SPACING.sm,
    marginBottom: SPACING.md,
  },
  signalBoardTabBtn: {
    paddingHorizontal: SPACING.lg,
    paddingVertical: SPACING.sm,
    borderRadius: RADIUS.sm,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surface,
  },
  signalBoardTabBtnActive: {
    borderColor: COLORS.accent,
    backgroundColor: '#F0B90B18',
  },
  signalBoardTabText: {
    fontSize: 13,
    fontWeight: '700',
    color: COLORS.textMuted,
  },
  signalBoardTabTextActive: {
    color: COLORS.accent,
  },
  dashBar: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: SPACING.md,
    marginBottom: SPACING.lg,
  },
  dashActions: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: SPACING.sm,
    flexWrap: 'wrap',
  },
  matrixWrap: {
    marginBottom: SPACING.md,
  },
  metricRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACING.md,
  },
  twoCol: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACING.md,
    alignItems: 'flex-start',
  },
  colFull: {
    flex: 1,
    minWidth: '100%',
  },
  colSide: {
    flex: 1,
    minWidth: 0,
  },
  spacer: {
    height: SPACING.md,
  },
  engineCard: {
    marginTop: SPACING.md,
    backgroundColor: COLORS.surface,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: SPACING.lg,
  },
  engineTitle: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.textPrimary,
    marginBottom: SPACING.md,
  },
  configRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: SPACING.sm,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    gap: SPACING.md,
  },
  configLabel: {
    fontSize: 11,
    color: COLORS.textMuted,
    flex: 1,
  },
  configValue: {
    fontSize: 11,
    fontWeight: '600',
    color: COLORS.textPrimary,
    fontVariant: ['tabular-nums'],
    textAlign: 'right',
  },
  footer: {
    marginTop: SPACING.xl,
    textAlign: 'center',
    fontSize: 10,
    color: COLORS.textMuted,
    letterSpacing: 0.3,
    lineHeight: 16,
  },
  tabBar: {
    flexDirection: 'row',
    gap: SPACING.sm,
    paddingHorizontal: SPACING.xl,
    paddingTop: SPACING.xs,
    paddingBottom: SPACING.sm,
    maxWidth: 1240,
    width: '100%',
    alignSelf: 'center',
  },
  tabBtn: {
    flex: 1,
    minWidth: 0,
    paddingVertical: 10,
    borderRadius: RADIUS.sm,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surface,
    alignItems: 'center',
  },
  tabBtnCompact: {
    paddingVertical: 8,
    paddingHorizontal: 2,
  },
  tabBtnActive: {
    borderColor: COLORS.accent,
    backgroundColor: 'rgba(14, 203, 129, 0.1)',
  },
  tabText: {
    fontSize: 12,
    fontWeight: '700',
    color: COLORS.textMuted,
    textAlign: 'center',
  },
  tabTextCompact: {
    fontSize: 10,
  },
  tabTextActive: {
    color: COLORS.accent,
  },
});
