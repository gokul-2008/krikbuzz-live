import { Activity, Wifi, WifiOff } from 'lucide-react';
import type { StreamConnectionStatus } from '../hooks/useMatchStream';
import type { BallEventData, MatchSummary, ScoreboardSummary } from '../types/api';
import { formatBallChipText, formatOversFromLegalBalls } from '../utils/cricketFormat';
import { Card } from './ui/Card';

export interface ScoreboardCardProps {
  match: MatchSummary;
  scoreboard: ScoreboardSummary;
  recentBalls: BallEventData[];
  connectionStatus: StreamConnectionStatus;
}

function getBallChipClasses(ball: BallEventData): string {
  if (ball.wicket.isWicket) {
    return 'border-rose-500/60 bg-rose-500/20 text-rose-200';
  }
  if (ball.runs.batter === 4 || ball.runs.batter === 6) {
    return 'border-amber-400/75 bg-amber-400/15 text-amber-200 shadow-sm shadow-amber-500/10';
  }
  if (!ball.isLegal || ball.extraType !== 'NONE') {
    return 'border-slate-600 bg-slate-800 text-slate-200';
  }
  return 'border-slate-700 bg-slate-900 text-slate-300';
}

function ConnectionBadge({ status }: { status: StreamConnectionStatus }) {
  if (status === 'live') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-1 text-[11px] font-medium text-emerald-300">
        <Wifi className="h-3 w-3" aria-hidden="true" />
        Stream Connected
      </span>
    );
  }
  if (status === 'reconnecting' || status === 'connecting') {
    return (
      <span className="inline-flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-[11px] font-medium text-amber-300">
        <Activity className="h-3 w-3 animate-pulse" aria-hidden="true" />
        {status === 'reconnecting' ? 'Reconnecting...' : 'Connecting...'}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-slate-700 bg-slate-800 px-2.5 py-1 text-[11px] font-medium text-slate-300">
      <WifiOff className="h-3 w-3" aria-hidden="true" />
      Offline
    </span>
  );
}

export function ScoreboardCard({
  match,
  scoreboard,
  recentBalls,
  connectionStatus,
}: ScoreboardCardProps) {
  const currentInnings =
    scoreboard.innings.find((inn) => inn.inningsNumber === scoreboard.currentInnings) ??
    scoreboard.innings[0];
  const otherInnings = scoreboard.innings.find(
    (inn) => inn.inningsNumber !== scoreboard.currentInnings,
  );

  const isLive = scoreboard.status === 'LIVE';
  const target = currentInnings?.target;
  const runsRequired =
    target !== undefined && currentInnings ? Math.max(0, target - currentInnings.runs) : null;
  const stripBalls = recentBalls.slice(-12);

  return (
    <Card className="border-slate-800/90 border-t-2 border-t-sky-400/80 bg-gradient-to-br from-[#0B1328] via-slate-900 to-[#050A18]">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded border border-sky-400/30 bg-sky-500/10 px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-sky-200">
              {match.format}
            </span>
            {isLive ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-bold uppercase tracking-wider text-emerald-300">
                <span className="h-2 w-2 animate-pulse rounded-full bg-emerald-400" aria-hidden="true" />
                LIVE
              </span>
            ) : (
              <span className="rounded-full bg-slate-800 px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-slate-300">
                {scoreboard.status}
              </span>
            )}
            <span className="text-xs text-slate-400">
              Innings {scoreboard.currentInnings} of 2
            </span>
          </div>
          <h1 className="text-lg font-bold tracking-tight text-white sm:text-xl">
            {match.title}
          </h1>
          <p className="text-xs text-slate-400">
            {match.teams.teamA.name} ({match.teams.teamA.shortName}) vs {match.teams.teamB.name} (
            {match.teams.teamB.shortName})
          </p>
        </div>

        <div className="flex flex-col items-end gap-1.5">
          <ConnectionBadge status={connectionStatus} />
          <span className="tabular-nums text-[11px] text-slate-400">Seq #{scoreboard.lastSeq}</span>
        </div>
      </div>

      {currentInnings && (
        <div className="mt-5 rounded-xl border border-sky-500/20 bg-[#060C1B]/85 p-4">
          <div className="flex flex-wrap items-baseline justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-sky-300">
                {currentInnings.battingTeam} Batting
              </p>
              <div className="mt-1 flex items-baseline gap-2.5">
                <span className="tabular-nums text-3xl font-extrabold tracking-tight text-white sm:text-4xl">
                  {currentInnings.runs}/{currentInnings.wickets}
                </span>
                <span className="tabular-nums text-sm font-medium text-slate-300">
                  ({currentInnings.overs || formatOversFromLegalBalls(currentInnings.legalBalls)} ov)
                </span>
              </div>
            </div>

            <div className="flex flex-wrap gap-3 text-right">
              <div className="rounded-lg border border-slate-800/90 bg-slate-900/70 px-3 py-1.5">
                <p className="text-[11px] uppercase tracking-wider text-slate-400">CRR</p>
                <p className="tabular-nums text-base font-bold text-slate-100">
                  {currentInnings.runRate.toFixed(2)}
                </p>
              </div>
              {target !== undefined && (
                <div className="rounded-lg border border-amber-400/30 bg-amber-400/10 px-3 py-1.5">
                  <p className="text-[11px] uppercase tracking-wider text-amber-300">Target</p>
                  <p className="tabular-nums text-base font-bold text-amber-200">{target}</p>
                </div>
              )}
            </div>
          </div>

          {runsRequired !== null && target !== undefined && (
            <p className="mt-2 tabular-nums text-xs font-medium text-amber-200">
              {runsRequired === 0
                ? `${currentInnings.battingTeam} reached target ${target}`
                : `${currentInnings.battingTeam} need ${runsRequired} more run${runsRequired === 1 ? '' : 's'} to win`}
            </p>
          )}

          {otherInnings && (
            <div className="mt-3 border-t border-slate-800/80 pt-2.5 tabular-nums text-xs text-slate-400">
              Innings {otherInnings.inningsNumber}:{' '}
              <span className="font-semibold text-slate-200">
                {otherInnings.battingTeam} {otherInnings.runs}/{otherInnings.wickets}
              </span>{' '}
              ({otherInnings.overs || formatOversFromLegalBalls(otherInnings.legalBalls)} ov, RR{' '}
              {otherInnings.runRate.toFixed(2)})
            </div>
          )}
        </div>
      )}

      <div className="mt-4">
        <p className="mb-2 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          Recent Deliveries
        </p>
        {stripBalls.length === 0 ? (
          <p className="text-xs text-slate-500">Waiting for deliveries...</p>
        ) : (
          <div className="flex flex-wrap gap-1.5" aria-label="Recent deliveries">
            {stripBalls.map((ball) => (
              <span
                key={ball.seq}
                title={`${ball.overLabel} — ${ball.summary}`}
                className={`inline-flex min-w-[2.1rem] items-center justify-center rounded-lg border px-2 py-1 tabular-nums text-xs font-bold ${getBallChipClasses(ball)}`}
              >
                {formatBallChipText(ball)}
              </span>
            ))}
          </div>
        )}
      </div>
    </Card>
  );
}
