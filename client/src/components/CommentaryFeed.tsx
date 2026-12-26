import { ArrowUp, ChevronDown, Radio, Sparkles } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { BallEventData, CommentaryItem } from '../types/api';
import type { MatchAnalyticsResult } from '../utils/matchAnalytics';
import { EmptyState } from './ui/EmptyState';

export interface CommentaryFeedProps {
  balls: BallEventData[];
  commentaryBySeq?: Record<number, CommentaryItem>;
  analytics?: MatchAnalyticsResult;
  initialOverLimit?: number;
  selectedOverFocus?: { innings: 1 | 2; over: number } | null;
}

interface OverGroup {
  key: string;
  innings: 1 | 2;
  over: number;
  overNumber: number;
  ballsNewestFirst: BallEventData[];
  runs: number;
  wickets: number;
  cumulativeScore?: string;
}

function formatExtrasText(ball: BallEventData): string | null {
  if (ball.extraType === 'NONE') {
    return null;
  }
  const parts: string[] = [];
  if (ball.runs.wide > 0) parts.push(`${ball.runs.wide} wide`);
  if (ball.runs.noBall > 0) parts.push(`${ball.runs.noBall} no-ball`);
  if (ball.runs.bye > 0) parts.push(`${ball.runs.bye} bye`);
  if (ball.runs.legBye > 0) parts.push(`${ball.runs.legBye} leg-bye`);
  return parts.length > 0 ? parts.join(' + ') : ball.extraType;
}

function getBallTokenStyle(ball: BallEventData): string {
  if (ball.wicket.isWicket) {
    return 'border-[#FF5A6E]/70 bg-[#FF5A6E]/20 text-rose-100';
  }
  if (ball.runs.batter === 6) {
    return 'border-[#F5B942] bg-[#F5B942]/25 text-amber-100';
  }
  if (ball.runs.batter === 4) {
    return 'border-[#28B4FF]/70 bg-[#28B4FF]/15 text-sky-100';
  }
  if (!ball.isLegal || ball.extraType !== 'NONE') {
    return 'border-[#28B4FF]/40 bg-[#16233F] text-sky-200';
  }
  if (ball.runs.total === 0) {
    return 'border-slate-700 bg-[#050B18] text-slate-400';
  }
  return 'border-slate-600 bg-[#16233F] text-white';
}

function getEntryStyle(ball: BallEventData, isNewest: boolean): string {
  if (ball.wicket.isWicket) {
    return 'border-[#FF5A6E]/45 bg-[#FF5A6E]/10';
  }
  if (ball.runs.batter === 6) {
    return 'border-[#F5B942]/55 bg-[#F5B942]/10';
  }
  if (ball.runs.batter === 4) {
    return 'border-[#28B4FF]/45 bg-[#28B4FF]/10';
  }
  if (isNewest) {
    return 'border-[#2FD48F]/40 bg-[#2FD48F]/5';
  }
  return 'border-slate-800/80 bg-[#0B1428]/60';
}

