import { apiGet } from './apiClient';
import type { BallEventData, MatchSummary } from '../types/api';

const PAGE_BATCH_SIZE = 200;
export const DEFAULT_RECENT_BALL_LIMIT = 60;

export async function fetchMatches(signal?: AbortSignal): Promise<MatchSummary[]> {
  const data = await apiGet<{ matches: MatchSummary[] }>('/api/matches', { signal });
  return data.matches;
}

export async function fetchDemoMatch(signal?: AbortSignal): Promise<MatchSummary | null> {
  const matches = await fetchMatches(signal);
  return matches.find((m) => m.matchId === 'demo') ?? null;
}

export async function fetchRecentMatchBalls(
  matchId: string,
  lastSeq: number,
  recentLimit = DEFAULT_RECENT_BALL_LIMIT,
  signal?: AbortSignal,
): Promise<BallEventData[]> {
  const collected: BallEventData[] = [];
  let cursor = Math.max(0, lastSeq - recentLimit);

  while (true) {
    const query = new URLSearchParams({
      since: String(cursor),
      limit: String(PAGE_BATCH_SIZE),
    });

    const data = await apiGet<{ balls: BallEventData[] }>(
      `/api/matches/${encodeURIComponent(matchId)}/balls?${query.toString()}`,
      { signal },
    );

    if (data.balls.length === 0) {
      break;
    }

    collected.push(...data.balls);
    const lastFetched = data.balls[data.balls.length - 1]!;
    if (lastFetched.seq <= cursor || data.balls.length < PAGE_BATCH_SIZE) {
      break;
    }
    cursor = lastFetched.seq;
  }

  return collected.slice(-recentLimit);
}
