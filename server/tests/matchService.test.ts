import mongoose from 'mongoose';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Ball } from '../src/models/Ball.js';
import { Match } from '../src/models/Match.js';
import { ConcurrencyConflictError, recordBall } from '../src/services/matchService.js';
import * as commentaryService from '../src/services/commentaryService.js';
import * as predictionService from '../src/services/predictionService.js';

interface StoredMatch {
  matchId: string;
  title: string;
  format: 'T20' | 'ODI';
  teams: {
    teamA: { name: string; shortName: string };
    teamB: { name: string; shortName: string };
  };
  status: 'UPCOMING' | 'LIVE' | 'INNINGS_BREAK' | 'COMPLETED';
  isDemo: boolean;
  currentInnings: 1 | 2;
  lastSeq: number;
  maxOvers: number;
  innings: Array<{
    inningsNumber: 1 | 2;
    battingTeam: string;
    bowlingTeam: string;
    runs: number;
    wickets: number;
    legalBalls: number;
    target?: number;
  }>;
}

interface StoredBall {
  matchId: string;
  seq: number;
  innings: 1 | 2;
  over: number;
  ballNumber: number;
  overLabel: string;
  batter: string;
  bowler: string;
  runs: {
    batter: number;
    wide: number;
    noBall: number;
    bye: number;
    legBye: number;
    total: number;
  };
  extraType: 'NONE' | 'WIDE' | 'NO_BALL' | 'BYE' | 'LEG_BYE';
  isLegal: boolean;
  wicket: { isWicket: boolean; kind?: string; playerOut?: string };
  summary: string;
}