export function CommentaryFeed({
  balls,
  commentaryBySeq = {},
  analytics,
  initialOverLimit = 4,
  selectedOverFocus = null,
}: CommentaryFeedProps) {
  const [showAllOvers, setShowAllOvers] = useState(false);
  const [pendingNewBalls, setPendingNewBalls] = useState(0);
  const topRef = useRef<HTMLDivElement | null>(null);
  const prevLenRef = useRef<number>(balls.length);
  const latestSeq = balls.length > 0 ? balls[balls.length - 1]!.seq : 0;

  useEffect(() => {
    const delta = balls.length - prevLenRef.current;
    prevLenRef.current = balls.length;
    if (delta <= 0) return;

    const topEl = topRef.current;
    if (!topEl) return;
    const rect = topEl.getBoundingClientRect();
    // User is scrolled below the top of commentary reading older balls
    if (rect.top < 0) {
      setPendingNewBalls((n) => n + delta);
    }
  }, [balls.length]);

  useEffect(() => {
    if (!selectedOverFocus) return;
    const id = `commentary-over-${selectedOverFocus.innings}-${selectedOverFocus.over}`;
    requestAnimationFrame(() => {
      const target = document.getElementById(id);
      target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }, [selectedOverFocus]);

  const overGroups: OverGroup[] = useMemo(() => {
    if (balls.length === 0) return [];
    const sortedAsc = [...balls].sort((a, b) => a.seq - b.seq);
    const map = new Map<string, OverGroup>();

    for (const ball of sortedAsc) {
      const key = `${ball.innings}:${ball.over}`;
      let group = map.get(key);
      if (!group) {
        group = {
          key,
          innings: ball.innings,
          over: ball.over,
          overNumber: ball.over + 1,
          ballsNewestFirst: [],
          runs: 0,
          wickets: 0,
        };
        map.set(key, group);
      }
      group.ballsNewestFirst.unshift(ball);
      group.runs += ball.runs.total;
      if (ball.wicket.isWicket) {
        group.wickets += 1;
      }
    }

    // Attach cumulative score only when innings analytics is validated (complete history)
    if (analytics) {
      for (const group of map.values()) {
        const innAnalytic = analytics.byInnings[group.innings];
        if (innAnalytic?.isValidated) {
          const overAnalytic = innAnalytic.overs.find((o) => o.over === group.over);
          if (overAnalytic) {
            const wktsUpToOver = innAnalytic.wicketTimeline.filter(
              (w) => w.over <= group.over,
            ).length;
            group.cumulativeScore = `${innAnalytic.battingTeam} ${overAnalytic.cumulativeRuns}/${wktsUpToOver}`;
          }
        }
      }
    }

    return Array.from(map.values()).reverse();
  }, [balls, analytics]);

  const visibleGroups =
    showAllOvers || Boolean(selectedOverFocus)
      ? overGroups
      : overGroups.slice(0, Math.max(1, initialOverLimit));
  const hiddenOversCount = Math.max(0, overGroups.length - visibleGroups.length);

  const jumpToLatest = () => {
    setPendingNewBalls(0);
    topRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };

  return (
    <section
      ref={topRef}
      aria-label="Ball-by-Ball Commentary"
      className="relative [overflow-anchor:none] pt-2"
    >
      <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-bold text-white">Ball-by-Ball Commentary</h2>
          <p className="text-xs text-slate-400">
            Newest deliveries first • grouped by over
          </p>
        </div>
        <span className="font-score rounded-full border border-slate-800 bg-[#0B1428] px-2.5 py-1 text-xs font-semibold text-slate-300">
          Latest {balls.length} {balls.length === 1 ? 'delivery' : 'deliveries'}
        </span>
      </div>

      {pendingNewBalls > 0 && (
        <div className="sticky top-20 z-10 flex h-0 items-start justify-center overflow-visible">
          <button
            type="button"
            onClick={jumpToLatest}
            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-full border border-[#28B4FF]/50 bg-[#16233F] px-3.5 py-1.5 text-xs font-semibold text-[#28B4FF] shadow-md hover:bg-[#28B4FF] hover:text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#28B4FF]"
          >
            <ArrowUp className="h-3.5 w-3.5" aria-hidden="true" />
            <span>
              {pendingNewBalls} new {pendingNewBalls === 1 ? 'ball' : 'balls'}
            </span>
          </button>
        </div>
      )}

      {balls.length === 0 ? (
        <EmptyState
          icon={<Radio className="h-7 w-7 text-slate-500" aria-hidden="true" />}
          title="No deliveries recorded yet"
          description="Deliveries will appear here in sequence order as soon as the match begins."
        />
      ) : (
        <div className="space-y-5">
          {visibleGroups.map((group) => (
            <div
              key={group.key}
              id={`commentary-over-${group.innings}-${group.over}`}
              className="space-y-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-2 text-xs">
                <div className="flex items-center gap-2">
                  <span className="font-score rounded bg-[#16233F] px-2 py-0.5 font-bold text-[#28B4FF]">
                    Inn {group.innings} • Over {group.overNumber}
                  </span>
                  {group.cumulativeScore && (
                    <span className="font-score font-semibold text-slate-200">
                      {group.cumulativeScore}
                    </span>
                  )}
                </div>
                <span className="font-score text-slate-400">
                  {group.runs} {group.runs === 1 ? 'run' : 'runs'}
                  {group.wickets > 0
                    ? ` • ${group.wickets} ${group.wickets === 1 ? 'wicket' : 'wickets'}`
                    : ''}
                </span>
              </div>

              <ol
                className="relative space-y-2.5 border-l-2 border-slate-800/90 pl-4"
                aria-label="Ball-by-ball commentary"
              >
                {group.ballsNewestFirst.map((ball) => {
                  const extrasLabel = formatExtrasText(ball);
                  const commentary = commentaryBySeq[ball.seq];
                  const isLatest = ball.seq === latestSeq;
                  const railColor = ball.wicket.isWicket
                    ? 'bg-[#FF5A6E]'
                    : ball.runs.batter === 6
                      ? 'bg-[#F5B942]'
                      : ball.runs.batter === 4
                        ? 'bg-[#28B4FF]'
                        : isLatest
                          ? 'bg-[#2FD48F]'
                          : 'bg-slate-600';

                  return (
                    <li
                      key={ball.seq}
                      className={`relative rounded-xl border p-3 transition-colors ${
                        isLatest ? 'animate-broadcast-enter' : ''
                      } ${getEntryStyle(ball, isLatest)}`}
                    >
                      <span
                        className={`absolute -left-[21px] top-4 h-2.5 w-2.5 rounded-full ring-4 ring-[#050B18] ${railColor}`}
                        aria-hidden="true"
                      />

                      <div className="flex items-start justify-between gap-3">
                        <div className="flex min-w-0 items-start gap-3">
                          <span className="font-score shrink-0 rounded-md border border-slate-700/80 bg-[#050B18] px-2 py-0.5 text-xs font-bold text-slate-100">
                            {ball.overLabel}
                          </span>

                          <div className="min-w-0 space-y-1">
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-400">
                              <span className="font-semibold text-slate-200">
                                {ball.bowler} to {ball.batter}
                              </span>
                              {isLatest && (
                                <span className="rounded bg-[#2FD48F]/20 px-1.5 py-0.5 text-[10px] font-bold text-[#2FD48F]">
                                  Latest
                                </span>
                              )}
                              {extrasLabel && (
                                <span className="rounded bg-[#16233F] px-1.5 py-0.5 text-[10px] font-semibold text-[#28B4FF]">
                                  {extrasLabel}
                                </span>
                              )}
                              {ball.wicket.isWicket && (
                                <span className="rounded bg-[#FF5A6E]/20 px-1.5 py-0.5 text-[10px] font-bold text-rose-200">
                                  Wicket{ball.wicket.kind ? ` (${ball.wicket.kind})` : ''}
                                  {ball.wicket.playerOut ? ` — ${ball.wicket.playerOut}` : ''}
                                </span>
                              )}
                            </div>

                            <p className="text-sm leading-relaxed text-slate-100">
                              {commentary ? commentary.text : ball.summary}
                            </p>

                            {commentary ? (
                              <div className="flex items-center gap-1.5 pt-0.5">
                                {commentary.source === 'GEMINI' ? (
                                  <span className="inline-flex items-center gap-1 rounded bg-[#28B4FF]/15 px-1.5 py-0.5 text-[11px] font-semibold text-[#28B4FF]">
                                    <Sparkles className="h-2.5 w-2.5" aria-hidden="true" />
                                    AI-generated commentary
                                  </span>
                                ) : (
                                  <span className="inline-flex items-center rounded bg-[#16233F]/80 px-1.5 py-0.5 text-[11px] font-medium text-slate-400">
                                    <span aria-hidden="true">Auto</span>
                                    <span className="sr-only">Deterministic fallback commentary</span>
                                  </span>
                                )}
                              </div>
                            ) : null}
                          </div>
                        </div>

                        <span
                          className={`font-score shrink-0 rounded-lg border px-2.5 py-1 text-xs font-bold ${getBallTokenStyle(ball)}`}
                        >
                          {ball.wicket.isWicket ? 'W' : `${ball.runs.total}r`}
                        </span>
                      </div>
                    </li>
                  );
                })}
              </ol>
            </div>
          ))}

          {hiddenOversCount > 0 && (
            <div className="pt-1 text-center">
              <button
                type="button"
                onClick={() => setShowAllOvers(true)}
                className="inline-flex min-h-[44px] items-center gap-1.5 rounded-xl border border-slate-700 bg-[#0B1428] px-4 py-2 text-xs font-semibold text-slate-200 hover:border-[#28B4FF] hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#28B4FF]"
              >
                <ChevronDown className="h-4 w-4" aria-hidden="true" />
                <span>
                  Show earlier overs ({hiddenOversCount} more{' '}
                  {hiddenOversCount === 1 ? 'over' : 'overs'})
                </span>
              </button>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
