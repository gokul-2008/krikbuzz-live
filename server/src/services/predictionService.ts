import mongoose from 'mongoose';
import { z } from 'zod';
import { Ball } from '../models/Ball.js';
import { Match, type MatchStatus } from '../models/Match.js';
import {
  PREDICTION_BUCKETS,
  Prediction,
  type PredictionBucket,
} from '../models/Prediction.js';
import { User } from '../models/User.js';
import { ConcurrencyConflictError, MatchNotFoundError } from './matchService.js';

export const predictionInputSchema = z.object({
  innings: z.union([z.literal(1), z.literal(2)]),
  over: z.number().int().min(0, 'over must be a non-negative integer'),
  bucket: z.enum(PREDICTION_BUCKETS),
});

export type PredictionInput = z.infer<typeof predictionInputSchema>;

export class PredictionLockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PredictionLockedError';
  }
}

export class DuplicatePredictionError extends Error {
  constructor() {
    super('You have already submitted a prediction for this over');
    this.name = 'DuplicatePredictionError';
  }
}

export interface PredictableOver {
  innings: 1 | 2;
  over: number;
}

export interface PublicPrediction {
  matchId: string;
  innings: 1 | 2;
  over: number;
  bucket: PredictionBucket;
  status: 'PENDING' | 'SCORED';
  pointsAwarded: number;
  createdAt?: Date;
}

export interface LeaderboardEntry {
  rank: number;
  userId: string;
  name: string;
  totalPoints: number;
  predictionsCount: number;
  exactCount: number;
  adjacentCount: number;
}

export function mapRunsToBucket(runs: number): PredictionBucket {
  if (runs <= 5) {
    return '0-5';
  }
  if (runs <= 10) {
    return '6-10';
  }
  return '11+';
}

export function calculatePredictionPoints(
  predicted: PredictionBucket,
  actual: PredictionBucket,
): number {
  const predictedIdx = PREDICTION_BUCKETS.indexOf(predicted);
  const actualIdx = PREDICTION_BUCKETS.indexOf(actual);
  const diff = Math.abs(predictedIdx - actualIdx);
  if (diff === 0) {
    return 10;
  }
  if (diff === 1) {
    return 3;
  }
  return 0;
}

export function getNextPredictableOver(match: {
  status: MatchStatus;
  currentInnings: number;
  maxOvers: number;
  innings: Array<{
    inningsNumber: number;
    legalBalls: number;
    startedOver?: number;
  }>;
}): PredictableOver | null {
  if (match.status !== 'LIVE') {
    return null;
  }

  const inningsNum = match.currentInnings as 1 | 2;
  const currentInn = match.innings.find((inn) => inn.inningsNumber === inningsNum);
  if (!currentInn) {
    return null;
  }

  const currentOverIndex = Math.floor(currentInn.legalBalls / 6);
  const startedOver = currentInn.startedOver ?? -1;
  const currentOverStarted = startedOver >= currentOverIndex;
  const nextOver = currentOverStarted ? currentOverIndex + 1 : currentOverIndex;

  if (nextOver >= match.maxOvers) {
    return null;
  }

  return { innings: inningsNum, over: nextOver };
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 11000
  );
}

