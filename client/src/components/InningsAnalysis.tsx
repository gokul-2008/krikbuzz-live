import { BarChart3, TrendingUp, Zap } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { InningsAnalytics, MatchAnalyticsResult, OverAnalytics } from '../utils/matchAnalytics';

export interface InningsAnalysisProps {
  analytics: MatchAnalyticsResult;
  currentInnings: 1 | 2;
  maxOvers: number;
}

type AnalysisView = 'runs' | 'worm' | 'wickets';

function buildWormPath(
  overs: OverAnalytics[],
  maxOvers: number,
  maxScore: number,
  width: number,
  height: number,
  padX: number,
  padY: number,
): string {
  if (overs.length === 0) return '';
  const plotW = width - padX * 2;
  const plotH = height - padY * 2;
  const points = overs.map((o) => {
    const x = padX + (o.overNumber / Math.max(1, maxOvers)) * plotW;
    const y = padY + plotH - (o.cumulativeRuns / Math.max(1, maxScore)) * plotH;
    return `${x.toFixed(1)},${y.toFixed(1)}`;
  });
  const startX = padX;
  const startY = padY + plotH;
  return `M ${startX},${startY} L ${points.join(' L ')}`;
}

export function InningsAnalysis({
  analytics,
  currentInnings,
  maxOvers,
}: InningsAnalysisProps) {
  const [view, setView] = useState<AnalysisView>('runs');
  const [focusedOver, setFocusedOver] = useState<OverAnalytics | null>(null);

  const activeInnings: InningsAnalytics | null =
    analytics.byInnings[currentInnings] ?? analytics.innings1 ?? analytics.innings2;

  const completeOversCount = useMemo(() => {
    const i1 = analytics.innings1?.completeOvers.length ?? 0;
    const i2 = analytics.innings2?.completeOvers.length ?? 0;
    return Math.max(i1, i2);
  }, [analytics]);

  const activeOvers = useMemo(() => {
    if (!activeInnings) return [];
    return activeInnings.completeOvers.length > 0
      ? activeInnings.completeOvers
      : activeInnings.overs;
  }, [activeInnings]);

  const highestOver = activeInnings?.highestScoringOver ?? null;

  const allWickets = useMemo(() => {
    const w1 = analytics.innings1?.wicketTimeline ?? [];
    const w2 = analytics.innings2?.wicketTimeline ?? [];
    return [...w1, ...w2];
  }, [analytics]);

  const maxOverRuns = useMemo(() => {
    let peak = 12;
    for (const o of activeOvers) {
      if (o.runs > peak) peak = o.runs;
    }
    return peak;
  }, [activeOvers]);

  const maxCumulativeRuns = useMemo(() => {
    let peak = 20;
    for (const o of analytics.innings1?.overs ?? []) {
      if (o.cumulativeRuns > peak) peak = o.cumulativeRuns;
    }
    for (const o of analytics.innings2?.overs ?? []) {
      if (o.cumulativeRuns > peak) peak = o.cumulativeRuns;
    }
    return peak;
  }, [analytics]);

  const selectedDetail = focusedOver ?? activeOvers[activeOvers.length - 1] ?? null;

  return (
    <section aria-label="Innings Analysis" className="border-b border-slate-800/80 pb-6">
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-white">Innings Analysis</h2>
          <p className="text-xs text-slate-400">
            {analytics.isPartial && activeInnings?.representedOverRange
              ? `Partial history (Overs ${activeInnings.representedOverRange.minOver}–${activeInnings.representedOverRange.maxOver})`
              : analytics.isPartial
                ? 'Partial match history'
                : 'Validated against live scoreboard'}
          </p>
        </div>

        <div
          role="tablist"
          aria-label="Innings analysis views"
          className="inline-flex rounded-xl border border-slate-800 bg-[#0B1428] p-1"
        >
          {(
            [
              { id: 'runs', label: 'Runs/Over', Icon: BarChart3 },
              { id: 'worm', label: 'Worm', Icon: TrendingUp },
              { id: 'wickets', label: 'Wickets', Icon: Zap },
            ] as const
          ).map(({ id, label, Icon }) => {
            const selected = view === id;
            return (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setView(id)}
                className={`inline-flex min-h-[36px] items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#28B4FF] ${
                  selected
                    ? 'bg-[#28B4FF] text-slate-950'
                    : 'text-slate-300 hover:bg-[#16233F] hover:text-white'
                }`}
              >
                <Icon className="h-3.5 w-3.5" aria-hidden="true" />
                <span>{label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {completeOversCount < 1 ? (
        <div className="rounded-xl border border-dashed border-slate-800 bg-[#0B1428]/50 px-4 py-6 text-center text-sm text-slate-400">
          Innings analysis charts will appear after the first completed over.
        </div>
      ) : (
        <>
          {view === 'runs' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-300">
                <span>
                  {activeInnings?.battingTeam} Runs per Over
                  {highestOver
                    ? ` • Peak: Over ${highestOver.overNumber} (${highestOver.runs} runs)`
                    : ''}
                </span>
                {selectedDetail && (
                  <span className="font-score text-slate-200">
                    Over {selectedDetail.overNumber}: {selectedDetail.runs} runs,{' '}
                    {selectedDetail.wickets} wkt (RR {selectedDetail.runRate.toFixed(2)})
                  </span>
                )}
              </div>

              <div className="overflow-x-auto rounded-xl border border-slate-800/80 bg-[#0B1428]/70 p-3">
                <svg
                  viewBox="0 0 600 160"
                  className="h-40 w-full min-w-[320px]"
                  role="img"
                  aria-label="Runs per over bar chart"
                >
                  {activeOvers.map((over, idx) => {
                    const count = Math.max(activeOvers.length, 6);
                    const slotW = 560 / count;
                    const barW = Math.max(8, slotW * 0.65);
                    const x = 20 + idx * slotW + (slotW - barW) / 2;
                    const barH = Math.max(
                      6,
                      Math.round((over.runs / Math.max(1, maxOverRuns)) * 112),
                    );
                    const y = 132 - barH;
                    const isPeak = highestOver?.over === over.over;
                    const fill =
                      over.wickets > 0
                        ? '#FF5A6E'
                        : isPeak
                          ? '#F5B942'
                          : '#28B4FF';

                    return (
                      <g
                        key={`${over.innings}-${over.over}`}
                        tabIndex={0}
                        role="button"
                        aria-label={`Over ${over.overNumber}: ${over.runs} runs, ${over.wickets} wickets`}
                        onFocus={() => setFocusedOver(over)}
                        onMouseEnter={() => setFocusedOver(over)}
                        onClick={() => setFocusedOver(over)}
                        className="cursor-pointer outline-none"
                      >
                        <rect
                          x={x}
                          y={y}
                          width={barW}
                          height={barH}
                          rx={3}
                          fill={fill}
                          fillOpacity={0.85}
                        />
                        {over.wickets > 0 && (
                          <circle
                            cx={x + barW / 2}
                            cy={Math.max(8, y - 6)}
                            r={3.5}
                            fill="#FF5A6E"
                          />
                        )}
                        <text
                          x={x + barW / 2}
                          y={150}
                          textAnchor="middle"
                          fill="#94a3b8"
                          fontSize="10"
                        >
                          {over.overNumber}
                        </text>
                      </g>
                    );
                  })}
                </svg>
              </div>
            </div>
          )}

          {view === 'worm' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-300">
                <div className="flex items-center gap-4">
                  {analytics.innings1 && (
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-0.5 w-4 bg-[#28B4FF]" aria-hidden="true" />
                      Inn 1: {analytics.innings1.battingTeam} ({analytics.innings1.totalRuns})
                    </span>
                  )}
                  {analytics.innings2 && (
                    <span className="inline-flex items-center gap-1.5">
                      <span className="h-0.5 w-4 border-t-2 border-dashed border-[#F5B942]" aria-hidden="true" />
                      Inn 2: {analytics.innings2.battingTeam} ({analytics.innings2.totalRuns})
                    </span>
                  )}
                </div>
                {selectedDetail && (
                  <span className="font-score text-slate-200">
                    Inn {selectedDetail.innings} Ov {selectedDetail.overNumber}:{' '}
                    {selectedDetail.cumulativeRuns} runs (RR {selectedDetail.runRate.toFixed(2)})
                  </span>
                )}
              </div>

              <div className="overflow-x-auto rounded-xl border border-slate-800/80 bg-[#0B1428]/70 p-3">
                <svg
                  viewBox="0 0 600 170"
                  className="h-44 w-full min-w-[320px]"
                  role="img"
                  aria-label="Cumulative runs worm chart"
                >
                  <line x1="28" y1="142" x2="580" y2="142" stroke="#1e293b" strokeWidth="1" />
                  <line x1="28" y1="20" x2="28" y2="142" stroke="#1e293b" strokeWidth="1" />
                  {analytics.innings1 && analytics.innings1.overs.length > 0 && (
                    <path
                      d={buildWormPath(
                        analytics.innings1.overs,
                        maxOvers,
                        maxCumulativeRuns,
                        600,
                        170,
                        28,
                        24,
                      )}
                      fill="none"
                      stroke="#28B4FF"
                      strokeWidth="2.5"
                    />
                  )}
                  {analytics.innings2 && analytics.innings2.overs.length > 0 && (
                    <path
                      d={buildWormPath(
                        analytics.innings2.overs,
                        maxOvers,
                        maxCumulativeRuns,
                        600,
                        170,
                        28,
                        24,
                      )}
                      fill="none"
                      stroke="#F5B942"
                      strokeWidth="2.5"
                      strokeDasharray="6 4"
                    />
                  )}
                  {(activeInnings?.overs ?? []).map((o) => {
                    const cx = 28 + (o.overNumber / Math.max(1, maxOvers)) * (600 - 56);
                    const cy =
                      24 +
                      (170 - 48) -
                      (o.cumulativeRuns / Math.max(1, maxCumulativeRuns)) * (170 - 48);
                    return (
                      <g
                        key={`worm-${o.innings}-${o.over}`}
                        tabIndex={0}
                        role="button"
                        aria-label={`Innings ${o.innings} Over ${o.overNumber}: ${o.cumulativeRuns} runs, run rate ${o.runRate.toFixed(2)}`}
                        onFocus={() => setFocusedOver(o)}
                        onMouseEnter={() => setFocusedOver(o)}
                        className="cursor-pointer outline-none"
                      >
                        <title>{`Over ${o.overNumber}: ${o.cumulativeRuns} runs • RR ${o.runRate.toFixed(2)}`}</title>
                        <circle
                          cx={cx}
                          cy={cy}
                          r={o.wickets > 0 ? 4.5 : 3}
                          fill={o.wickets > 0 ? '#FF5A6E' : '#28B4FF'}
                        />
                      </g>
                    );
                  })}
                </svg>
              </div>
            </div>
          )}

          {view === 'wickets' && (
            <div className="space-y-2">
              {allWickets.length === 0 ? (
                <p className="rounded-xl border border-slate-800/80 bg-[#0B1428]/60 px-4 py-4 text-sm text-slate-400">
                  No wickets have fallen in the available history.
                </p>
              ) : (
                <ul className="space-y-2" aria-label="Wicket timeline">
                  {allWickets.map((w) => (
                    <li
                      key={w.seq}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[#FF5A6E]/35 bg-[#FF5A6E]/10 px-3.5 py-2.5 text-xs"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-score rounded bg-[#FF5A6E]/20 px-2 py-0.5 font-bold text-rose-100">
                          Inn {w.innings} • {w.overLabel}
                        </span>
                        {w.playerOut && (
                          <span className="font-semibold text-white">{w.playerOut}</span>
                        )}
                        {w.kind && (
                          <span className="text-rose-200">{w.kind.toLowerCase()}</span>
                        )}
                        {w.bowler && (
                          <span className="text-slate-300">b {w.bowler}</span>
                        )}
                      </div>
                      <span className="font-score font-semibold text-slate-200">
                        Score at fall: {w.runsAtDismissal}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}

          {/* Hidden accessible data table for screen readers */}
          <div className="sr-only">
            <table>
              <caption>Over-by-over innings statistics</caption>
              <thead>
                <tr>
                  <th>Innings</th>
                  <th>Over</th>
                  <th>Runs</th>
                  <th>Wickets</th>
                  <th>Cumulative Runs</th>
                  <th>Run Rate</th>
                </tr>
              </thead>
              <tbody>
                {activeOvers.map((o) => (
                  <tr key={`sr-${o.innings}-${o.over}`}>
                    <td>{o.innings}</td>
                    <td>{o.overNumber}</td>
                    <td>{o.runs}</td>
                    <td>{o.wickets}</td>
                    <td>{o.cumulativeRuns}</td>
                    <td>{o.runRate.toFixed(2)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
