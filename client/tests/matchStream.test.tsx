import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CommentaryFeed } from '../src/components/CommentaryFeed';
import { ScoreboardCard } from '../src/components/ScoreboardCard';
import { useMatchStream } from '../src/hooks/useMatchStream';
import * as matchApi from '../src/services/matchApi';
import type { BallEventData, MatchSummary } from '../src/types/api';
import { formatOversFromLegalBalls } from '../src/utils/cricketFormat';

class MockWebSocket {
  static instances: MockWebSocket[] = [];
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;

  readonly url: string;
  readyState = MockWebSocket.CONNECTING;
  onopen: ((ev: Event) => void) | null = null;
  onmessage: ((ev: MessageEvent) => void) | null = null;
  onerror: ((ev: Event) => void) | null = null;
  onclose: ((ev: CloseEvent) => void) | null = null;
  closeCalls = 0;

  constructor(url: string) {
    this.url = url;
    MockWebSocket.instances.push(this);
  }

  emitOpen() {
    this.readyState = MockWebSocket.OPEN;
    this.onopen?.(new Event('open'));
  }

  emitMessage(payload: unknown) {
    this.onmessage?.({ data: JSON.stringify(payload) } as MessageEvent);
  }

  emitClose(code = 1006, reason = '') {
    this.readyState = MockWebSocket.CLOSED;
    this.onclose?.({ code, reason } as CloseEvent);
  }

  emitRawMessage(raw: string) {
    this.onmessage?.({ data: raw } as MessageEvent);
  }

  close() {
    this.closeCalls += 1;
    this.readyState = MockWebSocket.CLOSED;
  }
}

function makeMatch(lastSeq = 2, runs = 10, legalBalls = 2): MatchSummary {
  return {
    matchId: 'demo',
    title: 'India vs Australia — Demo T20',
    format: 'T20',
    teams: {
      teamA: { name: 'India', shortName: 'IND' },
      teamB: { name: 'Australia', shortName: 'AUS' },
    },
    status: 'LIVE',
    isDemo: true,
    currentInnings: 1,
    maxOvers: 20,
    scoreboard: {
      matchId: 'demo',
      status: 'LIVE',
      currentInnings: 1,
      lastSeq,
      innings: [
        {
          inningsNumber: 1,
          battingTeam: 'IND',
          bowlingTeam: 'AUS',
          runs,
          wickets: 1,
          legalBalls,
          overs: formatOversFromLegalBalls(legalBalls),
          runRate: 30,
        },
      ],
    },
  };
}

function makeBall(seq: number, overrides?: Partial<BallEventData>): BallEventData {
  return {
    matchId: 'demo',
    seq,
    innings: 1,
    over: 0,
    ballNumber: seq,
    overLabel: `0.${seq}`,
    batter: 'V. Kohli',
    bowler: 'M. Starc',
    runs: { batter: 4, wide: 0, noBall: 0, bye: 0, legBye: 0, total: 4 },
    extraType: 'NONE',
    isLegal: true,
    wicket: { isWicket: false },
    summary: `FOUR! Ball ${seq}`,
    timestamp: '2026-12-21T16:00:00Z',
    ...overrides,
  };
}

function StreamHarness() {
  const {
    scoreboard,
    balls,
    connectionStatus,
    lastContiguousSeq,
    isOfflineCache,
    cachedAt,
    error,
  } = useMatchStream('demo');
  return (
    <div>
      <span data-testid="status">{connectionStatus}</span>
      <span data-testid="cursor">{lastContiguousSeq}</span>
      <span data-testid="runs">{scoreboard?.innings[0]?.runs ?? -1}</span>
      <span data-testid="scoreboard-seq">{scoreboard?.lastSeq ?? -1}</span>
      <span data-testid="balls">{balls.map((b) => b.seq).join(',')}</span>
      <span data-testid="offline-cache">{String(isOfflineCache)}</span>
      <span data-testid="cached-at">{cachedAt ?? ''}</span>
      <span data-testid="error">{error ?? ''}</span>
    </div>
  );
}