export async function submitPrediction(
  matchId: string,
  userId: string,
  rawInput: PredictionInput,
): Promise<PublicPrediction> {
  const normalizedMatchId = matchId.trim();
  const input = predictionInputSchema.parse(rawInput);

  if (!mongoose.isValidObjectId(userId)) {
    throw new Error('Invalid user ID');
  }
  const userObjectId = new mongoose.Types.ObjectId(userId);

  const session = await mongoose.startSession();
  let createdPrediction: PublicPrediction | undefined;

  try {
    await session.withTransaction(async () => {
      const matchDoc = await Match.findOne({ matchId: normalizedMatchId }).session(session);
      if (!matchDoc) {
        throw new MatchNotFoundError(normalizedMatchId);
      }

      const nextPredictable = getNextPredictableOver({
        status: matchDoc.status,
        currentInnings: matchDoc.currentInnings,
        maxOvers: matchDoc.maxOvers,
        innings: matchDoc.innings,
      });

      if (!nextPredictable) {
        throw new PredictionLockedError('No predictable overs remaining for this match');
      }

      if (input.innings !== nextPredictable.innings || input.over !== nextPredictable.over) {
        throw new PredictionLockedError(
          `Predictions are currently open only for innings ${nextPredictable.innings}, over ${nextPredictable.over}`,
        );
      }

      // Shared atomic write on the Match document so a concurrent first delivery
      // of this over and this prediction submission cannot both succeed incorrectly.
      const lockedMatch = await Match.findOneAndUpdate(
        {
          matchId: normalizedMatchId,
          lastSeq: matchDoc.lastSeq,
          status: 'LIVE',
          currentInnings: input.innings,
        },
        {
          $set: { updatedAt: new Date() },
        },
        { returnDocument: 'after', session },
      );

      if (!lockedMatch) {
        throw new ConcurrencyConflictError(normalizedMatchId);
      }

      const docs = await Prediction.create(
        [
          {
            matchId: normalizedMatchId,
            userId: userObjectId,
            innings: input.innings,
            over: input.over,
            bucket: input.bucket,
            status: 'PENDING',
            pointsAwarded: 0,
          },
        ],
        { session },
      );

      const doc = docs[0];
      if (!doc) {
        throw new Error('Failed to create prediction');
      }

      createdPrediction = {
        matchId: doc.matchId,
        innings: doc.innings as 1 | 2,
        over: doc.over,
        bucket: doc.bucket,
        status: doc.status,
        pointsAwarded: doc.pointsAwarded,
        createdAt: doc.createdAt,
      };
    });
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw new DuplicatePredictionError();
    }
    throw error;
  } finally {
    await session.endSession();
  }

  if (!createdPrediction) {
    throw new Error('Prediction transaction completed without a created prediction');
  }

  return createdPrediction;
}

export async function scorePredictionsForOver(
  matchId: string,
  innings: 1 | 2,
  over: number,
): Promise<number> {
  const normalizedMatchId = matchId.trim();
  const overBalls = await Ball.find({
    matchId: normalizedMatchId,
    innings,
    over,
  })
    .select('runs.total')
    .lean();

  if (overBalls.length === 0) {
    return 0;
  }

  const actualRuns = overBalls.reduce((sum, b) => sum + b.runs.total, 0);
  const actualBucket = mapRunsToBucket(actualRuns);
  const scoredAt = new Date();

  let modifiedTotal = 0;
  for (const predictedBucket of PREDICTION_BUCKETS) {
    const pointsAwarded = calculatePredictionPoints(predictedBucket, actualBucket);
    const res = await Prediction.updateMany(
      {
        matchId: normalizedMatchId,
        innings,
        over,
        bucket: predictedBucket,
        status: 'PENDING',
      },
      {
        $set: {
          status: 'SCORED',
          pointsAwarded,
          actualRuns,
          actualBucket,
          scoredAt,
        },
      },
    );
    modifiedTotal += res.modifiedCount ?? 0;
  }

  return modifiedTotal;
}

