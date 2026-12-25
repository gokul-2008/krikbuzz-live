import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LeaderboardCard } from '../src/components/LeaderboardCard';
import { PredictionPanel } from '../src/components/PredictionPanel';
import { AuthContext, type AuthContextValue } from '../src/context/authContextObject';
import { ApiClientError } from '../src/services/apiClient';
import * as predictionApi from '../src/services/predictionApi';
import type { BallEventData, MatchSummary, ScoreboardSummary } from '../src/types/api';
import {
  calculatePredictionPoints,
  evaluatePredictionOutcome,
  getNextPredictableOver,
  type SessionPrediction,
} from '../src/utils/predictionUtils';

function makeScoreboard(overrides?: Partial<ScoreboardSummary>): ScoreboardSummary {
  return {
    matchId: 'demo',
    status: 'LIVE',
    currentInnings: 1,
    lastSeq: 0,
    innings: [
      {
        inningsNumber: 1,
        battingTeam: 'IND',
        bowlingTeam: 'AUS',
        runs: 0,
        wickets: 0,
        legalBalls: 0,
        startedOver: -1,
        overs: '0.0',
        runRate: 0,
      },
    ],
    ...overrides,
  };
}

function makeMatch(scoreboard: ScoreboardSummary, maxOvers = 20): MatchSummary {
  return {
    matchId: 'demo',
    title: 'India vs Australia — Demo T20',
    format: 'T20',
    teams: {
      teamA: { name: 'India', shortName: 'IND' },
      teamB: { name: 'Australia', shortName: 'AUS' },
    },
    status: scoreboard.status,
    isDemo: true,
    currentInnings: scoreboard.currentInnings,
    maxOvers,
    scoreboard,
  };
}

function makeBall(seq: number, over: number, overrides?: Partial<BallEventData>): BallEventData {
  return {
    matchId: 'demo',
    seq,
    innings: 1,
    over,
    ballNumber: seq,
    overLabel: `${over}.${seq}`,
    batter: 'V. Kohli',
    bowler: 'M. Starc',
    runs: { batter: 1, wide: 0, noBall: 0, bye: 0, legBye: 0, total: 1 },
    extraType: 'NONE',
    isLegal: true,
    wicket: { isWicket: false },
    summary: `Ball ${seq}`,
    timestamp: '2026-12-21T16:00:00Z',
    ...overrides,
  };
}

function renderWithAuth(ui: React.ReactElement, authOverrides?: Partial<AuthContextValue>) {
  const logout = vi.fn();
  const value: AuthContextValue = {
    user: { id: 'u1', name: 'Gokul', email: 'gokul@example.com', role: 'FAN' },
    token: 'jwt-token',
    isAuthenticated: true,
    isLoading: false,
    login: vi.fn(),
    signup: vi.fn(),
    logout,
    ...authOverrides,
  };
  return {
    logout,
    ...render(<AuthContext.Provider value={value}>{ui}</AuthContext.Provider>),
  };
}

