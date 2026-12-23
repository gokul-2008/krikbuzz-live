import { describe, expect, it } from 'vitest';
import {
  applyBallToStream,
  seedStreamFromRest,
} from '../src/hooks/matchStreamReducer';
import type { BallEventData, MatchSummary, ScoreboardSummary } from '../src/types/api';

function makeScoreboard(lastSeq: number, runs: number, legalBalls: number): ScoreboardSummary {
  return {
    matchId: 'demo',
    status: 'LIVE',
    currentInnings: 1,
    lastSeq,
    innings: [
      {
        inningsNumber: 1,
        battingTeam: 'IND',
        bowlingTeam: 'AUS',
        runs,
        wickets: 0,
        legalBalls,
        overs: `${Math.floor(legalBalls / 6)}.${legalBalls % 6}`,
        runRate: legalBalls > 0 ? Number(((runs * 6) / legalBalls).toFixed(2)) : 0,
      },
    ],
  };
}

function makeMatch(lastSeq = 2, runs = 5, legalBalls = 2): MatchSummary {
  return {
    matchId: 'demo',
    title: 'India vs Australia — Demo T20',
    format: 'T20',
    teams: {
      teamA: { name: 'India', shortName: 'IND' },
      teamB: { name: 'Australia', shortName: 'AUS' },
    },
    status: 'LIVE',
    isDemo: true,
    currentInnings: 1,
    maxOvers: 20,
    scoreboard: makeScoreboard(lastSeq, runs, legalBalls),
  };
}

function makeBall(seq: number, overrides?: Partial<BallEventData>): BallEventData {
  return {
    matchId: 'demo',
    seq,
    innings: 1,
    over: 0,
    ballNumber: seq,
    overLabel: `0.${seq}`,
    batter: 'V. Kohli',
    bowler: 'M. Starc',
    runs: { batter: 1, wide: 0, noBall: 0, bye: 0, legBye: 0, total: 1 },
    extraType: 'NONE',
    isLegal: true,
    wicket: { isWicket: false },
    summary: `Ball ${seq}`,
    timestamp: '2026-12-21T16:00:00Z',
    ...overrides,
  };
}

describe('matchStreamReducer', () => {
  it('deduplicates balls, ignores stale seq, and holds missing sequences without advancing cursor', () => {
    const seeded = seedStreamFromRest(makeMatch(2, 2, 2), [makeBall(1), makeBall(2)]);
    expect(seeded.lastContiguousSeq).toBe(2);

    // Stale duplicate seq=2 -> ignored
    const afterDup = applyBallToStream(seeded, makeBall(2));
    expect(afterDup.balls.map((b) => b.seq)).toEqual([1, 2]);
    expect(afterDup.lastContiguousSeq).toBe(2);

    // Out-of-order seq=4 arrives before seq=3 -> cursor stays at 2
    const after4 = applyBallToStream(afterDup, makeBall(4), makeScoreboard(4, 4, 4));
    expect(after4.lastContiguousSeq).toBe(2);
    expect(after4.balls.map((b) => b.seq)).toEqual([1, 2]);

    // Missing seq=3 arrives -> flushes 3 and 4 in order and advances cursor to 4
    const after3 = applyBallToStream(after4, makeBall(3));
    expect(after3.lastContiguousSeq).toBe(4);
    expect(after3.balls.map((b) => b.seq)).toEqual([1, 2, 3, 4]);
  });

  it('never replaces a valid scoreboard with undefined on historical replay balls', () => {
    const seeded = seedStreamFromRest(makeMatch(2, 10, 2), [makeBall(1), makeBall(2)]);
    const afterReplay3 = applyBallToStream(seeded, makeBall(3), undefined);

    expect(afterReplay3.scoreboard).not.toBeNull();
    expect(afterReplay3.scoreboard?.innings[0]?.runs).toBe(10);

    // Live ball with newer scoreboard updates it
    const afterLive4 = applyBallToStream(afterReplay3, makeBall(4), makeScoreboard(4, 15, 4));
    expect(afterLive4.scoreboard?.innings[0]?.runs).toBe(15);
    expect(afterLive4.scoreboard?.lastSeq).toBe(4);
  });
});
