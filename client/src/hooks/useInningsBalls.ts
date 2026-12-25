import { useEffect, useMemo, useRef, useState } from 'react';
import type { StreamConnectionStatus } from './useMatchStream';
import { fetchRecentMatchBalls } from '../services/matchApi';
import type { BallEventData, ScoreboardSummary } from '../types/api';
import {
  computeMatchAnalytics,
  type MatchAnalyticsResult,
} from '../utils/matchAnalytics';

const HISTORY_LIMIT = 400;

export interface UseInningsBallsOptions {
  matchId: string;
  scoreboard: ScoreboardSummary | null;
  liveBalls: BallEventData[];
  connectionStatus: StreamConnectionStatus;
  isOfflineCache: boolean;
}

export interface UseInningsBallsResult {
  analytics: MatchAnalyticsResult;
  isLoadingHistory: boolean;
  historyFailed: boolean;
}

export function useInningsBalls({
  matchId,
  scoreboard,
  liveBalls,
  connectionStatus,
  isOfflineCache,
}: UseInningsBallsOptions): UseInningsBallsResult {
  const [historyBalls, setHistoryBalls] = useState<BallEventData[]>([]);
  const [isLoadingHistory, setIsLoadingHistory] = useState(false);
  const [historyFailed, setHistoryFailed] = useState(false);

  const [lastGoodAnalytics, setLastGoodAnalytics] = useState<MatchAnalyticsResult | null>(null);

  const fetchedSeqRef = useRef<number | null>(null);
  const prevConnRef = useRef<StreamConnectionStatus>(connectionStatus);
  const liveBallsRef = useRef<BallEventData[]>(liveBalls);

  useEffect(() => {
    liveBallsRef.current = liveBalls;
  }, [liveBalls]);

  const targetLastSeq = scoreboard?.lastSeq ?? 0;

  useEffect(() => {
    const prev = prevConnRef.current;
    prevConnRef.current = connectionStatus;

    if (isOfflineCache || !scoreboard) {
      return;
    }

    const isReconnectTransition =
      connectionStatus === 'live' && (prev === 'reconnecting' || prev === 'offline');
    const needsInitialFetch = fetchedSeqRef.current === null && targetLastSeq > 0;

    if (!needsInitialFetch && !isReconnectTransition) {
      return;
    }

    const controller = new AbortController();
    let cancelled = false;

    async function load() {
      setIsLoadingHistory(true);
      setHistoryFailed(false);
      try {
        const balls = await fetchRecentMatchBalls(
          matchId,
          targetLastSeq,
          HISTORY_LIMIT,
          controller.signal,
        );
        if (!cancelled && !controller.signal.aborted) {
          fetchedSeqRef.current = targetLastSeq;
          setHistoryBalls(balls);
          const candidate = computeMatchAnalytics(scoreboard, balls, liveBallsRef.current);
          if (!candidate.isPartial) {
            setLastGoodAnalytics(candidate);
          }
          setIsLoadingHistory(false);
        }
      } catch {
        if (!cancelled && !controller.signal.aborted) {
          setHistoryFailed(true);
          setIsLoadingHistory(false);
        }
      }
    }

    void load();

    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [matchId, scoreboard, targetLastSeq, connectionStatus, isOfflineCache]);

  const computed = useMemo(
    () => computeMatchAnalytics(scoreboard, historyBalls, liveBalls),
    [scoreboard, historyBalls, liveBalls],
  );

  // Keep last known good analytics if live totals temporarily disagree during a
  // mid-delivery/reconcile window, unless no good snapshot exists yet.
  const analytics = useMemo(() => {
    if (!computed.isPartial || !lastGoodAnalytics) {
      return computed;
    }
    if (scoreboard && Math.abs(scoreboard.lastSeq - lastGoodAnalytics.historyLastSeq) <= 2) {
      return {
        ...lastGoodAnalytics,
        isPartial: true,
        cycleBalls: computed.cycleBalls,
      };
    }
    return computed;
  }, [computed, scoreboard, lastGoodAnalytics]);

  return {
    analytics,
    isLoadingHistory,
    historyFailed,
  };
}
