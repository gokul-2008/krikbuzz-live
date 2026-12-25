import { Radio, Sparkles } from 'lucide-react';
import type { BallEventData, CommentaryItem } from '../types/api';
import { Card } from './ui/Card';
import { EmptyState } from './ui/EmptyState';

export interface CommentaryFeedProps {
  balls: BallEventData[];
  commentaryBySeq?: Record<number, CommentaryItem>;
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

function getBadgeStyle(ball: BallEventData): string {
  if (ball.wicket.isWicket) {
    return 'bg-rose-500/20 text-rose-300 border-rose-500/40';
  }
  if (ball.runs.batter === 6) {
    return 'bg-amber-400/25 text-amber-200 border-amber-400/70 shadow-sm shadow-amber-500/10';
  }
  if (ball.runs.batter === 4) {
    return 'bg-amber-500/15 text-amber-200 border-amber-400/45';
  }
  if (!ball.isLegal) {
    return 'bg-slate-800 text-slate-200 border-slate-600';
  }
  return 'bg-slate-800/80 text-slate-300 border-slate-700';
}

function getEntryStyle(ball: BallEventData): string {
  if (ball.wicket.isWicket) {
    return 'border-rose-500/40 bg-rose-950/20';
  }
  if (ball.runs.batter === 6) {
    return 'border-amber-400/55 bg-amber-500/15 shadow-sm shadow-amber-500/10';
  }
  if (ball.runs.batter === 4) {
    return 'border-amber-400/30 bg-amber-500/10';
  }
  return 'border-slate-800/90 bg-slate-950/60';
}

export function CommentaryFeed({ balls, commentaryBySeq = {} }: CommentaryFeedProps) {
  return (
    <Card>
      <div className="mb-4 flex items-center justify-between gap-2">
        <div>
          <h2 className="text-base font-semibold text-white">Ball-by-Ball Commentary</h2>
          <p className="text-xs text-slate-400">
            Live delivery summaries and AI commentary
          </p>
        </div>
        <span className="rounded-full bg-slate-800 px-2.5 py-1 tabular-nums text-xs font-medium text-slate-300">
          {balls.length} {balls.length === 1 ? 'delivery' : 'deliveries'}
        </span>
      </div>

      {balls.length === 0 ? (
        <EmptyState
          icon={<Radio className="h-7 w-7 text-slate-500" aria-hidden="true" />}
          title="No deliveries recorded yet"
          description="Deliveries will appear here in sequence order as soon as the match begins."
        />
      ) : (
        <ol className="space-y-2.5" aria-label="Ball-by-ball commentary">
          {balls.map((ball, index) => {
            const extrasLabel = formatExtrasText(ball);
            const commentary = commentaryBySeq[ball.seq];
            const isLatest = index === balls.length - 1;
            return (
              <li
                key={ball.seq}
                className={`rounded-xl border p-3 transition-colors ${getEntryStyle(ball)}`}
              >
                <div className="flex items-start justify-between gap-3">
                  <div className="flex min-w-0 items-start gap-3">
                    <div className="flex shrink-0 flex-col items-center gap-1">
                      <span className="rounded-md bg-slate-800 px-2 py-0.5 tabular-nums text-xs font-bold text-slate-200">
                        {ball.overLabel}
                      </span>
                      <span className="tabular-nums text-[10px] text-slate-500">#{ball.seq}</span>
                    </div>

                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-400">
                        <span className="font-medium text-slate-200">
                          {ball.bowler} to {ball.batter}
                        </span>
                        <span>• Inn {ball.innings}</span>
                        {isLatest && (
                          <span className="rounded bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-bold uppercase text-emerald-300">
                            Latest
                          </span>
                        )}
                        {extrasLabel && (
                          <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-slate-300">
                            {extrasLabel}
                          </span>
                        )}
                        {ball.wicket.isWicket && (
                          <span className="rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] font-bold uppercase text-rose-300">
                            Wicket{ball.wicket.kind ? ` (${ball.wicket.kind})` : ''}
                            {ball.wicket.playerOut ? ` — ${ball.wicket.playerOut}` : ''}
                          </span>
                        )}
                      </div>

                      <p className="text-sm text-slate-200">
                        {commentary ? commentary.text : ball.summary}
                      </p>

                      {commentary ? (
                        <div className="flex items-center gap-1.5 pt-0.5">
                          {commentary.source === 'GEMINI' ? (
                            <span className="inline-flex items-center gap-1 rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-300">
                              <Sparkles className="h-2.5 w-2.5" aria-hidden="true" />
                              AI-generated commentary
                            </span>
                          ) : (
                            <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-medium text-slate-400">
                              Deterministic fallback commentary
                            </span>
                          )}
                        </div>
                      ) : null}
                    </div>
                  </div>

                  <span
                    className={`shrink-0 rounded-lg border px-2.5 py-1 tabular-nums text-xs font-bold ${getBadgeStyle(ball)}`}
                  >
                    {ball.wicket.isWicket ? 'W' : `${ball.runs.total}r`}
                  </span>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </Card>
  );
}
