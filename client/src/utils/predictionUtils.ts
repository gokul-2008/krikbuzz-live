import type {
  BallEventData,
  MatchSummary,
  PredictionBucket,
  ScoreboardSummary,
} from '../types/api';

export const PREDICTION_BUCKETS: readonly PredictionBucket[] = ['0-5', '6-10', '11+'] as const;

export interface PredictableOverTarget {
  innings: 1 | 2;
  over: number;
}

export interface SessionPrediction {
  matchId: string;
  innings: 1 | 2;
  over: number;
  bucket: PredictionBucket;
  status: 'PENDING' | 'SCORED';
  pointsAwarded: number;
  actualRuns?: number;
  actualBucket?: PredictionBucket;
}

export function getPredictionKey(innings: 1 | 2, over: number): string {
  return `${innings}:${over}`;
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

/**
 * Mirrors backend getNextPredictableOver() semantics:
 * Only the immediate next unstarted over is open when the match is LIVE.
 * Also checks streamed balls for currentOverIndex so wides/no-balls immediately
 * lock the over in the UI.
 */
export function getNextPredictableOver(
  match: MatchSummary,
  scoreboard: ScoreboardSummary,
  balls: BallEventData[],
): PredictableOverTarget | null {
  if (scoreboard.status !== 'LIVE') {
    return null;
  }

  const inningsNum = scoreboard.currentInnings;
  const currentInn = scoreboard.innings.find((inn) => inn.inningsNumber === inningsNum);
  if (!currentInn) {
    return null;
  }

  const currentOverIndex = Math.floor(currentInn.legalBalls / 6);
  const startedOverFromScoreboard = currentInn.startedOver ?? -1;
  const hasBallInCurrentOver = balls.some(
    (b) => b.innings === inningsNum && b.over === currentOverIndex,
  );
  const currentOverStarted =
    startedOverFromScoreboard >= currentOverIndex || hasBallInCurrentOver;

  const nextOver = currentOverStarted ? currentOverIndex + 1 : currentOverIndex;
  if (nextOver >= match.maxOvers) {
    return null;
  }

  return { innings: inningsNum, over: nextOver };
}

/**
 * Evaluates a submitted prediction once the target over has genuinely completed
 * (either 6 legal balls bowled in that over, or the innings/match ended on that over).
 * Returns null if the over is not yet complete or has no persisted balls.
 */
export function evaluatePredictionOutcome(
  prediction: SessionPrediction,
  scoreboard: ScoreboardSummary,
  balls: BallEventData[],
): SessionPrediction | null {
  if (prediction.status === 'SCORED') {
    return null;
  }

  const seenSeqs = new Set<number>();
  const overBalls: BallEventData[] = [];
  for (const ball of balls) {
    if (seenSeqs.has(ball.seq)) {
      continue;
    }
    seenSeqs.add(ball.seq);
    if (ball.innings === prediction.innings && ball.over === prediction.over) {
      overBalls.push(ball);
    }
  }

  if (overBalls.length === 0) {
    return null;
  }

  const legalCount = overBalls.filter((b) => b.isLegal).length;
  const sixLegalCompleted = legalCount >= 6;

  const innState = scoreboard.innings.find((inn) => inn.inningsNumber === prediction.innings);
  const inningsEnded =
    scoreboard.status === 'COMPLETED' || prediction.innings < scoreboard.currentInnings;
  const finalOverOfEndedInnings = Boolean(
    inningsEnded &&
      innState &&
      (innState.startedOver === prediction.over ||
        Math.floor(Math.max(0, innState.legalBalls - 1) / 6) === prediction.over),
  );

  if (!sixLegalCompleted && !finalOverOfEndedInnings) {
    return null;
  }

  const actualRuns = overBalls.reduce((sum, b) => sum + b.runs.total, 0);
  const actualBucket = mapRunsToBucket(actualRuns);
  const pointsAwarded = calculatePredictionPoints(prediction.bucket, actualBucket);

  return {
    ...prediction,
    status: 'SCORED',
    actualRuns,
    actualBucket,
    pointsAwarded,
  };
}

export function getLatestCompletedOverKey(
  scoreboard: ScoreboardSummary | null,
  balls: BallEventData[],
): string | null {
  if (!scoreboard || balls.length === 0) {
    return null;
  }

  const lastBall = balls[balls.length - 1]!;
  const overBalls = balls.filter(
    (b) => b.innings === lastBall.innings && b.over === lastBall.over,
  );
  const legalCount = overBalls.filter((b) => b.isLegal).length;
  const inningsEnded =
    scoreboard.status === 'COMPLETED' || lastBall.innings < scoreboard.currentInnings;

  if (legalCount >= 6 || inningsEnded) {
    return `${lastBall.innings}:${lastBall.over}`;
  }
  return null;
}