describe('ScoreboardCard, CommentaryFeed, and useMatchStream', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.useFakeTimers();
    window.localStorage.clear();
    MockWebSocket.instances = [];
    vi.stubGlobal('WebSocket', MockWebSocket as unknown as typeof WebSocket);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('formats overs from legal balls and renders ScoreboardCard + CommentaryFeed with wides, no-balls, and wickets', () => {
    expect(formatOversFromLegalBalls(0)).toBe('0.0');
    expect(formatOversFromLegalBalls(7)).toBe('1.1');

    const match = makeMatch(3, 12, 2);
    const balls: BallEventData[] = [
      makeBall(1, {
        extraType: 'WIDE',
        isLegal: false,
        ballNumber: 0,
        overLabel: '0.0',
        runs: { batter: 0, wide: 2, noBall: 0, bye: 0, legBye: 0, total: 2 },
        summary: '2 wides down leg',
      }),
      makeBall(2, {
        extraType: 'NO_BALL',
        isLegal: false,
        ballNumber: 0,
        overLabel: '0.0',
        runs: { batter: 4, wide: 0, noBall: 1, bye: 0, legBye: 0, total: 5 },
        summary: 'No-ball! Smashed for four',
      }),
      makeBall(3, {
        extraType: 'NONE',
        isLegal: true,
        ballNumber: 1,
        overLabel: '0.1',
        runs: { batter: 0, wide: 0, noBall: 0, bye: 0, legBye: 0, total: 0 },
        wicket: { isWicket: true, kind: 'BOWLED', playerOut: 'V. Kohli' },
        summary: 'BOWLED!',
      }),
    ];

    render(
      <div>
        <ScoreboardCard
          match={match}
          scoreboard={match.scoreboard}
          recentBalls={balls}
          connectionStatus="live"
        />
        <CommentaryFeed balls={balls} />
      </div>,
    );

    expect(screen.getByText('12/1')).toBeInTheDocument();
    expect(screen.getByText('(0.2 ov)')).toBeInTheDocument();
    expect(screen.getByText('LIVE')).toBeInTheDocument();
    expect(screen.getByText('2Wd')).toBeInTheDocument();
    expect(screen.getByText('5Nb')).toBeInTheDocument();
    expect(screen.getByText(/Wicket \(BOWLED\) — V. Kohli/i)).toBeInTheDocument();
  });

  it('seeds from REST before opening WebSocket, reconnects with since=lastContiguousSeq, and cleans up on unmount', async () => {
    vi.spyOn(matchApi, 'fetchDemoMatch').mockResolvedValue(makeMatch(2, 10, 2));
    vi.spyOn(matchApi, 'fetchRecentMatchBalls').mockResolvedValue([makeBall(1), makeBall(2)]);

    const { unmount } = render(<StreamHarness />);

    // Flush REST promises
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(MockWebSocket.instances).toHaveLength(1);
    const ws1 = MockWebSocket.instances[0]!;
    expect(ws1.url).toContain('/ws?matchId=demo&since=2');

    act(() => {
      ws1.emitOpen();
    });
    expect(screen.getByTestId('status')).toHaveTextContent('live');

    // Receive live ball seq=3 with updated scoreboard
    act(() => {
      ws1.emitMessage({
        type: 'ball',
        seq: 3,
        matchId: 'demo',
        ball: makeBall(3),
        scoreboard: {
          ...makeMatch(3, 14, 3).scoreboard,
        },
      });
    });

    expect(screen.getByTestId('cursor')).toHaveTextContent('3');
    expect(screen.getByTestId('runs')).toHaveTextContent('14');
    expect(screen.getByTestId('balls')).toHaveTextContent('1,2,3');

    // Simulate disconnect -> reconnect after 1000ms backoff with since=3
    act(() => {
      ws1.emitClose();
    });
    expect(screen.getByTestId('status')).toHaveTextContent('reconnecting');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(1000);
    });

    expect(MockWebSocket.instances).toHaveLength(2);
    const ws2 = MockWebSocket.instances[1]!;
    expect(ws2.url).toContain('/ws?matchId=demo&since=3');

    // Unmount closes active socket cleanly
    unmount();
    expect(ws2.closeCalls).toBe(1);
  });

  it('reconciles stale initial scoreboard when REST ball history contains newer seq', async () => {
    const fetchDemoSpy = vi
      .spyOn(matchApi, 'fetchDemoMatch')
      .mockResolvedValueOnce(makeMatch(100, 120, 100))
      .mockResolvedValueOnce(makeMatch(101, 124, 101));

    vi.spyOn(matchApi, 'fetchRecentMatchBalls').mockResolvedValue([
      makeBall(100),
      makeBall(101),
    ]);

    render(<StreamHarness />);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(fetchDemoSpy).toHaveBeenCalledTimes(2);
    expect(MockWebSocket.instances[0]?.url).toContain('/ws?matchId=demo&since=101');
    expect(screen.getByTestId('cursor')).toHaveTextContent('101');
    expect(screen.getByTestId('scoreboard-seq')).toHaveTextContent('101');
    expect(screen.getByTestId('runs')).toHaveTextContent('124');
  });

  it('stops reconnecting on permanent close code 1008 and surfaces server error', async () => {
    vi.spyOn(matchApi, 'fetchDemoMatch').mockResolvedValue(makeMatch(2, 10, 2));
    vi.spyOn(matchApi, 'fetchRecentMatchBalls').mockResolvedValue([makeBall(1), makeBall(2)]);

    render(<StreamHarness />);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const ws1 = MockWebSocket.instances[0]!;
    act(() => {
      ws1.emitMessage({ type: 'error', error: 'Match not found: demo' });
      ws1.emitClose(1008, 'Match not found: demo');
    });

    expect(screen.getByTestId('status')).toHaveTextContent('offline');
    expect(screen.getByTestId('error')).toHaveTextContent('Match not found: demo');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(MockWebSocket.instances).toHaveLength(1);
  });

  it('holds sequence gap during live/reconnect and flushes contiguously once missing seq arrives', async () => {
    vi.spyOn(matchApi, 'fetchDemoMatch').mockResolvedValue(makeMatch(3, 12, 3));
    vi.spyOn(matchApi, 'fetchRecentMatchBalls').mockResolvedValue([
      makeBall(1),
      makeBall(2),
      makeBall(3),
    ]);

    render(<StreamHarness />);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const ws1 = MockWebSocket.instances[0]!;
    act(() => {
      ws1.emitOpen();
      // seq=5 arrives before seq=4
      ws1.emitMessage({ type: 'ball', seq: 5, matchId: 'demo', ball: makeBall(5) });
    });

    expect(screen.getByTestId('cursor')).toHaveTextContent('3');
    expect(screen.getByTestId('balls')).toHaveTextContent('1,2,3');

    act(() => {
      ws1.emitMessage({ type: 'ball', seq: 4, matchId: 'demo', ball: makeBall(4) });
    });

    expect(screen.getByTestId('cursor')).toHaveTextContent('5');
    expect(screen.getByTestId('balls')).toHaveTextContent('1,2,3,4,5');
  });

  it('cancels pending reconnect timer on unmount before it fires', async () => {
    vi.spyOn(matchApi, 'fetchDemoMatch').mockResolvedValue(makeMatch(2, 10, 2));
    vi.spyOn(matchApi, 'fetchRecentMatchBalls').mockResolvedValue([makeBall(1), makeBall(2)]);

    const { unmount } = render(<StreamHarness />);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const ws1 = MockWebSocket.instances[0]!;
    act(() => {
      ws1.emitClose(1006);
    });
    expect(screen.getByTestId('status')).toHaveTextContent('reconnecting');

    unmount();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(20_000);
    });
    expect(MockWebSocket.instances).toHaveLength(1);
  });

  it('ignores duplicate ball events and malformed non-JSON WebSocket frames safely', async () => {
    vi.spyOn(matchApi, 'fetchDemoMatch').mockResolvedValue(makeMatch(2, 10, 2));
    vi.spyOn(matchApi, 'fetchRecentMatchBalls').mockResolvedValue([makeBall(1), makeBall(2)]);

    render(<StreamHarness />);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const ws1 = MockWebSocket.instances[0]!;
    act(() => {
      ws1.emitOpen();
      ws1.emitRawMessage('not-valid-json{{{');
      ws1.emitMessage({ type: 'ball', seq: 2, matchId: 'demo', ball: makeBall(2) });
      ws1.emitMessage({
        type: 'ball',
        seq: 3,
        matchId: 'demo',
        ball: makeBall(3),
        scoreboard: makeMatch(3, 14, 3).scoreboard,
      });
    });

    expect(screen.getByTestId('balls')).toHaveTextContent('1,2,3');
    expect(screen.getByTestId('cursor')).toHaveTextContent('3');
    expect(screen.getByTestId('runs')).toHaveTextContent('14');
  });

  it('closes stale socket on offline, reconnects immediately on online with preserved seq without duplicates, and cleans up listeners', async () => {
    vi.useFakeTimers();
    vi.spyOn(matchApi, 'fetchDemoMatch').mockResolvedValue(makeMatch(2, 10, 2));
    vi.spyOn(matchApi, 'fetchRecentMatchBalls').mockResolvedValue([makeBall(1), makeBall(2)]);

    const { unmount } = render(<StreamHarness />);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const ws1 = MockWebSocket.instances[0]!;
    act(() => {
      ws1.emitOpen();
      ws1.emitMessage({
        type: 'ball',
        seq: 3,
        matchId: 'demo',
        ball: makeBall(3),
        scoreboard: makeMatch(3, 14, 3).scoreboard,
      });
    });

    expect(screen.getByTestId('cursor')).toHaveTextContent('3');
    expect(screen.getByTestId('status')).toHaveTextContent('live');

    // Browser goes offline while socket is open: must close stale socket and switch to reconnecting
    act(() => {
      window.dispatchEvent(new Event('offline'));
    });

    expect(ws1.readyState).toBe(MockWebSocket.CLOSED);
    expect(screen.getByTestId('status')).toHaveTextContent('reconnecting');
    expect(MockWebSocket.instances).toHaveLength(1);

    // Browser comes back online: must reconnect immediately with since=3 and create no duplicate sockets
    act(() => {
      window.dispatchEvent(new Event('online'));
    });

    expect(MockWebSocket.instances).toHaveLength(2);
    const ws2 = MockWebSocket.instances[1]!;
    expect(ws2.url).toContain('matchId=demo');
    expect(ws2.url).toContain('since=3');

    // Second online event while already CONNECTING must not create a duplicate socket unless closed cleanly
    act(() => {
      ws2.emitOpen();
    });
    expect(screen.getByTestId('status')).toHaveTextContent('live');

    // Unmount must remove offline/online listeners
    unmount();
    act(() => {
      window.dispatchEvent(new Event('offline'));
      window.dispatchEvent(new Event('online'));
    });
    expect(MockWebSocket.instances).toHaveLength(2);
  });

  it('persists public scoreboard snapshot without sensitive fields and hydrates it on offline reload', async () => {
    const match = makeMatch(2, 10, 2);
    vi.spyOn(matchApi, 'fetchDemoMatch').mockResolvedValueOnce(match);
    vi.spyOn(matchApi, 'fetchRecentMatchBalls').mockResolvedValueOnce([makeBall(1), makeBall(2)]);

    const { unmount } = render(<StreamHarness />);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    const ws1 = MockWebSocket.instances[0]!;
    act(() => {
      ws1.emitOpen();
      ws1.emitMessage({
        type: 'ball',
        seq: 3,
        matchId: 'demo',
        ball: makeBall(3),
        scoreboard: makeMatch(3, 14, 3).scoreboard,
      });
    });

    const storedRaw = window.localStorage.getItem('krikbuzz_offline_scoreboard:demo');
    expect(storedRaw).not.toBeNull();
    expect(storedRaw).toContain('"lastSeq":3');
    expect(storedRaw).not.toContain('token');
    expect(storedRaw).not.toContain('password');
    expect(storedRaw).not.toContain('chatMessages');
    expect(storedRaw).not.toContain('predictions');

    unmount();
    MockWebSocket.instances = [];

    // Reopen app while offline (initial REST fetch fails)
    vi.spyOn(matchApi, 'fetchDemoMatch').mockRejectedValueOnce(new Error('Offline'));

    render(<StreamHarness />);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByTestId('offline-cache')).toHaveTextContent('true');
    expect(screen.getByTestId('cached-at').textContent?.length).toBeGreaterThan(0);
    expect(screen.getByTestId('status')).toHaveTextContent('offline');
    expect(screen.getByTestId('runs')).toHaveTextContent('14');
    expect(screen.getByTestId('balls')).toHaveTextContent('1,2,3');
    expect(screen.getByTestId('error')).toHaveTextContent('');
  });

  it('handles missing and corrupted offline scoreboard snapshots safely without crashing', async () => {
    // 1. Missing snapshot -> shows error
    vi.spyOn(matchApi, 'fetchDemoMatch').mockRejectedValueOnce(new Error('Offline'));
    const first = render(<StreamHarness />);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByTestId('offline-cache')).toHaveTextContent('false');
    expect(screen.getByTestId('error')).toHaveTextContent(
      'Unable to load match data. Please try again.',
    );
    first.unmount();

    // 2. Corrupted JSON snapshot -> cleared from localStorage and shows error
    window.localStorage.setItem('krikbuzz_offline_scoreboard:demo', '{bad-json');
    vi.spyOn(matchApi, 'fetchDemoMatch').mockRejectedValueOnce(new Error('Offline'));

    render(<StreamHarness />);

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(window.localStorage.getItem('krikbuzz_offline_scoreboard:demo')).toBeNull();
    expect(screen.getByTestId('offline-cache')).toHaveTextContent('false');
    expect(screen.getByTestId('error')).toHaveTextContent(
      'Unable to load match data. Please try again.',
    );
  });
});