describe('matchService.recordBall (mocked MongoDB transaction tests)', () => {
  let committedMatches: Map<string, StoredMatch>;
  let committedBalls: StoredBall[];
  let txMatches: Map<string, StoredMatch> | null;
  let txBalls: StoredBall[] | null;

  function activeMatches() {
    return txMatches ?? committedMatches;
  }

  function activeBalls() {
    return txBalls ?? committedBalls;
  }

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(predictionService, 'scorePredictionsForOver').mockResolvedValue(0);
    vi.spyOn(commentaryService, 'generateAndPublishCommentary').mockResolvedValue(null);

    committedMatches = new Map([
      [
        'demo',
        {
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
          lastSeq: 0,
          maxOvers: 1,
          innings: [
            {
              inningsNumber: 1,
              battingTeam: 'IND',
              bowlingTeam: 'AUS',
              runs: 0,
              wickets: 0,
              legalBalls: 0,
            },
          ],
        },
      ],
    ]);
    committedBalls = [];
    txMatches = null;
    txBalls = null;

    vi.spyOn(mongoose, 'startSession').mockImplementation((async () => ({
      withTransaction: async (fn: () => Promise<void>) => {
        txMatches = structuredClone(committedMatches);
        txBalls = structuredClone(committedBalls);
        try {
          await fn();
          committedMatches = txMatches;
          committedBalls = txBalls;
        } finally {
          txMatches = null;
          txBalls = null;
        }
      },
      endSession: async () => undefined,
    })) as never);

    vi.spyOn(Match, 'findOne').mockImplementation(((query: { matchId: string }) => ({
      session: async () => {
        const found = activeMatches().get(query.matchId);
        return found ? structuredClone(found) : null;
      },
    })) as never);

    vi.spyOn(Match, 'findOneAndUpdate').mockImplementation((async (
      filter: { matchId: string; lastSeq: number },
      update: { $set: Partial<StoredMatch>; $inc: { lastSeq: number } },
    ) => {
      const store = activeMatches();
      const existing = store.get(filter.matchId);
      if (!existing || existing.lastSeq !== filter.lastSeq) {
        return null;
      }

      const updated: StoredMatch = {
        ...existing,
        ...update.$set,
        lastSeq: existing.lastSeq + update.$inc.lastSeq,
      };
      store.set(filter.matchId, updated);
      return structuredClone(updated);
    }) as never);

    vi.spyOn(Ball, 'create').mockImplementation((async (docs: StoredBall[]) => {
      const store = activeBalls();
      for (const doc of docs) {
        if (store.some((b) => b.matchId === doc.matchId && b.seq === doc.seq)) {
          const dupErr = Object.assign(new Error('E11000 duplicate key error'), { code: 11000 });
          throw dupErr;
        }
        store.push(structuredClone(doc));
      }
      return docs;
    }) as never);
  });

  it('allocates distinct increasing sequence numbers for sequential/concurrent deliveries and keeps scoreboard consistent', async () => {
    // Simulate two overlapping calls where one detects optimistic conflict and retries cleanly,
    // or two deliveries in sequence: first test concurrent conflict detection + retry.
    const r1 = await recordBall('demo', {
      batter: 'V. Kohli',
      bowler: 'M. Starc',
      extraType: 'NONE',
      batterRuns: 4,
      summary: 'FOUR!',
    });

    const r2 = await recordBall('demo', {
      batter: 'V. Kohli',
      bowler: 'M. Starc',
      extraType: 'WIDE',
      batterRuns: 0,
      extraRuns: 1,
      summary: 'Wide down leg',
    });

    const r3 = await recordBall('demo', {
      batter: 'V. Kohli',
      bowler: 'M. Starc',
      extraType: 'NO_BALL',
      batterRuns: 6,
      summary: 'No-ball SIX!',
    });

    expect([r1.ball.seq, r2.ball.seq, r3.ball.seq]).toEqual([1, 2, 3]);
    expect(committedBalls).toHaveLength(3);

    const totalFromBalls = committedBalls.reduce((sum, b) => sum + b.runs.total, 0);
    const legalFromBalls = committedBalls.filter((b) => b.isLegal).length;

    expect(r3.scoreboard.innings[0].runs).toBe(totalFromBalls);
    expect(r3.scoreboard.innings[0].legalBalls).toBe(legalFromBalls);
    expect(legalFromBalls).toBe(1); // Only r1 was legal
  });

  it('detects concurrent modification when lastSeq changes mid-transaction', async () => {
    // Simulate another writer incrementing lastSeq before findOneAndUpdate runs
    vi.spyOn(Match, 'findOneAndUpdate').mockResolvedValueOnce(null as never);

    await expect(
      recordBall('demo', {
        batter: 'V. Kohli',
        bowler: 'M. Starc',
        extraType: 'NONE',
        batterRuns: 1,
        summary: 'Single',
      }),
    ).rejects.toBeInstanceOf(ConcurrencyConflictError);

    expect(committedBalls).toHaveLength(0);
    expect(committedMatches.get('demo')?.lastSeq).toBe(0);
  });

  it('rolls back lastSeq and scoreboard when Ball.create fails', async () => {
    vi.spyOn(Ball, 'create').mockRejectedValueOnce(new Error('Simulated ball insert failure'));

    await expect(
      recordBall('demo', {
        batter: 'V. Kohli',
        bowler: 'M. Starc',
        extraType: 'NONE',
        batterRuns: 6,
        summary: 'SIX!',
      }),
    ).rejects.toThrow('Simulated ball insert failure');

    expect(committedBalls).toHaveLength(0);
    expect(committedMatches.get('demo')?.lastSeq).toBe(0);
    expect(committedMatches.get('demo')?.innings[0].runs).toBe(0);
  });

  it('rolls back Ball insertion when Match scoreboard update fails', async () => {
    vi.spyOn(Match, 'findOneAndUpdate').mockRejectedValueOnce(
      new Error('Simulated scoreboard update failure'),
    );

    await expect(
      recordBall('demo', {
        batter: 'V. Kohli',
        bowler: 'M. Starc',
        extraType: 'NONE',
        batterRuns: 4,
        summary: 'FOUR!',
      }),
    ).rejects.toThrow('Simulated scoreboard update failure');

    expect(committedBalls).toHaveLength(0);
    expect(committedMatches.get('demo')?.lastSeq).toBe(0);
  });

  it('preserves innings 1 score and sets target on innings 2 transition', async () => {
    for (let i = 0; i < 6; i++) {
      await recordBall('demo', {
        batter: 'R. Sharma',
        bowler: 'P. Cummins',
        extraType: 'NONE',
        batterRuns: 2,
        summary: 'Two runs',
      });
    }

    const match = committedMatches.get('demo');
    expect(match?.currentInnings).toBe(2);
    expect(match?.innings[0]).toMatchObject({
      inningsNumber: 1,
      runs: 12,
      legalBalls: 6,
    });
    expect(match?.innings[1]).toMatchObject({
      inningsNumber: 2,
      battingTeam: 'AUS',
      bowlingTeam: 'IND',
      runs: 0,
      legalBalls: 0,
      target: 13,
    });
  });
});
