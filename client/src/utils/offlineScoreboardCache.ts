import type { BallEventData, MatchSummary, ScoreboardSummary } from '../types/api';

const STORAGE_PREFIX = 'krikbuzz_offline_scoreboard:';
const MAX_CACHED_BALLS = 60;

export interface OfflineScoreboardSnapshot {
  match: MatchSummary;
  scoreboard: ScoreboardSummary;
  balls: BallEventData[];
  cachedAt: string;
}

function getStorageKey(matchId: string): string {
  return `${STORAGE_PREFIX}${matchId}`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidScoreboard(value: unknown, expectedMatchId: string): value is ScoreboardSummary {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    value.matchId === expectedMatchId &&
    typeof value.status === 'string' &&
    (value.currentInnings === 1 || value.currentInnings === 2) &&
    typeof value.lastSeq === 'number' &&
    Number.isFinite(value.lastSeq) &&
    Array.isArray(value.innings)
  );
}

function isValidMatchSummary(value: unknown, expectedMatchId: string): value is MatchSummary {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    value.matchId === expectedMatchId &&
    typeof value.title === 'string' &&
    typeof value.format === 'string' &&
    isPlainObject(value.teams) &&
    typeof value.status === 'string' &&
    typeof value.isDemo === 'boolean' &&
    (value.currentInnings === 1 || value.currentInnings === 2) &&
    typeof value.maxOvers === 'number' &&
    isValidScoreboard(value.scoreboard, expectedMatchId)
  );
}

function isValidBall(value: unknown, expectedMatchId: string): value is BallEventData {
  if (!isPlainObject(value)) {
    return false;
  }
  return (
    value.matchId === expectedMatchId &&
    typeof value.seq === 'number' &&
    Number.isInteger(value.seq) &&
    (value.innings === 1 || value.innings === 2) &&
    typeof value.overLabel === 'string' &&
    isPlainObject(value.runs) &&
    typeof value.summary === 'string'
  );
}

export function saveOfflineScoreboardSnapshot(
  matchId: string,
  payload: {
    match: MatchSummary;
    scoreboard: ScoreboardSummary;
    balls: BallEventData[];
  },
): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    const publicScoreboard: ScoreboardSummary = {
      matchId: payload.scoreboard.matchId,
      status: payload.scoreboard.status,
      currentInnings: payload.scoreboard.currentInnings,
      lastSeq: payload.scoreboard.lastSeq,
      innings: payload.scoreboard.innings,
    };
    const publicMatch: MatchSummary = {
      matchId: payload.match.matchId,
      title: payload.match.title,
      format: payload.match.format,
      teams: payload.match.teams,
      status: publicScoreboard.status,
      isDemo: payload.match.isDemo,
      currentInnings: publicScoreboard.currentInnings,
      maxOvers: payload.match.maxOvers,
      scoreboard: publicScoreboard,
    };
    const snapshot: OfflineScoreboardSnapshot = {
      match: publicMatch,
      scoreboard: publicScoreboard,
      balls: payload.balls.slice(-MAX_CACHED_BALLS),
      cachedAt: new Date().toISOString(),
    };
    window.localStorage.setItem(getStorageKey(matchId), JSON.stringify(snapshot));
  } catch {
    // Ignore storage quota or serialization errors
  }
}

export function readOfflineScoreboardSnapshot(
  matchId: string,
): OfflineScoreboardSnapshot | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const key = getStorageKey(matchId);
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as unknown;
    if (!isPlainObject(parsed)) {
      window.localStorage.removeItem(key);
      return null;
    }
    if (
      typeof parsed.cachedAt !== 'string' ||
      Number.isNaN(Date.parse(parsed.cachedAt)) ||
      !isValidMatchSummary(parsed.match, matchId) ||
      !isValidScoreboard(parsed.scoreboard, matchId) ||
      !Array.isArray(parsed.balls) ||
      !parsed.balls.every((b) => isValidBall(b, matchId))
    ) {
      window.localStorage.removeItem(key);
      return null;
    }
    return {
      match: parsed.match,
      scoreboard: parsed.scoreboard,
      balls: parsed.balls,
      cachedAt: parsed.cachedAt,
    };
  } catch {
    try {
      window.localStorage.removeItem(key);
    } catch {
      // Ignore storage removal errors
    }
    return null;
  }
}