describe('predictionUtils', () => {
  it('calculates next predictable over and locks immediately on first delivery including wide/no-ball', () => {
    // 1. Fresh innings -> Over 0
    const sb0 = makeScoreboard();
    expect(getNextPredictableOver(makeMatch(sb0), sb0, [])).toEqual({ innings: 1, over: 0 });

    // 2. First delivery is a wide (legalBalls still 0, startedOver = 0) -> Over 1
    const sbWide = makeScoreboard({
      lastSeq: 1,
      innings: [
        {
          inningsNumber: 1,
          battingTeam: 'IND',
          bowlingTeam: 'AUS',
          runs: 1,
          wickets: 0,
          legalBalls: 0,
          startedOver: 0,
          overs: '0.0',
          runRate: 0,
        },
      ],
    });
    const wideBall = makeBall(1, 0, {
      extraType: 'WIDE',
      isLegal: false,
      runs: { batter: 0, wide: 1, noBall: 0, bye: 0, legBye: 0, total: 1 },
    });
    expect(getNextPredictableOver(makeMatch(sbWide), sbWide, [wideBall])).toEqual({
      innings: 1,
      over: 1,
    });

    // 3. Exactly 6 legal balls completed -> Over 1
    const sb6 = makeScoreboard({
      lastSeq: 6,
      innings: [
        {
          inningsNumber: 1,
          battingTeam: 'IND',
          bowlingTeam: 'AUS',
          runs: 8,
          wickets: 0,
          legalBalls: 6,
          startedOver: 0,
          overs: '1.0',
          runRate: 8,
        },
      ],
    });
    expect(getNextPredictableOver(makeMatch(sb6), sb6, [])).toEqual({ innings: 1, over: 1 });

    // 4. Match completed -> null
    const sbDone = makeScoreboard({ status: 'COMPLETED' });
    expect(getNextPredictableOver(makeMatch(sbDone), sbDone, [])).toBeNull();
  });

  it('scores 10 exact, 3 adjacent, 0 incorrect, and never scores incomplete or duplicate balls', () => {
    expect(calculatePredictionPoints('6-10', '6-10')).toBe(10);
    expect(calculatePredictionPoints('0-5', '6-10')).toBe(3);
    expect(calculatePredictionPoints('11+', '6-10')).toBe(3);
    expect(calculatePredictionPoints('0-5', '11+')).toBe(0);

    const pending: SessionPrediction = {
      matchId: 'demo',
      innings: 1,
      over: 0,
      bucket: '6-10',
      status: 'PENDING',
      pointsAwarded: 0,
    };

    // Only 5 legal balls + 1 wide (not complete yet) -> null
    const incompleteBalls = [
      makeBall(1, 0, { extraType: 'WIDE', isLegal: false }),
      makeBall(2, 0),
      makeBall(3, 0),
      makeBall(4, 0),
      makeBall(5, 0),
      makeBall(6, 0),
    ];
    expect(evaluatePredictionOutcome(pending, makeScoreboard(), incompleteBalls)).toBeNull();

    // 6th legal ball arrives (including duplicate seq=6 in array) -> 1 + 1+1+1+1+1+2 = 8 runs -> '6-10' -> 10 pts
    const completeBalls = [
      ...incompleteBalls,
      makeBall(7, 0, { runs: { batter: 2, wide: 0, noBall: 0, bye: 0, legBye: 0, total: 2 } }),
      makeBall(6, 0), // duplicate must not double-count
    ];
    const scored = evaluatePredictionOutcome(pending, makeScoreboard(), completeBalls);
    expect(scored).toMatchObject({
      status: 'SCORED',
      actualRuns: 8,
      actualBucket: '6-10',
      pointsAwarded: 10,
    });

    // Early innings end (all out / chase completed on over 0 after 2 legal balls)
    const earlyEndSb = makeScoreboard({
      status: 'COMPLETED',
      innings: [
        {
          inningsNumber: 1,
          battingTeam: 'IND',
          bowlingTeam: 'AUS',
          runs: 4,
          wickets: 10,
          legalBalls: 2,
          startedOver: 0,
          overs: '0.2',
          runRate: 12,
        },
      ],
    });
    const earlyBalls = [
      makeBall(1, 0, { runs: { batter: 4, wide: 0, noBall: 0, bye: 0, legBye: 0, total: 4 } }),
      makeBall(2, 0, { runs: { batter: 0, wide: 0, noBall: 0, bye: 0, legBye: 0, total: 0 } }),
    ];
    const earlyScored = evaluatePredictionOutcome(pending, earlyEndSb, earlyBalls);
    expect(earlyScored).toMatchObject({
      status: 'SCORED',
      actualRuns: 4,
      actualBucket: '0-5',
      pointsAwarded: 3, // adjacent to 6-10
    });
  });
});

