import { RefreshCw, Trophy } from 'lucide-react';
import { useCallback, useContext, useEffect, useState } from 'react';
import { AuthContext } from '../context/authContextObject';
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
  const auth = useContext(AuthContext);
  const user = auth?.user ?? null;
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

  const showPodium = entries.length >= 3;
  const podiumEntries = showPodium ? entries.slice(0, 3) : [];
  const tableEntries = showPodium ? entries.slice(3) : entries;

  return (
    <Card>
      <div className="mb-3 flex items-center justify-between gap-2">
        <div>
          <h2 className="flex items-center gap-2 text-base font-bold text-white">
            <Trophy className="h-4 w-4 text-[#F5B942]" aria-hidden="true" />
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
        <div className="space-y-3">
          {showPodium && (
            <div className="grid grid-cols-3 gap-2" aria-label="Top three predictors">
              {podiumEntries.map((entry) => {
                const isMe = Boolean(user && entry.userId === user.id);
                const podiumStyle =
                  entry.rank === 1
                    ? 'border-[#F5B942]/60 bg-[#F5B942]/10'
                    : entry.rank === 2
                      ? 'border-slate-500/50 bg-[#16233F]/70'
                      : 'border-amber-700/50 bg-amber-900/15';
                return (
                  <div
                    key={entry.userId}
                    className={`rounded-xl border p-2.5 text-center ${podiumStyle} ${
                      isMe ? 'ring-1 ring-[#28B4FF]' : ''
                    }`}
                  >
                    <span className="font-score text-xs font-bold text-[#F5B942]">
                      #{entry.rank}
                    </span>
                    <p className="mt-0.5 truncate text-xs font-semibold text-white">
                      {entry.name}
                    </p>
                    <p className="font-score mt-1 text-base font-bold text-[#2FD48F]">
                      {entry.totalPoints} pts
                    </p>
                    <p className="font-score text-[11px] text-slate-400">
                      {entry.exactCount}E • {entry.adjacentCount ?? 0}A
                    </p>
                  </div>
                );
              })}
            </div>
          )}

          {tableEntries.length > 0 && (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-800 text-[11px] font-semibold text-slate-400">
                    <th className="py-2 pr-2">#</th>
                    <th className="py-2 pr-2">Fan</th>
                    <th className="py-2 pr-2 text-right">Exact</th>
                    <th className="py-2 pr-2 text-right">Adj</th>
                    <th className="py-2 text-right">Pts</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-800/70">
                  {tableEntries.map((entry) => {
                    const isMe = Boolean(user && entry.userId === user.id);
                    const isFirst = !showPodium && entry.rank === 1;
                    return (
                      <tr
                        key={entry.userId}
                        className={`text-slate-200 ${
                          isMe
                            ? 'bg-[#28B4FF]/10'
                            : isFirst
                              ? 'bg-[#F5B942]/10'
                              : ''
                        }`}
                      >
                        <td className="py-2.5 pr-2">
                          <span
                            className={`font-score inline-flex h-6 w-6 items-center justify-center rounded-md border text-[11px] font-bold ${
                              isFirst
                                ? 'border-[#F5B942]/60 bg-[#F5B942]/20 text-amber-200'
                                : 'border-slate-800 bg-[#050B18] text-slate-300'
                            }`}
                          >
                            {entry.rank}
                          </span>
                        </td>
                        <td className="max-w-[130px] truncate py-2.5 pr-2 font-semibold text-white">
                          {entry.name}
                          {isMe && (
                            <span className="ml-1.5 text-[10px] font-bold text-[#28B4FF]">
                              (You)
                            </span>
                          )}
                        </td>
                        <td className="font-score py-2.5 pr-2 text-right text-slate-400">
                          {entry.exactCount}
                        </td>
                        <td className="font-score py-2.5 pr-2 text-right text-slate-400">
                          {entry.adjacentCount ?? 0}
                        </td>
                        <td className="font-score py-2.5 text-right font-bold text-[#2FD48F]">
                          {entry.totalPoints}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </Card>
  );
}
