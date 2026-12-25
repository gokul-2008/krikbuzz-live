import { Loader2, Play, ShieldCheck, Square } from 'lucide-react';
import { useState } from 'react';
import { useAuth } from '../hooks/useAuth';
import {
  triggerMatchSimulation,
  type SimulationAction,
} from '../services/adminApi';
import { ApiClientError } from '../services/apiClient';
import type { MatchSummary } from '../types/api';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { ErrorMessage } from './ui/ErrorMessage';

export interface AdminControlsProps {
  match: MatchSummary;
}

type SimulatorDisplayStatus = 'Unknown' | 'Running' | 'Stopped';

export function AdminControls({ match }: AdminControlsProps) {
  const { isAuthenticated, user, token, logout } = useAuth();
  const [simStatus, setSimStatus] = useState<SimulatorDisplayStatus>('Unknown');
  const [lastMessage, setLastMessage] = useState<string | null>(null);
  const [pendingAction, setPendingAction] = useState<SimulationAction | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!isAuthenticated || !token || user?.role !== 'ADMIN' || !match.isDemo) {
    return null;
  }

  const handleAction = async (action: SimulationAction) => {
    if (pendingAction !== null) {
      return;
    }

    setPendingAction(action);
    setError(null);
    setLastMessage(null);

    try {
      const res = await triggerMatchSimulation(match.matchId, action, token);
      setSimStatus(res.running ? 'Running' : 'Stopped');
      setLastMessage(`Server confirmed: ${res.status.replace('_', ' ')}.`);
    } catch (err) {
      if (err instanceof ApiClientError) {
        if (err.status === 401) {
          logout();
          setError('Your admin session expired. Please log in again.');
        } else if (err.status === 403) {
          setError(err.message || 'Forbidden: admin permission is required.');
        } else {
          setError(err.message);
        }
      } else {
        setError('Unable to reach simulation endpoint. Please try again.');
      }
    } finally {
      setPendingAction(null);
    }
  };

  const statusBadgeClasses =
    simStatus === 'Running'
      ? 'border-emerald-500/30 bg-emerald-500/15 text-emerald-300'
      : simStatus === 'Stopped'
        ? 'border-rose-500/30 bg-rose-500/15 text-rose-300'
        : 'border-slate-700 bg-slate-800 text-slate-300';

  return (
    <Card className="border-amber-500/35 bg-gradient-to-r from-amber-950/20 via-[#0C1428]/95 to-[#080E1E]/95">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 text-base font-semibold text-white">
            <ShieldCheck className="h-4 w-4 text-amber-400" aria-hidden="true" />
            Admin Simulator Controls
          </h2>
          <p className="text-xs text-slate-400">
            Demo match ({match.matchId}) server-side delivery loop
          </p>
        </div>

        <span
          data-testid="simulator-status"
          className={`rounded-full border px-2.5 py-1 text-[11px] font-semibold ${statusBadgeClasses}`}
        >
          {simStatus}
        </span>
      </div>

      <div className="mt-3 space-y-3">
        {error && <ErrorMessage message={error} />}
        {lastMessage && (
          <p className="text-xs font-medium text-emerald-300" role="status">
            {lastMessage}
          </p>
        )}

        <div className="flex flex-wrap gap-2">
          <Button
            size="sm"
            variant="primary"
            disabled={pendingAction !== null}
            onClick={() => void handleAction('start')}
          >
            {pendingAction === 'start' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Play className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>{pendingAction === 'start' ? 'Starting...' : 'Start Simulation'}</span>
          </Button>

          <Button
            size="sm"
            variant="danger"
            disabled={pendingAction !== null}
            onClick={() => void handleAction('stop')}
          >
            {pendingAction === 'stop' ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Square className="h-3.5 w-3.5" aria-hidden="true" />
            )}
            <span>{pendingAction === 'stop' ? 'Stopping...' : 'Stop Simulation'}</span>
          </Button>
        </div>
      </div>
    </Card>
  );
}
