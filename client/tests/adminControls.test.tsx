import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AdminControls } from '../src/components/AdminControls';
import { AuthContext, type AuthContextValue } from '../src/context/authContextObject';
import * as useMatchStreamModule from '../src/hooks/useMatchStream';
import { MatchCentrePage } from '../src/pages/MatchCentrePage';
import * as adminApi from '../src/services/adminApi';
import { ApiClientError } from '../src/services/apiClient';
import * as chatApi from '../src/services/chatApi';
import * as predictionApi from '../src/services/predictionApi';
import type { MatchSummary } from '../src/types/api';

function makeDemoMatch(overrides?: Partial<MatchSummary>): MatchSummary {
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
      lastSeq: 1,
      innings: [
        {
          inningsNumber: 1,
          battingTeam: 'IND',
          bowlingTeam: 'AUS',
          runs: 4,
          wickets: 0,
          legalBalls: 1,
          startedOver: 0,
          overs: '0.1',
          runRate: 24,
        },
      ],
    },
    ...overrides,
  };
}

function renderWithAuth(ui: React.ReactElement, authOverrides?: Partial<AuthContextValue>) {
  const logout = vi.fn();
  const value: AuthContextValue = {
    user: { id: 'admin-1', name: 'Admin', email: 'admin@example.com', role: 'ADMIN' },
    token: 'admin-jwt',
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

describe('Stage 6.6: AdminControls & MatchCentrePage UI Polish', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('hides AdminControls for unauthenticated users and FAN users', () => {
    const match = makeDemoMatch();

    const { rerender } = renderWithAuth(<AdminControls match={match} />, {
      isAuthenticated: false,
      user: null,
      token: null,
    });
    expect(screen.queryByText('Admin Simulator Controls')).not.toBeInTheDocument();

    rerender(
      <AuthContext.Provider
        value={{
          user: { id: 'fan-1', name: 'Fan', email: 'fan@example.com', role: 'FAN' },
          token: 'fan-jwt',
          isAuthenticated: true,
          isLoading: false,
          login: vi.fn(),
          signup: vi.fn(),
          logout: vi.fn(),
        }}
      >
        <AdminControls match={match} />
      </AuthContext.Provider>,
    );
    expect(screen.queryByText('Admin Simulator Controls')).not.toBeInTheDocument();
  });

  it('shows AdminControls with initial Unknown status for ADMIN and dispatches start/stop with pending disable', async () => {
    const match = makeDemoMatch();
    let resolvePending!: (val: adminApi.SimulationResponse) => void;
    const simSpy = vi
      .spyOn(adminApi, 'triggerMatchSimulation')
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolvePending = resolve;
          }),
      )
      .mockResolvedValueOnce({
        matchId: 'demo',
        status: 'stopped',
        running: false,
      });

    renderWithAuth(<AdminControls match={match} />);

    expect(screen.getByText('Admin Simulator Controls')).toBeInTheDocument();
    expect(screen.getByTestId('simulator-status')).toHaveTextContent('Unknown');

    const startBtn = screen.getByRole('button', { name: /Start Simulation/i });
    const stopBtn = screen.getByRole('button', { name: /Stop Simulation/i });

    // Trigger Start -> both buttons disable while pending
    fireEvent.click(startBtn);
    expect(startBtn).toBeDisabled();
    expect(stopBtn).toBeDisabled();
    expect(simSpy).toHaveBeenCalledWith('demo', 'start', 'admin-jwt');

    resolvePending({ matchId: 'demo', status: 'started', running: true });
    await waitFor(() => {
      expect(screen.getByTestId('simulator-status')).toHaveTextContent('Running');
    });
    expect(screen.getByText(/Server confirmed: started/i)).toBeInTheDocument();

    // Trigger Stop
    fireEvent.click(stopBtn);
    await waitFor(() => {
      expect(simSpy).toHaveBeenCalledWith('demo', 'stop', 'admin-jwt');
      expect(screen.getByTestId('simulator-status')).toHaveTextContent('Stopped');
    });
  });

  it('logs out on 401 and displays permission error on 403', async () => {
    const match = makeDemoMatch();
    const simSpy = vi.spyOn(adminApi, 'triggerMatchSimulation');

    simSpy.mockRejectedValueOnce(new ApiClientError('Unauthorized', 401));
    const { logout, rerender } = renderWithAuth(<AdminControls match={match} />);

    fireEvent.click(screen.getByRole('button', { name: /Start Simulation/i }));
    await waitFor(() => {
      expect(logout).toHaveBeenCalledTimes(1);
    });
    expect(screen.getByText(/admin session expired/i)).toBeInTheDocument();

    simSpy.mockRejectedValueOnce(new ApiClientError('Forbidden: insufficient permissions', 403));
    rerender(
      <AuthContext.Provider
        value={{
          user: { id: 'admin-1', name: 'Admin', email: 'admin@example.com', role: 'ADMIN' },
          token: 'admin-jwt',
          isAuthenticated: true,
          isLoading: false,
          login: vi.fn(),
          signup: vi.fn(),
          logout: vi.fn(),
        }}
      >
        <AdminControls match={match} />
      </AuthContext.Provider>,
    );

    fireEvent.click(screen.getByRole('button', { name: /Stop Simulation/i }));
    await waitFor(() => {
      expect(screen.getByText('Forbidden: insufficient permissions')).toBeInTheDocument();
    });
  });

  it('renders connection warning for reconnecting/offline, hides when live, and supports mobile tab navigation', async () => {
    vi.spyOn(predictionApi, 'fetchLeaderboard').mockResolvedValue([]);
    vi.spyOn(chatApi, 'fetchChatHistory').mockResolvedValue({
      matchId: 'demo',
      messages: [],
      hasMore: false,
    });

    const match = makeDemoMatch();
    const baseStream: useMatchStreamModule.UseMatchStreamResult = {
      match,
      scoreboard: match.scoreboard,
      balls: [],
      commentaryBySeq: {},
      chatMessages: [],
      chatHasMore: false,
      chatLoading: false,
      chatLoadingOlder: false,
      chatError: null,
      lastContiguousSeq: 1,
      isLoading: false,
      isEmpty: false,
      isOfflineCache: false,
      cachedAt: null,
      error: null,
      connectionStatus: 'reconnecting',
      retry: vi.fn(),
      retryChat: vi.fn(),
      loadOlderChat: vi.fn(),
      appendConfirmedChatMessage: vi.fn(),
    };

    const streamSpy = vi.spyOn(useMatchStreamModule, 'useMatchStream').mockReturnValue(baseStream);

    const { rerender } = renderWithAuth(<MatchCentrePage />);

    expect(
      screen.getByText(/Live updates are reconnecting\. Previously loaded match data remains visible\./i),
    ).toBeInTheDocument();

    // Switch to offline
    streamSpy.mockReturnValue({ ...baseStream, connectionStatus: 'offline' });
    rerender(
      <AuthContext.Provider
        value={{
          user: { id: 'fan-1', name: 'Fan', email: 'fan@example.com', role: 'FAN' },
          token: 'fan-jwt',
          isAuthenticated: true,
          isLoading: false,
          login: vi.fn(),
          signup: vi.fn(),
          logout: vi.fn(),
        }}
      >
        <MatchCentrePage />
      </AuthContext.Provider>,
    );
    expect(
      screen.getByText(/Live updates are temporarily unavailable\. Previously loaded match data remains visible\./i),
    ).toBeInTheDocument();

    // Switch to live -> warnings disappear
    streamSpy.mockReturnValue({ ...baseStream, connectionStatus: 'live' });
    rerender(
      <AuthContext.Provider
        value={{
          user: { id: 'fan-1', name: 'Fan', email: 'fan@example.com', role: 'FAN' },
          token: 'fan-jwt',
          isAuthenticated: true,
          isLoading: false,
          login: vi.fn(),
          signup: vi.fn(),
          logout: vi.fn(),
        }}
      >
        <MatchCentrePage />
      </AuthContext.Provider>,
    );
    expect(screen.queryByText(/Live updates are reconnecting/i)).not.toBeInTheDocument();
    expect(screen.queryByText(/Live updates are temporarily unavailable/i)).not.toBeInTheDocument();

    // Mobile tablist switches selected tab & panel visibility classes
    const feedTab = screen.getByRole('tab', { name: 'Feed' });
    const predictTab = screen.getByRole('tab', { name: 'Predict' });

    fireEvent.click(feedTab);
    expect(feedTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Ball-by-Ball Commentary').closest('div.hidden')).toBeNull();
    expect(screen.getByText('Next-Over Prediction').closest('div.hidden')).not.toBeNull();

    fireEvent.click(predictTab);
    expect(predictTab).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Next-Over Prediction').closest('div.hidden')).toBeNull();
    expect(screen.getByText('Ball-by-Ball Commentary').closest('div.hidden')).not.toBeNull();
  });

  it('displays offline cached snapshot stale banner and hides AdminControls when isOfflineCache is true', () => {
    vi.spyOn(predictionApi, 'fetchLeaderboard').mockResolvedValue([]);
    vi.spyOn(chatApi, 'fetchChatHistory').mockResolvedValue({
      matchId: 'demo',
      messages: [],
      hasMore: false,
    });

    const match = makeDemoMatch();
    vi.spyOn(useMatchStreamModule, 'useMatchStream').mockReturnValue({
      match,
      scoreboard: match.scoreboard,
      balls: [],
      commentaryBySeq: {},
      chatMessages: [],
      chatHasMore: false,
      chatLoading: false,
      chatLoadingOlder: false,
      chatError: null,
      lastContiguousSeq: 1,
      isLoading: false,
      isEmpty: false,
      isOfflineCache: true,
      cachedAt: '2026-12-25T05:00:00.000Z',
      error: null,
      connectionStatus: 'offline',
      retry: vi.fn(),
      retryChat: vi.fn(),
      loadOlderChat: vi.fn(),
      appendConfirmedChatMessage: vi.fn(),
    });

    render(
      <AuthContext.Provider
        value={{
          user: { id: 'admin-1', name: 'Admin', email: 'admin@example.com', role: 'ADMIN' },
          token: 'admin-jwt',
          isAuthenticated: true,
          isLoading: false,
          login: vi.fn(),
          signup: vi.fn(),
          logout: vi.fn(),
        }}
      >
        <MatchCentrePage />
      </AuthContext.Provider>,
    );

    expect(
      screen.getByText(/Offline cached scoreboard \(stale — last updated/i),
    ).toBeInTheDocument();
    expect(screen.getByText(/Live updates are paused\./i)).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: /Admin Simulator Controls/i })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Start Simulation/i })).not.toBeInTheDocument();
  });
});