describe('PredictionPanel & LeaderboardCard', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('prompts unauthenticated users to log in before predicting', () => {
    const sb = makeScoreboard();
    const onOpenAuth = vi.fn();

    renderWithAuth(
      <PredictionPanel
        match={makeMatch(sb)}
        scoreboard={sb}
        balls={[]}
        onOpenAuth={onOpenAuth}
      />,
      { isAuthenticated: false, token: null, user: null },
    );

    expect(screen.getByText(/Log in to predict total runs/i)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /Log in to Predict/i }));
    expect(onOpenAuth).toHaveBeenCalledWith('login');
  });

  it('submits prediction, locks duplicate submission for same over, and scores once over finishes', async () => {
    const sb0 = makeScoreboard();
    const submitSpy = vi.spyOn(predictionApi, 'submitPrediction').mockResolvedValueOnce({
      matchId: 'demo',
      innings: 1,
      over: 0,
      bucket: '6-10',
      status: 'PENDING',
      pointsAwarded: 0,
    });

    const { rerender } = renderWithAuth(
      <PredictionPanel match={makeMatch(sb0)} scoreboard={sb0} balls={[]} />,
    );

    fireEvent.click(screen.getByRole('radio', { name: /6-10/i }));
    fireEvent.click(screen.getByRole('button', { name: /Submit 6-10 for Over 1/i }));

    await waitFor(() => {
      expect(submitSpy).toHaveBeenCalledWith(
        'demo',
        { innings: 1, over: 0, bucket: '6-10' },
        'jwt-token',
      );
    });

    expect(screen.getByText(/Prediction locked for Inn 1, Over 1/i)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Submit 6-10 for Over 1/i })).not.toBeInTheDocument();

    // Now Over 0 completes with 6 legal balls totaling 8 runs -> '6-10' -> +10 pts
    const sb1 = makeScoreboard({
      lastSeq: 6,
      innings: [
        {
          inningsNumber: 1,
          battingTeam: 'IND',
          bowlingTeam: 'AUS',
          runs: 8,
          wickets: 0,
          legalBalls: 6,
          startedOver: 0,
          overs: '1.0',
          runRate: 8,
        },
      ],
    });
    const over0Balls = [
      makeBall(1, 0, { runs: { batter: 2, wide: 0, noBall: 0, bye: 0, legBye: 0, total: 2 } }),
      makeBall(2, 0, { runs: { batter: 2, wide: 0, noBall: 0, bye: 0, legBye: 0, total: 2 } }),
      makeBall(3, 0),
      makeBall(4, 0),
      makeBall(5, 0),
      makeBall(6, 0),
    ];

    const authValue: AuthContextValue = {
      user: { id: 'u1', name: 'Gokul', email: 'gokul@example.com', role: 'FAN' },
      token: 'jwt-token',
      isAuthenticated: true,
      isLoading: false,
      login: vi.fn(),
      signup: vi.fn(),
      logout: vi.fn(),
    };
    rerender(
      <AuthContext.Provider value={authValue}>
        <PredictionPanel match={makeMatch(sb1)} scoreboard={sb1} balls={over0Balls} />
      </AuthContext.Provider>,
    );

    expect(screen.getByText('Exact: +10')).toBeInTheDocument();
    expect(screen.getByText(/Actual: 8r \/ 6-10/i)).toBeInTheDocument();
  });

  it('handles 401 session expiry and 409 conflict responses cleanly', async () => {
    const sb = makeScoreboard();
    const submitSpy = vi.spyOn(predictionApi, 'submitPrediction');

    submitSpy.mockRejectedValueOnce(new ApiClientError('Unauthorized', 401));
    const { logout, rerender } = renderWithAuth(
      <PredictionPanel match={makeMatch(sb)} scoreboard={sb} balls={[]} />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Submit 6-10 for Over 1/i }));
    await waitFor(() => {
      expect(logout).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByText(/session expired/i)).toBeInTheDocument();

    submitSpy.mockRejectedValueOnce(new ApiClientError('Duplicate prediction', 409));
    const authValue: AuthContextValue = {
      user: { id: 'u1', name: 'Gokul', email: 'gokul@example.com', role: 'FAN' },
      token: 'jwt-token',
      isAuthenticated: true,
      isLoading: false,
      login: vi.fn(),
      signup: vi.fn(),
      logout: vi.fn(),
    };
    rerender(
      <AuthContext.Provider value={authValue}>
        <PredictionPanel match={makeMatch(sb)} scoreboard={sb} balls={[]} />
      </AuthContext.Provider>,
    );

    fireEvent.click(screen.getByRole('button', { name: /Submit 6-10 for Over 1/i }));
    await waitFor(() => {
      expect(screen.getByText(/Prediction already recorded or over state changed/i)).toBeInTheDocument();
    });
  });

  it('renders LeaderboardCard entries, empty state, and error/retry state', async () => {
    const fetchSpy = vi.spyOn(predictionApi, 'fetchLeaderboard');

    // 1. Error then retry -> Empty state
    fetchSpy.mockRejectedValueOnce(new ApiClientError('Network error', 0));
    fetchSpy.mockResolvedValueOnce([]);

    const { rerender } = render(<LeaderboardCard matchId="demo" refreshTrigger={0} />);

    await waitFor(() => {
      expect(screen.getByText('Network error')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => {
      expect(screen.getByText('No scored predictions yet')).toBeInTheDocument();
    });

    // 2. Refresh trigger loads ranked entries
    fetchSpy.mockResolvedValueOnce([
      {
        rank: 1,
        userId: 'u1',
        name: 'Gokul',
        totalPoints: 23,
        predictionsCount: 3,
        exactCount: 2,
        adjacentCount: 1,
      },
    ]);

    rerender(<LeaderboardCard matchId="demo" refreshTrigger={1} />);
    await waitFor(() => {
      expect(screen.getByText('Gokul')).toBeInTheDocument();
      expect(screen.getByText('23')).toBeInTheDocument();
    });
  });
});
