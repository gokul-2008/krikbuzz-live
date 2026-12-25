import { RefreshCw, Trophy } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { ApiClientError } from '../services/apiClient';
import { fetchLeaderboard } from '../services/predictionApi';
import type { LeaderboardEntry } from '../types/api';
import { Button } from './ui/Button';
import { Card } from './ui/Card';
import { EmptyState } from './ui/EmptyState';
import { ErrorMessage } from './ui/ErrorMessage';
import { LoadingState } from './ui/LoadingState';

export interface LeaderboardCardProps {
  matchId: string;
  refreshTrigger?: number;
}

export function LeaderboardCard({ matchId, refreshTrigger = 0 }: LeaderboardCardProps) {
  const [entries, setEntries] = useState<LeaderboardEntry[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [manualRefresh, setManualRefresh] = useState(0);

  const reload = useCallback(() => {
    setManualRefresh((n) => n + 1);
  }, []);

  useEffect(() => {
    const controller = new AbortController();

    async function load() {
      setError(null);
      try {
        const data = await fetchLeaderboard(matchId, controller.signal);
        if (!controller.signal.aborted) {
          setEntries(data);
          setIsLoading(false);
        }
      } catch (err) {
        if (controller.signal.aborted) {
          return;
        }
        setError(
          err instanceof ApiClientError ? err.message : 'Failed to load leaderboard.',
        );
        setIsLoading(false);
      }
    }

    void load();
    return () => controller.abort();
  }, [matchId, refreshTrigger, manualRefresh]);

  return (
    <Card>
      <div className="mb-3 flex items-center justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 text-base font-semibold text-white">
            <Trophy className="h-4 w-4 text-amber-400" aria-hidden="true" />
            Prediction Leaderboard
          </h2>
          <p className="text-xs text-slate-400">Scored predictions only</p>
        </div>

        <Button
          variant="ghost"
          size="sm"
          onClick={reload}
          aria-label="Refresh leaderboard"
        >
          <RefreshCw className="h-3.5 w-3.5" aria-hidden="true" />
        </Button>
      </div>

      {isLoading ? (
        <LoadingState label="Loading leaderboard..." />
      ) : error ? (
        <div className="space-y-3">
          <ErrorMessage message={error} />
          <Button variant="secondary" size="sm" onClick={reload}>
            Retry
          </Button>
        </div>
      ) : entries.length === 0 ? (
        <EmptyState
          icon={<Trophy className="h-6 w-6 text-slate-500" aria-hidden="true" />}
          title="No scored predictions yet"
          description="Predict the next over to earn points once the over finishes."
        />
      ) : (
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead>
              <tr className="border-b border-slate-800 text-[11px] uppercase tracking-wider text-slate-400">
                <th className="py-2 pr-2 font-semibold">#</th>
                <th className="py-2 pr-2 font-semibold">Fan</th>
                <th className="py-2 pr-2 text-right font-semibold">Exact</th>
                <th className="py-2 text-right font-semibold">Pts</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {entries.map((entry) => (
                <tr key={entry.userId} className="text-slate-200">
                  <td className="py-2.5 pr-2 font-bold text-amber-300">{entry.rank}</td>
                  <td className="max-w-[130px] truncate py-2.5 pr-2 font-medium text-white lg:max-w-[200px]">
                    {entry.name}
                  </td>
                  <td className="py-2.5 pr-2 text-right text-slate-400">{entry.exactCount}</td>
                  <td className="py-2.5 text-right font-bold text-emerald-300">
                    {entry.totalPoints}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}
