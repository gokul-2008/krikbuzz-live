import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import type { InningsAnalytics, OverAnalytics } from '../utils/matchAnalytics';
import type { PredictableOverTarget } from '../utils/predictionUtils';

export interface OverStripProps {
  maxOvers: number;
  inningsNumber: 1 | 2;
  currentLegalBalls: number;
  inningsAnalytics: InningsAnalytics | null;
  nextPredictableOver?: PredictableOverTarget | null;
  onSelectPlayedOver?: (innings: 1 | 2, over: number) => void;
  onSelectPredictOver?: () => void;
}

type SlotKind = 'completed' | 'current' | 'predictable' | 'future' | 'unknown';

interface OverSlot {
  overIndex: number; // 0-based
  overNumber: number; // 1-based
  kind: SlotKind;
  data?: OverAnalytics;
  ariaLabel: string;
}

export function OverStrip({
  maxOvers,
  inningsNumber,
  currentLegalBalls,
  inningsAnalytics,
  nextPredictableOver,
  onSelectPlayedOver,
  onSelectPredictOver,
}: OverStripProps) {
  const safeMaxOvers = Math.max(1, maxOvers);
  const currentOverIndex = Math.floor(Math.max(0, currentLegalBalls) / 6);

  const overMap = useMemo(() => {
    const map = new Map<number, OverAnalytics>();
    if (inningsAnalytics) {
      for (const o of inningsAnalytics.overs) {
        map.set(o.over, o);
      }
    }
    return map;
  }, [inningsAnalytics]);

  const maxRuns = useMemo(() => {
    let peak = 12;
    for (const o of overMap.values()) {
      if (o.runs > peak) peak = o.runs;
    }
    return peak;
  }, [overMap]);

  const minKnownOverIndex = useMemo(() => {
    if (!inningsAnalytics?.representedOverRange) return null;
    return inningsAnalytics.representedOverRange.minOver - 1;
  }, [inningsAnalytics]);

  const slots: OverSlot[] = useMemo(() => {
    const list: OverSlot[] = [];
    for (let i = 0; i < safeMaxOvers; i += 1) {
      const overNumber = i + 1;
      const data = overMap.get(i);
      const isPredictable =
        nextPredictableOver?.innings === inningsNumber && nextPredictableOver.over === i;

      let kind: SlotKind = 'future';
      if (data) {
        kind = data.isComplete ? 'completed' : 'current';
      } else if (isPredictable) {
        kind = 'predictable';
      } else if (
        i < currentOverIndex ||
        (minKnownOverIndex !== null && i < minKnownOverIndex)
      ) {
        kind = 'unknown';
      } else if (i === currentOverIndex && currentLegalBalls > 0) {
        kind = 'current';
      }

      let ariaLabel = `Over ${overNumber}: Upcoming`;
      if (kind === 'completed' && data) {
        const wText = data.wickets === 1 ? '1 wicket' : `${data.wickets} wickets`;
        ariaLabel = `Over ${overNumber}: ${data.runs} runs, ${wText}`;
      } else if (kind === 'current') {
        if (data) {
          const wText = data.wickets === 1 ? '1 wicket' : `${data.wickets} wickets`;
          ariaLabel = `Over ${overNumber} in progress: ${data.runs} runs, ${wText}`;
        } else {
          ariaLabel = `Over ${overNumber} in progress`;
        }
      } else if (kind === 'predictable') {
        ariaLabel = `Over ${overNumber}: Next predictable over`;
      } else if (kind === 'unknown') {
        ariaLabel = `Over ${overNumber}: History unavailable`;
      }

      list.push({ overIndex: i, overNumber, kind, data, ariaLabel });
    }
    return list;
  }, [
    safeMaxOvers,
    overMap,
    nextPredictableOver,
    inningsNumber,
    currentOverIndex,
    currentLegalBalls,
    minKnownOverIndex,
  ]);

  const defaultActive = Math.min(safeMaxOvers - 1, Math.max(0, currentOverIndex));
  const [activeIndex, setActiveIndex] = useState(defaultActive);
  const clampedActiveIndex = Math.min(safeMaxOvers - 1, Math.max(0, activeIndex));
  const slotRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const stripRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const container = stripRef.current;
    const currentBtn = slotRefs.current[Math.min(safeMaxOvers - 1, currentOverIndex)];
    if (!container || !currentBtn) return;
    const targetLeft =
      currentBtn.offsetLeft - container.clientWidth / 2 + currentBtn.clientWidth / 2;
    container.scrollLeft = Math.max(0, targetLeft);
  }, [currentOverIndex, safeMaxOvers]);

  const activateSlot = (slot: OverSlot) => {
    if (slot.kind === 'predictable') {
      onSelectPredictOver?.();
      return;
    }
    if ((slot.kind === 'completed' || slot.kind === 'current') && slot.data) {
      onSelectPlayedOver?.(inningsNumber, slot.overIndex);
    }
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    let next: number | null = null;
    if (event.key === 'ArrowRight') {
      next = Math.min(safeMaxOvers - 1, index + 1);
    } else if (event.key === 'ArrowLeft') {
      next = Math.max(0, index - 1);
    } else if (event.key === 'Home') {
      next = 0;
    } else if (event.key === 'End') {
      next = safeMaxOvers - 1;
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      activateSlot(slots[index]!);
      return;
    }

    if (next !== null) {
      event.preventDefault();
      setActiveIndex(next);
      slotRefs.current[next]?.focus();
    }
  };

  return (
    <div className="min-w-0 max-w-full space-y-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-slate-300">
            Innings {inningsNumber} Over Strip
          </span>
          {inningsAnalytics?.isPartial && (
            <span className="rounded border border-amber-400/35 bg-amber-400/10 px-1.5 py-0.5 text-[11px] font-medium text-amber-200">
              Partial history
            </span>
          )}
        </div>
        <div className="flex items-center gap-3 text-[11px] text-slate-400">
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-xs bg-[#28B4FF]" aria-hidden="true" />
            Played
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-xs border border-dashed border-[#28B4FF]" aria-hidden="true" />
            Predict
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="h-2 w-2 rounded-full bg-[#FF5A6E]" aria-hidden="true" />
            Wicket
          </span>
        </div>
      </div>

      <div
        ref={stripRef}
        role="group"
        aria-label={`Over strip for innings ${inningsNumber}`}
        className="flex w-full max-w-full items-end gap-1.5 overflow-x-auto pb-1 pt-1"
      >
        {slots.map((slot, idx) => {
          const isTabTarget = idx === clampedActiveIndex;
          const heightPct =
            slot.data && slot.kind !== 'future' && slot.kind !== 'unknown'
              ? Math.max(22, Math.min(100, Math.round((slot.data.runs / maxRuns) * 100)))
              : 0;
          const hasBoundary = slot.data?.deliveries.some(
            (b) => b.runs.batter === 4 || b.runs.batter === 6,
          );
          const isClickable =
            slot.kind === 'predictable' ||
            ((slot.kind === 'completed' || slot.kind === 'current') && Boolean(slot.data));

          return (
            <button
              key={slot.overIndex}
              ref={(el) => {
                slotRefs.current[idx] = el;
              }}
              type="button"
              tabIndex={isTabTarget ? 0 : -1}
              aria-label={slot.ariaLabel}
              onClick={() => {
                setActiveIndex(idx);
                activateSlot(slot);
              }}
              onKeyDown={(e) => handleKeyDown(e, idx)}
              className={`group relative flex h-16 min-w-[2.5rem] flex-1 flex-col items-center justify-end rounded-lg border px-1 pb-1 transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#28B4FF] sm:min-w-[2.4rem] ${
                slot.kind === 'predictable'
                  ? 'border-dashed border-[#28B4FF] bg-[#28B4FF]/10 hover:bg-[#28B4FF]/20'
                  : slot.kind === 'current'
                    ? 'border-[#2FD48F]/70 bg-[#0B1428]'
                    : slot.kind === 'completed'
                      ? 'border-slate-700/80 bg-[#0B1428] hover:border-[#28B4FF]/70'
                      : slot.kind === 'unknown'
                        ? 'border-slate-800 bg-[#050B18]'
                        : 'border-slate-800/70 bg-[#050B18]/70'
              } ${isClickable ? 'cursor-pointer' : 'cursor-default'}`}
              style={
                slot.kind === 'unknown'
                  ? {
                      backgroundImage:
                        'repeating-linear-gradient(-45deg, rgba(148,163,184,0.12) 0px, rgba(148,163,184,0.12) 4px, transparent 4px, transparent 8px)',
                    }
                  : undefined
              }
            >
              {/* Wicket dots */}
              {slot.data && slot.data.wickets > 0 && (
                <span
                  className="absolute right-1 top-1 flex gap-0.5"
                  aria-hidden="true"
                >
                  {Array.from({ length: Math.min(3, slot.data.wickets) }).map((_, wIdx) => (
                    <span
                      key={wIdx}
                      className="h-1.5 w-1.5 rounded-full bg-[#FF5A6E]"
                    />
                  ))}
                </span>
              )}

              {/* Bar or current delivery indicators */}
              {slot.kind === 'completed' && slot.data && (
                <div className="flex w-full flex-1 items-end px-0.5 pb-1">
                  <div
                    className={`w-full rounded-xs ${
                      slot.data.wickets > 0
                        ? 'bg-[#FF5A6E]/75'
                        : hasBoundary
                          ? 'bg-[#F5B942]/80'
                          : 'bg-[#28B4FF]/75'
                    }`}
                    style={{ height: `${heightPct}%` }}
                  />
                </div>
              )}

              {slot.kind === 'current' && (
                <div className="flex w-full flex-1 flex-col justify-end gap-1 px-0.5 pb-1">
                  <div className="flex flex-wrap justify-center gap-0.5" aria-hidden="true">
                    {Array.from({ length: 6 }).map((_, dotIdx) => {
                      const legalFilled = dotIdx < (slot.data?.legalBalls ?? 0);
                      return (
                        <span
                          key={dotIdx}
                          className={`h-1 w-1 rounded-full ${
                            legalFilled ? 'bg-[#2FD48F]' : 'bg-slate-700'
                          }`}
                        />
                      );
                    })}
                  </div>
                </div>
              )}

              {slot.kind === 'predictable' && (
                <span className="mb-1 text-[10px] font-semibold text-[#28B4FF]">
                  Pick
                </span>
              )}

              <div className="flex w-full items-baseline justify-between gap-0.5 text-[11px] leading-none">
                <span className="font-score text-slate-400">O{slot.overNumber}</span>
                {slot.data && (slot.kind === 'completed' || slot.kind === 'current') ? (
                  <span className="font-score font-bold text-white">{slot.data.runs}</span>
                ) : slot.kind === 'unknown' ? (
                  <span className="font-score text-slate-500">—</span>
                ) : null}
              </div>
            </button>
          );
        })}
      </div>
    </div>
  );
}
