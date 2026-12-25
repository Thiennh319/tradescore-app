/** @vitest-environment jsdom */
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../services/binanceApi', () => ({ fetchKlines: vi.fn(), fetchTickerPrice: vi.fn() }));

import { createAutoTradeState, openTrade } from '../../services/autoTrade/engine';
import { toJournalEntry } from '../../services/autoTrade/journalBridge';
import { useAutoTradeStore } from '../../store/useAutoTradeStore';
import { JournalEntryDetail } from './JournalEntryDetail';
import { JournalTradeMobileCard } from './JournalTradeMobileCard';

const SNAP = { close: 100, emaFast: 101, emaSlow: 99, rsi: 30, atr: 1 };
const trade = openTrade({
  symbol: 'SOLUSDT', direction: 'LONG', signalCandle: 1, price: 100,
  inputs: { coin: SNAP, btc: SNAP }, tickSize: 0.01, marginUsdt: 6, leverage: 5, now: Date.now(),
});
const entry = toJournalEntry(trade, 50);

afterEach(cleanup);

describe('AUTO order display', () => {
  it('shows entry and the moved SL on the card, with no TP', () => {
    useAutoTradeStore.setState({
      state: { ...createAutoTradeState(50, 1), trades: [{ ...trade, stopLoss: 103 }] },
    });
    render(<JournalTradeMobileCard entry={entry} esmBridge={{ snapshotBySymbol: {} } as never} advisorLabel="Tự chốt TP/SL" />);
    for (const price of ['$100.00', '$103.00']) expect(screen.getByText(price)).toBeTruthy();
  });

  it('shows the rule instead of the old score in the detail', () => {
    render(<JournalEntryDetail entry={entry} visible onClose={() => undefined} />);
    expect(screen.queryByText('Tổng điểm')).toBeNull();
    expect(screen.queryByText('Entry quality')).toBeNull();
    expect(screen.queryByText('Phí Binance')).toBeNull();
  });

  it('shows the fees and funding of a closed trade', () => {
    const funding = [{ time: 2, rate: 0.0001, amount: -0.003 }];
    useAutoTradeStore.setState({
      state: { ...createAutoTradeState(50, 1), trades: [{ ...trade, status: 'WIN', feeUsdt: 0.0312, funding }] },
    });
    render(<JournalEntryDetail entry={entry} visible onClose={() => undefined} />);
    expect(screen.getByText('-0.031 USDT')).toBeTruthy();
    expect(screen.getByText('-0.003 USDT (1 kỳ)')).toBeTruthy();
  });
});
