import mongoose from 'mongoose';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Ball } from '../src/models/Ball.js';
import { Match } from '../src/models/Match.js';
import { Prediction, type PredictionBucket } from '../src/models/Prediction.js';
import { User } from '../src/models/User.js';
import { ConcurrencyConflictError, recordBall } from '../src/services/matchService.js';
import {
  calculatePredictionPoints,
  DuplicatePredictionError,
  getMatchLeaderboard,
  getNextPredictableOver,
  mapRunsToBucket,
  PredictionLockedError,
  reconcilePendingPredictions,
  scorePredictionsForOver,
  submitPrediction,
} from '../src/services/predictionService.js';

describe('predictionService', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('maps runs to buckets and calculates 10 / 3 / 0 points', () => {
    expect(mapRunsToBucket(0)).toBe('0-5');
    expect(mapRunsToBucket(5)).toBe('0-5');
    expect(mapRunsToBucket(6)).toBe('6-10');
    expect(mapRunsToBucket(10)).toBe('6-10');
    expect(mapRunsToBucket(11)).toBe('11+');

    expect(calculatePredictionPoints('6-10', '6-10')).toBe(10);
    expect(calculatePredictionPoints('0-5', '6-10')).toBe(3);
    expect(calculatePredictionPoints('11+', '6-10')).toBe(3);
    expect(calculatePredictionPoints('0-5', '11+')).toBe(0);
    expect(calculatePredictionPoints('11+', '0-5')).toBe(0);
  });

  it('calculates exact nextPredictableOver across all match/innings states', () => {
    // 1. Innings beginning with no deliveries
    expect(
      getNextPredictableOver({
        status: 'LIVE',
        currentInnings: 1,
        maxOvers: 20,
        innings: [{ inningsNumber: 1, legalBalls: 0, startedOver: -1 }],
      }),
    ).toEqual({ innings: 1, over: 0 });

    // 2. Over beginning with a wide or no-ball (legalBalls still 0, startedOver = 0)
    expect(
      getNextPredictableOver({
        status: 'LIVE',
        currentInnings: 1,
        maxOvers: 20,
        innings: [{ inningsNumber: 1, legalBalls: 0, startedOver: 0 }],
      }),
    ).toEqual({ innings: 1, over: 1 });

    // 3. Over in progress (0.3)
    expect(
      getNextPredictableOver({
        status: 'LIVE',
        currentInnings: 1,
        maxOvers: 20,
        innings: [{ inningsNumber: 1, legalBalls: 3, startedOver: 0 }],
      }),
    ).toEqual({ innings: 1, over: 1 });

    // 4. Exactly 6 legal balls completed (1.0, over 1 not started yet)
    expect(
      getNextPredictableOver({
        status: 'LIVE',
        currentInnings: 1,
        maxOvers: 20,
        innings: [{ inningsNumber: 1, legalBalls: 6, startedOver: 0 }],
      }),
    ).toEqual({ innings: 1, over: 1 });

    // 5. Transition to second innings (no deliveries in innings 2 yet)
    expect(
      getNextPredictableOver({
        status: 'LIVE',
        currentInnings: 2,
        maxOvers: 20,
        innings: [
          { inningsNumber: 1, legalBalls: 120, startedOver: 19 },
          { inningsNumber: 2, legalBalls: 0, startedOver: -1 },
        ],
      }),
    ).toEqual({ innings: 2, over: 0 });

    // 6. Completed match -> null
    expect(
      getNextPredictableOver({
        status: 'COMPLETED',
        currentInnings: 2,
        maxOvers: 20,
        innings: [{ inningsNumber: 2, legalBalls: 12, startedOver: 1 }],
      }),
    ).toBeNull();
  });

  it('rejects concurrent prediction when Match.findOneAndUpdate detects lastSeq conflict', async () => {
    vi.spyOn(mongoose, 'startSession').mockResolvedValue({
      withTransaction: async (fn: () => Promise<void>) => fn(),
      endSession: async () => undefined,
    } as never);

    vi.spyOn(Match, 'findOne').mockReturnValue({
      session: async () => ({
        matchId: 'demo',
        status: 'LIVE',
        currentInnings: 1,
        lastSeq: 0,
        maxOvers: 20,
        innings: [{ inningsNumber: 1, legalBalls: 0, startedOver: -1 }],
      }),
    } as never);

    vi.spyOn(Match, 'findOneAndUpdate').mockResolvedValue(null as never);

    await expect(
      submitPrediction('demo', new mongoose.Types.ObjectId().toString(), {
        innings: 1,
        over: 0,
        bucket: '6-10',
      }),
    ).rejects.toBeInstanceOf(ConcurrencyConflictError);
  });

  it('maps MongoDB duplicate key 11000 to DuplicatePredictionError and rejects locked over', async () => {
    vi.spyOn(mongoose, 'startSession').mockResolvedValue({
      withTransaction: async (fn: () => Promise<void>) => fn(),
      endSession: async () => undefined,
    } as never);

    vi.spyOn(Match, 'findOne').mockReturnValue({
      session: async () => ({
        matchId: 'demo',
        status: 'LIVE',
        currentInnings: 1,
        lastSeq: 1,
        maxOvers: 20,
        innings: [{ inningsNumber: 1, legalBalls: 0, startedOver: 0 }],
      }),
    } as never);

    // Over 0 already started with a wide -> predicting over 0 must fail
    await expect(
      submitPrediction('demo', new mongoose.Types.ObjectId().toString(), {
        innings: 1,
        over: 0,
        bucket: '0-5',
      }),
    ).rejects.toBeInstanceOf(PredictionLockedError);

    vi.spyOn(Match, 'findOneAndUpdate').mockResolvedValue({ matchId: 'demo' } as never);
    vi.spyOn(Prediction, 'create').mockRejectedValue(
      Object.assign(new Error('E11000'), { code: 11000 }),
    );

    await expect(
      submitPrediction('demo', new mongoose.Types.ObjectId().toString(), {
        innings: 1,
        over: 1,
        bucket: '6-10',
      }),
    ).rejects.toBeInstanceOf(DuplicatePredictionError);
  });

  it('scores predictions idempotently including extras and never rolls back committed ball on scoring error', async () => {
    const updateManySpy = vi.spyOn(Prediction, 'updateMany').mockResolvedValue({
      modifiedCount: 1,
    } as never);

    // Over 0 has 1 wide (2) + 1 noBall (5) + 1 legal (1) = 8 runs -> '6-10'
    vi.spyOn(Ball, 'find').mockReturnValue({
      select: () => ({
        lean: async () => [
          { runs: { total: 2 } },
          { runs: { total: 5 } },
          { runs: { total: 1 } },
        ],
      }),
    } as never);

    const scored = await scorePredictionsForOver('demo', 1, 0);
    expect(scored).toBe(3); // 1 modified per bucket call in mock
    expect(updateManySpy).toHaveBeenCalledTimes(3);
    expect(updateManySpy).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'PENDING', bucket: '6-10' }),
      expect.objectContaining({
        $set: expect.objectContaining({ status: 'SCORED', pointsAwarded: 10, actualRuns: 8, actualBucket: '6-10' }),
      }),
    );

    // Now test recordBall() does not roll back if scoring throws
    vi.spyOn(mongoose, 'startSession').mockResolvedValue({
      withTransaction: async (fn: () => Promise<void>) => fn(),
      endSession: async () => undefined,
    } as never);
    vi.spyOn(Match, 'findOne').mockReturnValue({
      session: async () => ({
        matchId: 'demo',
        status: 'LIVE',
        currentInnings: 1,
        lastSeq: 5,
        maxOvers: 20,
        teams: {
          teamA: { name: 'India', shortName: 'IND' },
          teamB: { name: 'Australia', shortName: 'AUS' },
        },
        innings: [
          { inningsNumber: 1, battingTeam: 'IND', bowlingTeam: 'AUS', runs: 10, wickets: 0, legalBalls: 5, startedOver: 0 },
        ],
      }),
    } as never);
    vi.spyOn(Match, 'findOneAndUpdate').mockResolvedValue({ matchId: 'demo', lastSeq: 6 } as never);
    vi.spyOn(Ball, 'create').mockResolvedValue([
      {
        matchId: 'demo',
        seq: 6,
        innings: 1,
        over: 0,
        ballNumber: 6,
        overLabel: '0.6',
        batter: 'V. Kohli',
        bowler: 'M. Starc',
        runs: { batter: 1, wide: 0, noBall: 0, bye: 0, legBye: 0, total: 1 },
        extraType: 'NONE',
        isLegal: true,
        wicket: { isWicket: false },
        summary: 'Single',
        timestamp: new Date(),
      },
    ] as never);
    vi.spyOn(Ball, 'find').mockImplementation(() => {
      throw new Error('Temporary scoring DB error');
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    const ballResult = await recordBall('demo', {
      batter: 'V. Kohli',
      bowler: 'M. Starc',
      extraType: 'NONE',
      batterRuns: 1,
      summary: 'Single',
    });

    expect(ballResult.ball.seq).toBe(6);
    expect(errorSpy).toHaveBeenCalled();
  });

  it('reconcilePendingPredictions scores played/ended overs and NEVER scores unplayed future overs', async () => {
    // Match ended early at innings 1 over 1 (startedOver = 1, legalBalls = 8)
    // Pending predictions exist for:
    // - (innings 1, over 0): 6 legal balls -> MUST score
    // - (innings 1, over 1): 2 legal balls, final over of ended innings -> MUST score
    // - (innings 1, over 2): 0 balls (never started) -> MUST NOT score
    vi.spyOn(Prediction, 'aggregate').mockResolvedValue([
      { _id: { matchId: 'demo', innings: 1, over: 0 } },
      { _id: { matchId: 'demo', innings: 1, over: 1 } },
      { _id: { matchId: 'demo', innings: 1, over: 2 } },
    ] as never);

    vi.spyOn(Match, 'findOne').mockReturnValue({
      select: () => ({
        lean: async () => ({
          status: 'COMPLETED',
          currentInnings: 1,
          innings: [{ inningsNumber: 1, legalBalls: 8, startedOver: 1 }],
        }),
      }),
    } as never);

    vi.spyOn(Ball, 'find').mockImplementation(((query: { over: number }) => ({
      select: () => ({
        lean: async () => {
          if (query.over === 0) {
            return Array.from({ length: 6 }, () => ({ isLegal: true, runs: { total: 1 } }));
          }
          if (query.over === 1) {
            return Array.from({ length: 2 }, () => ({ isLegal: true, runs: { total: 4 } }));
          }
          return []; // over 2 never started!
        },
      }),
    })) as never);

    const updateManySpy = vi.spyOn(Prediction, 'updateMany').mockResolvedValue({
      modifiedCount: 1,
    } as never);

    await reconcilePendingPredictions('demo');

    // Only over 0 (3 bucket updates) and over 1 (3 bucket updates) = 6 calls; over 2 must NEVER be updated
    expect(updateManySpy).toHaveBeenCalledTimes(6);
    const updatedOvers = updateManySpy.mock.calls.map(
      (call) => (call[0] as { over: number; bucket: PredictionBucket }).over,
    );
    expect(updatedOvers).not.toContain(2);
  });

  it('calculates leaderboard with SCORED predictions only, competition ranking, and no sensitive fields', async () => {
    const u1 = new mongoose.Types.ObjectId();
    const u2 = new mongoose.Types.ObjectId();
    const u3 = new mongoose.Types.ObjectId();

    vi.spyOn(Match, 'findOne').mockReturnValue({
      select: () => ({ lean: async () => ({ matchId: 'demo' }) }),
    } as never);

    vi.spyOn(Prediction, 'aggregate').mockResolvedValue([
      { _id: u1, totalPoints: 20, predictionsCount: 2, exactCount: 2, adjacentCount: 0 },
      { _id: u2, totalPoints: 20, predictionsCount: 4, exactCount: 1, adjacentCount: 3 },
      { _id: u3, totalPoints: 10, predictionsCount: 1, exactCount: 1, adjacentCount: 0 },
    ] as never);

    vi.spyOn(User, 'find').mockReturnValue({
      select: () => ({
        lean: async () => [
          { _id: u1, name: 'Alice' },
          { _id: u2, name: 'Bob' },
          { _id: u3, name: 'Charlie' },
        ],
      }),
    } as never);

    const leaderboard = await getMatchLeaderboard('demo');

    expect(leaderboard).toEqual([
      { rank: 1, userId: u1.toString(), name: 'Alice', totalPoints: 20, predictionsCount: 2, exactCount: 2, adjacentCount: 0 },
      { rank: 1, userId: u2.toString(), name: 'Bob', totalPoints: 20, predictionsCount: 4, exactCount: 1, adjacentCount: 3 },
      { rank: 3, userId: u3.toString(), name: 'Charlie', totalPoints: 10, predictionsCount: 1, exactCount: 1, adjacentCount: 0 },
    ]);
    expect(JSON.stringify(leaderboard)).not.toContain('email');
    expect(JSON.stringify(leaderboard)).not.toContain('passwordHash');
  });
});
