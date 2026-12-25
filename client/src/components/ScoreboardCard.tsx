import { Activity, Wifi, WifiOff } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import type { StreamConnectionStatus } from '../hooks/useMatchStream';
import type { BallEventData, MatchSummary, ScoreboardSummary } from '../types/api';
import { formatBallChipText, formatOversFromLegalBalls } from '../utils/cricketFormat';
import type { MatchAnalyticsResult } from '../utils/matchAnalytics';
import type { PredictableOverTarget } from '../utils/predictionUtils';
import { OverStrip } from './OverStrip';
import { WicketAlertsButton } from './WicketAlertsButton';

export interface ScoreboardCardProps {
  match: MatchSummary;
  scoreboard: ScoreboardSummary;
  recentBalls: BallEventData[];
  connectionStatus: StreamConnectionStatus;
  analytics?: MatchAnalyticsResult;
  nextPredictableOver?: PredictableOverTarget | null;
  onSelectPlayedOver?: (innings: 1 | 2, over: number) => void;
  onSelectPredictOver?: () => void;
  showWicketAlerts?: boolean;
  isOfflineCache?: boolean;
}

function getTeamAccentBorder(teamShort: string): string {
  const code = teamShort.trim().toUpperCase();
  if (code === 'IND') return 'border-l-[#28B4FF]';
  if (code === 'AUS') return 'border-l-[#F5B942]';
  return 'border-l-slate-500';
}

function getTeamAccentDot(teamShort: string): string {
  const code = teamShort.trim().toUpperCase();
  if (code === 'IND') return 'bg-[#28B4FF]';
  if (code === 'AUS') return 'bg-[#F5B942]';
  return 'bg-slate-400';
}

function getBallChipClasses(ball: BallEventData): string {
  if (ball.wicket.isWicket) {
    return 'border-[#FF5A6E]/80 bg-[#FF5A6E]/20 text-rose-100';
  }
  if (ball.runs.batter === 6) {
    return 'border-[#F5B942] bg-[#F5B942]/25 text-amber-100';
  }
  if (ball.runs.batter === 4) {
    return 'border-[#F5B942]/65 bg-[#F5B942]/15 text-amber-200';
  }
  if (!ball.isLegal || ball.extraType !== 'NONE') {
    return 'border-[#28B4FF]/45 bg-[#28B4FF]/10 text-sky-200';
  }
  if (ball.runs.total === 0) {
    return 'border-slate-800 bg-[#050B18] text-slate-400';
  }
  return 'border-slate-700 bg-[#16233F] text-slate-100';
}

function ConnectionBadge({
  status,
  lastSeq,
}: {
  status: StreamConnectionStatus;
  lastSeq: number;
}) {
  const diagTitle = `Last sequence #${lastSeq}`;
  if (status === 'live') {
    return (
      <span
        title={diagTitle}
        className="inline-flex items-center gap-1.5 rounded-full border border-[#2FD48F]/35 bg-[#2FD48F]/10 px-2.5 py-1 text-xs font-medium text-[#2FD48F]"
      >
        <Wifi className="h-3.5 w-3.5" aria-hidden="true" />
        Stream Connected
      </span>
    );
  }
  if (status === 'reconnecting' || status === 'connecting') {
    return (
      <span
        title={diagTitle}
        className="inline-flex items-center gap-1.5 rounded-full border border-[#F5B942]/35 bg-[#F5B942]/10 px-2.5 py-1 text-xs font-medium text-[#F5B942]"
      >
        <Activity className="h-3.5 w-3.5 animate-pulse" aria-hidden="true" />
        {status === 'reconnecting' ? 'Reconnecting...' : 'Connecting...'}
      </span>
    );
  }
  return (
    <span
      title={diagTitle}
      className="inline-flex items-center gap-1.5 rounded-full border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs font-medium text-slate-300"
    >
      <WifiOff className="h-3.5 w-3.5" aria-hidden="true" />
      Offline
    </span>
  );
}