export async function reconcilePendingPredictions(matchId?: string): Promise<number> {
  const filter: Record<string, unknown> = { status: 'PENDING' };
  if (matchId !== undefined) {
    filter.matchId = matchId.trim();
  }

  const pendingGroups = await Prediction.aggregate<{
    _id: { matchId: string; innings: 1 | 2; over: number };
  }>([
    { $match: filter },
    {
      $group: {
        _id: {
          matchId: '$matchId',
          innings: '$innings',
          over: '$over',
        },
      },
    },
  ]);

  if (pendingGroups.length === 0) {
    return 0;
  }

  let totalScored = 0;
  const matchCache = new Map<
    string,
    {
      status: MatchStatus;
      currentInnings: number;
      innings: Array<{ inningsNumber: number; startedOver?: number; legalBalls: number }>;
    } | null
  >();

  for (const group of pendingGroups) {
    const { matchId: mId, innings, over } = group._id;

    let matchDoc = matchCache.get(mId);
    if (matchDoc === undefined) {
      matchDoc = await Match.findOne({ matchId: mId })
        .select('status currentInnings innings')
        .lean();
      matchCache.set(mId, matchDoc);
    }

    if (!matchDoc) {
      continue;
    }

    // Verify persisted Ball documents exist for this exact (matchId, innings, over).
    const overBalls = await Ball.find({
      matchId: mId,
      innings,
      over,
    })
      .select('isLegal')
      .lean();

    if (overBalls.length === 0) {
      // Unplayed over: must never be scored even if match/innings ended early.
      continue;
    }

    const legalCount = overBalls.filter((b) => b.isLegal).length;
    const sixLegalCompleted = legalCount >= 6;
    const innState = matchDoc.innings.find((inn) => inn.inningsNumber === innings);
    const inningsEnded = matchDoc.status === 'COMPLETED' || innings < matchDoc.currentInnings;
    const finalOverOfEndedInnings = Boolean(
      inningsEnded && innState && innState.startedOver === over,
    );

    if (sixLegalCompleted || finalOverOfEndedInnings) {
      totalScored += await scorePredictionsForOver(mId, innings, over);
    }
  }

  return totalScored;
}

export async function getMatchLeaderboard(matchId: string): Promise<LeaderboardEntry[]> {
  const normalizedMatchId = matchId.trim();
  const match = await Match.findOne({ matchId: normalizedMatchId }).select('matchId').lean();
  if (!match) {
    throw new MatchNotFoundError(normalizedMatchId);
  }

  const rows = await Prediction.aggregate<{
    _id: mongoose.Types.ObjectId;
    totalPoints: number;
    predictionsCount: number;
    exactCount: number;
    adjacentCount: number;
  }>([
    { $match: { matchId: normalizedMatchId, status: 'SCORED' } },
    {
      $group: {
        _id: '$userId',
        totalPoints: { $sum: '$pointsAwarded' },
        predictionsCount: { $sum: 1 },
        exactCount: { $sum: { $cond: [{ $eq: ['$pointsAwarded', 10] }, 1, 0] } },
        adjacentCount: { $sum: { $cond: [{ $eq: ['$pointsAwarded', 3] }, 1, 0] } },
      },
    },
  ]);

  if (rows.length === 0) {
    return [];
  }

  const userIds = rows.map((r) => r._id);
  const users = await User.find({ _id: { $in: userIds } })
    .select('_id name')
    .lean();
  const nameById = new Map(users.map((u) => [u._id.toString(), u.name]));

  const combined = rows.map((r) => ({
    userId: r._id.toString(),
    name: nameById.get(r._id.toString()) ?? 'Fan',
    totalPoints: r.totalPoints,
    predictionsCount: r.predictionsCount,
    exactCount: r.exactCount,
    adjacentCount: r.adjacentCount,
  }));

  combined.sort((a, b) => {
    if (b.totalPoints !== a.totalPoints) return b.totalPoints - a.totalPoints;
    if (b.exactCount !== a.exactCount) return b.exactCount - a.exactCount;
    if (b.adjacentCount !== a.adjacentCount) return b.adjacentCount - a.adjacentCount;
    if (b.predictionsCount !== a.predictionsCount) return b.predictionsCount - a.predictionsCount;
    const nameCmp = a.name.localeCompare(b.name);
    if (nameCmp !== 0) return nameCmp;
    return a.userId.localeCompare(b.userId);
  });

  // Standard competition ranking (1, 1, 3) based on totalPoints.
  let currentRank = 1;
  return combined.map((entry, idx) => {
    if (idx > 0 && entry.totalPoints < combined[idx - 1]!.totalPoints) {
      currentRank = idx + 1;
    }
    return {
      rank: currentRank,
      ...entry,
    };
  });
}