export function ScoreboardCard({
  match,
  scoreboard,
  recentBalls,
  connectionStatus,
  analytics,
  nextPredictableOver,
  onSelectPlayedOver,
  onSelectPredictOver,
  showWicketAlerts = false,
  isOfflineCache = false,
}: ScoreboardCardProps) {
  const currentInnings =
    scoreboard.innings.find((inn) => inn.inningsNumber === scoreboard.currentInnings) ??
    scoreboard.innings[0];
  const otherInnings = scoreboard.innings.find(
    (inn) => inn.inningsNumber !== scoreboard.currentInnings,
  );

  const isLive = scoreboard.status === 'LIVE';
  const totalInningsBalls = match.maxOvers * 6;
  const currentLegalBalls = currentInnings?.legalBalls ?? 0;
  const ballsRemaining = Math.max(0, totalInningsBalls - currentLegalBalls);
  const target = currentInnings?.target;
  const runsRequired =
    target !== undefined && currentInnings ? Math.max(0, target - currentInnings.runs) : null;
  const requiredRunRate =
    runsRequired !== null && ballsRemaining > 0
      ? ((runsRequired / ballsRemaining) * 6).toFixed(2)
      : null;
  const chaseProgressPct =
    target !== undefined && target > 0 && currentInnings
      ? Math.min(100, Math.round((currentInnings.runs / target) * 100))
      : 0;

  // Row 3: current over deliveries
  const currentOverIndex = Math.floor(currentLegalBalls / 6);
  const thisOverBalls = recentBalls.filter(
    (b) => b.innings === scoreboard.currentInnings && b.over === currentOverIndex,
  );
  const displayBalls = thisOverBalls.length > 0 ? thisOverBalls : recentBalls.slice(-6);

  // Sticky mobile score bar visibility via IntersectionObserver
  const heroRef = useRef<HTMLElement | null>(null);
  const [heroOutOfView, setHeroOutOfView] = useState(false);

  useEffect(() => {
    const el = heroRef.current;
    if (!el || typeof IntersectionObserver === 'undefined') {
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) {
          setHeroOutOfView(!entry.isIntersecting);
        }
      },
      { threshold: 0.05 },
    );
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Polite live announcement once per completed over or wicket
  const [announcement, setAnnouncement] = useState('');
  const lastAnnouncedRef = useRef<string>('');
  useEffect(() => {
    const latest = recentBalls[recentBalls.length - 1];
    if (!latest) return;
    if (latest.wicket.isWicket) {
      const key = `w-${latest.seq}`;
      if (lastAnnouncedRef.current !== key) {
        lastAnnouncedRef.current = key;
        const out = latest.wicket.playerOut ?? latest.batter;
        setAnnouncement(
          `Wicket! ${out} out at ${latest.overLabel}. ${currentInnings ? `${currentInnings.battingTeam} ${currentInnings.runs} for ${currentInnings.wickets}` : ''}`,
        );
      }
    } else if (latest.isLegal && latest.ballNumber === 6) {
      const key = `o-${latest.innings}-${latest.over}`;
      if (lastAnnouncedRef.current !== key) {
        lastAnnouncedRef.current = key;
        setAnnouncement(
          `End of over ${latest.over + 1}. ${currentInnings ? `${currentInnings.battingTeam} ${currentInnings.runs} for ${currentInnings.wickets}` : ''}`,
        );
      }
    }
  }, [recentBalls, currentInnings]);

  const currentInningsAnalytics =
    analytics?.byInnings[scoreboard.currentInnings] ?? null;

  return (
    <>
      {/* Sticky compact mobile score bar when main hero leaves viewport */}
      {heroOutOfView && currentInnings && (
        <div
          aria-hidden="true"
          className="fixed inset-x-0 top-[61px] z-20 flex items-center justify-between border-b border-slate-800 bg-[#050B18]/95 px-4 py-2 backdrop-blur-md lg:hidden"
        >
          <div className="flex items-center gap-2">
            {isLive && <span className="h-2 w-2 rounded-full bg-[#2FD48F]" />}
            <span className="font-score text-lg font-bold text-white">
              {currentInnings.battingTeam} {currentInnings.runs}/{currentInnings.wickets}
            </span>
            <span className="font-score text-sm text-slate-300">
              ({currentInnings.overs || formatOversFromLegalBalls(currentInnings.legalBalls)} ov)
            </span>
          </div>
          <div className="font-score text-sm text-slate-300">
            {runsRequired !== null && target !== undefined
              ? `Need ${runsRequired} off ${ballsRemaining}b`
              : `CRR ${currentInnings.runRate.toFixed(2)}`}
          </div>
        </div>
      )}

      <section
        ref={heroRef}
        aria-label="Live Match Scoreboard"
        className="w-full min-w-0 overflow-hidden rounded-2xl border border-slate-800/90 border-t-2 border-t-[#28B4FF] bg-gradient-to-b from-[#0B1428] to-[#050B18] p-4 shadow-xl shadow-black/40 sm:p-6"
      >
        <p className="sr-only" aria-live="polite">
          {announcement}
        </p>

        {/* Row 1: Match title, format, innings, LIVE, connection, wicket alerts */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800/80 pb-3.5">
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="rounded bg-[#16233F] px-2 py-0.5 text-xs font-semibold text-[#28B4FF]">
                {match.format}
              </span>
              {isLive ? (
                <span className="inline-flex items-center gap-1.5 rounded-full border border-[#2FD48F]/35 bg-[#2FD48F]/15 px-2.5 py-0.5 text-xs font-semibold text-[#2FD48F]">
                  <span
                    className="h-2 w-2 animate-pulse rounded-full bg-[#2FD48F]"
                    aria-hidden="true"
                  />
                  LIVE
                </span>
              ) : (
                <span className="rounded-full bg-[#16233F] px-2.5 py-0.5 text-xs font-semibold text-slate-200">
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
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <ConnectionBadge status={connectionStatus} lastSeq={scoreboard.lastSeq} />
            {showWicketAlerts && (
              <WicketAlertsButton
                matchId={match.matchId}
                isOfflineCache={isOfflineCache}
                compact
              />
            )}
          </div>
        </div>

        {/* Row 2: Main Score Hero & Chase */}
        {currentInnings && (
          <div
            className={`mt-4 border-l-4 pl-4 sm:pl-5 ${getTeamAccentBorder(
              currentInnings.battingTeam,
            )}`}
          >
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <div className="flex items-center gap-2">
                  <span
                    className={`h-2.5 w-2.5 rounded-full ${getTeamAccentDot(
                      currentInnings.battingTeam,
                    )}`}
                    aria-hidden="true"
                  />
                  <span className="text-sm font-bold tracking-wide text-slate-200">
                    {currentInnings.battingTeam} Batting
                  </span>
                </div>

                <div className="mt-1 flex flex-wrap items-baseline gap-3">
                  <span className="font-score text-[68px] font-bold leading-none tracking-tight text-white sm:text-[96px] lg:text-[116px]">
                    {currentInnings.runs}/{currentInnings.wickets}
                  </span>
                  <span className="font-score text-2xl font-semibold text-slate-300 sm:text-3xl">
                    ({currentInnings.overs || formatOversFromLegalBalls(currentInnings.legalBalls)}{' '}
                    ov)
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-5 sm:gap-7">
                <div>
                  <p className="text-xs font-medium text-slate-400">CRR</p>
                  <p className="font-score text-2xl font-bold text-white sm:text-3xl">
                    {currentInnings.runRate.toFixed(2)}
                  </p>
                </div>

                {target !== undefined && (
                  <>
                    <div>
                      <p className="text-xs font-medium text-[#F5B942]">Target</p>
                      <p className="font-score text-2xl font-bold text-[#F5B942] sm:text-3xl">
                        {target}
                      </p>
                    </div>
                    {requiredRunRate !== null && (
                      <div>
                        <p className="text-xs font-medium text-slate-400">RRR</p>
                        <p className="font-score text-2xl font-bold text-[#28B4FF] sm:text-3xl">
                          {requiredRunRate}
                        </p>
                      </div>
                    )}
                  </>
                )}
              </div>
            </div>

            {runsRequired !== null && target !== undefined && (
              <div className="mt-3 space-y-2">
                <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                  <span className="font-medium text-[#F5B942]">
                    {runsRequired === 0
                      ? `${currentInnings.battingTeam} reached target ${target}`
                      : `${currentInnings.battingTeam} need ${runsRequired} more run${
                          runsRequired === 1 ? '' : 's'
                        } from ${ballsRemaining} ball${ballsRemaining === 1 ? '' : 's'}`}
                  </span>
                  {otherInnings && (
                    <span className="font-score text-sm text-slate-300">
                      1st Inn: {otherInnings.battingTeam} {otherInnings.runs}/{otherInnings.wickets}{' '}
                      ({otherInnings.overs || formatOversFromLegalBalls(otherInnings.legalBalls)}{' '}
                      ov)
                    </span>
                  )}
                </div>
                <div
                  className="h-1.5 w-full overflow-hidden rounded-full bg-[#16233F]"
                  aria-hidden="true"
                >
                  <div
                    className="h-full rounded-full bg-gradient-to-r from-[#28B4FF] to-[#F5B942] transition-all"
                    style={{ width: `${chaseProgressPct}%` }}
                  />
                </div>
              </div>
            )}

            {runsRequired === null && otherInnings && (
              <p className="mt-2 font-score text-sm text-slate-300">
                Innings {otherInnings.inningsNumber}: {otherInnings.battingTeam}{' '}
                {otherInnings.runs}/{otherInnings.wickets} (
                {otherInnings.overs || formatOversFromLegalBalls(otherInnings.legalBalls)} ov, RR{' '}
                {otherInnings.runRate.toFixed(2)})
              </p>
            )}
          </div>
        )}

        {/* Row 3: This Over */}
        <div className="mt-5 border-t border-slate-800/80 pt-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-semibold text-slate-300">
              {thisOverBalls.length > 0 ? `This Over (Over ${currentOverIndex + 1})` : 'Recent Deliveries'}
            </span>
            <div className="flex flex-wrap items-center gap-2" aria-label="Recent deliveries">
              {displayBalls.length === 0 ? (
                <span className="text-xs text-slate-500">Waiting for deliveries...</span>
              ) : (
                displayBalls.map((ball) => (
                  <span
                    key={ball.seq}
                    title={`${ball.overLabel} — ${ball.summary}`}
                    className={`font-score inline-flex h-10 min-w-[2.5rem] items-center justify-center rounded-xl border px-2.5 text-base font-bold ${getBallChipClasses(
                      ball,
                    )}`}
                  >
                    {formatBallChipText(ball)}
                  </span>
                ))
              )}
            </div>
          </div>
        </div>

        {/* Row 4: Signature Over Strip */}
        {currentInnings && (
          <div className="mt-4 border-t border-slate-800/80 pt-3.5">
            <OverStrip
              maxOvers={match.maxOvers}
              inningsNumber={scoreboard.currentInnings}
              currentLegalBalls={currentLegalBalls}
              inningsAnalytics={currentInningsAnalytics}
              nextPredictableOver={nextPredictableOver}
              onSelectPlayedOver={onSelectPlayedOver}
              onSelectPredictOver={onSelectPredictOver}
            />
          </div>
        )}
      </section>
    </>
  );
}
