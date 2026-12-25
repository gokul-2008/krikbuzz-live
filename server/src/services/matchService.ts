import mongoose from 'mongoose';
import { Ball, type BallDocument, type ExtraType, type WicketKind } from '../models/Ball.js';
import { Match, type MatchFormat, type MatchStatus } from '../models/Match.js';
import { liveHub } from '../websocket/liveHub.js';
import { generateAndPublishCommentary } from './commentaryService.js';
import { scorePredictionsForOver } from './predictionService.js';
import { notifyWicketSubscribers } from './pushService.js';
import {
  applyDelivery,
  buildScoreboard,
  deliveryInputSchema,
  type DeliveryInput,
  type MatchScoringState,
  type ScoreboardSummary,
} from './scoringService.js';

export class MatchNotFoundError extends Error {
  constructor(matchId: string) {
    super(`Match not found: ${matchId}`);
    this.name = 'MatchNotFoundError';
  }
}

export class MatchStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MatchStateError';
  }
}

export class ConcurrencyConflictError extends Error {
  constructor(matchId: string) {
    super(`Concurrent modification detected for match: ${matchId}`);
    this.name = 'ConcurrencyConflictError';
  }
}

export interface RecordBallResult {
  ball: BallDocument;
  scoreboard: ScoreboardSummary;
}

/**
 * Records a delivery and updates the match scoreboard inside a single MongoDB
 * transaction. Production MongoDB deployments must run as a replica set or
 * Atlas cluster with multi-document transaction support.
 */
export async function recordBall(
  matchId: string,
  rawDelivery: DeliveryInput,
): Promise<RecordBallResult> {
  const normalizedMatchId = matchId.trim();
  if (!normalizedMatchId) {
    throw new MatchStateError('matchId is required');
  }

  const validatedDelivery = deliveryInputSchema.parse(rawDelivery);

  const session = await mongoose.startSession();
  let result: RecordBallResult | undefined;
  let completedOver: { innings: 1 | 2; over: number } | undefined;
  let matchTitle = normalizedMatchId;

  try {
    await session.withTransaction(async () => {
      const matchDoc = await Match.findOne({ matchId: normalizedMatchId }).session(session);
      if (!matchDoc) {
        throw new MatchNotFoundError(normalizedMatchId);
      }
      matchTitle = matchDoc.title ?? normalizedMatchId;

      const currentState: MatchScoringState = {
        matchId: matchDoc.matchId,
        status: matchDoc.status,
        currentInnings: matchDoc.currentInnings as 1 | 2,
        lastSeq: matchDoc.lastSeq,
        maxOvers: matchDoc.maxOvers,
        teams: {
          teamA: {
            name: matchDoc.teams.teamA.name,
            shortName: matchDoc.teams.teamA.shortName,
          },
          teamB: {
            name: matchDoc.teams.teamB.name,
            shortName: matchDoc.teams.teamB.shortName,
          },
        },
        innings: matchDoc.innings.map((inn) => ({
          inningsNumber: inn.inningsNumber as 1 | 2,
          battingTeam: inn.battingTeam,
          bowlingTeam: inn.bowlingTeam,
          runs: inn.runs,
          wickets: inn.wickets,
          legalBalls: inn.legalBalls,
          startedOver: inn.startedOver ?? -1,
          ...(inn.target != null ? { target: inn.target } : {}),
        })),
      };

      let transition;
      try {
        transition = applyDelivery(currentState, validatedDelivery);
      } catch (error) {
        throw new MatchStateError(
          error instanceof Error ? error.message : 'Invalid match state for delivery',
        );
      }

      const updatedMatch = await Match.findOneAndUpdate(
        {
          matchId: normalizedMatchId,
          lastSeq: matchDoc.lastSeq,
        },
        {
          $set: {
            status: transition.nextMatchState.status,
            currentInnings: transition.nextMatchState.currentInnings,
            innings: transition.nextMatchState.innings,
          },
          $inc: {
            lastSeq: 1,
          },
        },
        {
          returnDocument: 'after',
          session,
        },
      );

      if (!updatedMatch) {
        throw new ConcurrencyConflictError(normalizedMatchId);
      }

      const createdBalls = await Ball.create([transition.ballRecord], { session });
      const createdBall = createdBalls[0];
      if (!createdBall) {
        throw new Error('Failed to persist ball document');
      }

      completedOver = transition.completedOver;
      result = {
        ball: createdBall,
        scoreboard: transition.scoreboard,
      };
    });
  } finally {
    await session.endSession();
  }

  if (!result) {
    throw new Error('Transaction completed without a persisted ball result');
  }

  const publicBall = toPublicBall(result.ball);

  liveHub.broadcastBall(normalizedMatchId, {
    type: 'ball',
    seq: result.ball.seq,
    matchId: normalizedMatchId,
    ball: publicBall,
    scoreboard: result.scoreboard,
  });

  // Trigger AI commentary asynchronously after ball commit & broadcast so
  // Gemini latency or failures never delay or affect the live feed.
  void generateAndPublishCommentary(normalizedMatchId, publicBall, result.scoreboard).catch(
    (error) => {
      console.error(
        `Commentary generation failed for ${normalizedMatchId} seq ${publicBall.seq}:`,
        error instanceof Error ? error.message : 'Unknown error',
      );
    },
  );

  if (publicBall.wicket.isWicket) {
    void notifyWicketSubscribers(
      normalizedMatchId,
      publicBall,
      result.scoreboard,
      matchTitle,
    ).catch((error) => {
      console.error(
        `Wicket push notification failed for ${normalizedMatchId} seq ${publicBall.seq}:`,
        error instanceof Error ? error.message : 'Unknown error',
      );
    });
  }

  if (completedOver) {
    try {
      await scorePredictionsForOver(
        normalizedMatchId,
        completedOver.innings,
        completedOver.over,
      );
    } catch (error) {
      console.error(
        `Prediction scoring failed for ${normalizedMatchId} innings ${completedOver.innings} over ${completedOver.over}:`,
        error instanceof Error ? error.message : 'Unknown error',
      );
    }
  }

  return result;
}

export interface PublicMatchSummary {
  matchId: string;
  title: string;
  format: MatchFormat;
  teams: {
    teamA: { name: string; shortName: string };
    teamB: { name: string; shortName: string };
  };
  status: MatchStatus;
  isDemo: boolean;
  currentInnings: 1 | 2;
  maxOvers: number;
  scoreboard: ScoreboardSummary;
}

export interface PublicBall {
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
  extraType: ExtraType;
  isLegal: boolean;
  wicket: {
    isWicket: boolean;
    kind?: WicketKind;
    playerOut?: string;
  };
  summary: string;
  timestamp: Date;
}

function toScoringState(matchDoc: {
  matchId: string;
  status: MatchStatus;
  currentInnings: number;
  lastSeq: number;
  maxOvers: number;
  teams: {
    teamA: { name: string; shortName: string };
    teamB: { name: string; shortName: string };
  };
  innings: Array<{
    inningsNumber: number;
    battingTeam: string;
    bowlingTeam: string;
    runs: number;
    wickets: number;
    legalBalls: number;
    target?: number | null;
  }>;
}): MatchScoringState {
  return {
    matchId: matchDoc.matchId,
    status: matchDoc.status,
    currentInnings: matchDoc.currentInnings as 1 | 2,
    lastSeq: matchDoc.lastSeq,
    maxOvers: matchDoc.maxOvers,
    teams: {
      teamA: {
        name: matchDoc.teams.teamA.name,
        shortName: matchDoc.teams.teamA.shortName,
      },
      teamB: {
        name: matchDoc.teams.teamB.name,
        shortName: matchDoc.teams.teamB.shortName,
      },
    },
    innings: matchDoc.innings.map((inn) => ({
      inningsNumber: inn.inningsNumber as 1 | 2,
      battingTeam: inn.battingTeam,
      bowlingTeam: inn.bowlingTeam,
      runs: inn.runs,
      wickets: inn.wickets,
      legalBalls: inn.legalBalls,
      ...(inn.target != null ? { target: inn.target } : {}),
    })),
  };
}

export async function listMatches(): Promise<PublicMatchSummary[]> {
  const matches = await Match.find().sort({ isDemo: -1, createdAt: -1 }).lean();

  return matches.map((m) => {
    const scoringState = toScoringState(m);
    return {
      matchId: m.matchId,
      title: m.title,
      format: m.format,
      teams: scoringState.teams,
      status: m.status,
      isDemo: m.isDemo,
      currentInnings: m.currentInnings as 1 | 2,
      maxOvers: m.maxOvers,
      scoreboard: buildScoreboard(scoringState),
    };
  });
}

export async function getMatchBalls(
  matchId: string,
  since = 0,
  limit = 200,
): Promise<PublicBall[]> {
  const normalizedMatchId = matchId.trim();
  const match = await Match.findOne({ matchId: normalizedMatchId }).select('matchId').lean();
  if (!match) {
    throw new MatchNotFoundError(normalizedMatchId);
  }

  const balls = await Ball.find({
    matchId: normalizedMatchId,
    seq: { $gt: since },
  })
    .sort({ seq: 1 })
    .limit(limit)
    .lean();

  return balls.map((b) => toPublicBall(b));
}

export function toPublicBall(b: {
  matchId: string;
  seq: number;
  innings: number;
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
  extraType: ExtraType;
  isLegal: boolean;
  wicket: {
    isWicket: boolean;
    kind?: WicketKind | null;
    playerOut?: string | null;
  };
  summary: string;
  timestamp: Date;
}): PublicBall {
  return {
    matchId: b.matchId,
    seq: b.seq,
    innings: b.innings as 1 | 2,
    over: b.over,
    ballNumber: b.ballNumber,
    overLabel: b.overLabel,
    batter: b.batter,
    bowler: b.bowler,
    runs: {
      batter: b.runs.batter,
      wide: b.runs.wide,
      noBall: b.runs.noBall,
      bye: b.runs.bye,
      legBye: b.runs.legBye,
      total: b.runs.total,
    },
    extraType: b.extraType,
    isLegal: b.isLegal,
    wicket: {
      isWicket: b.wicket.isWicket,
      ...(b.wicket.kind ? { kind: b.wicket.kind } : {}),
      ...(b.wicket.playerOut ? { playerOut: b.wicket.playerOut } : {}),
    },
    summary: b.summary,
    timestamp: b.timestamp,
  };
}

export async function ensureMatchExists(matchId: string): Promise<void> {
  const normalizedMatchId = matchId.trim();
  const match = await Match.findOne({ matchId: normalizedMatchId }).select('matchId').lean();
  if (!match) {
    throw new MatchNotFoundError(normalizedMatchId);
  }
}

export interface SimulationMatchInfo {
  matchId: string;
  isDemo: boolean;
  status: MatchStatus;
  lastSeq: number;
  teams: {
    teamA: { name: string; shortName: string };
    teamB: { name: string; shortName: string };
  };
}

export async function ensureDemoMatch(): Promise<void> {
  await Match.findOneAndUpdate(
    { matchId: 'demo' },
    {
      $setOnInsert: {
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
        cycleStartSeq: 0,
        maxOvers: 20,
        innings: [
          {
            inningsNumber: 1,
            battingTeam: 'IND',
            bowlingTeam: 'AUS',
            runs: 0,
            wickets: 0,
            legalBalls: 0,
            startedOver: -1,
          },
        ],
      },
    },
    { upsert: true, returnDocument: 'after' },
  ).lean();
}

export async function getMatchForSimulation(matchId: string): Promise<SimulationMatchInfo> {
  const normalizedMatchId = matchId.trim();
  const match = await Match.findOne({ matchId: normalizedMatchId })
    .select('matchId isDemo status lastSeq teams')
    .lean();

  if (!match) {
    throw new MatchNotFoundError(normalizedMatchId);
  }

  return {
    matchId: match.matchId,
    isDemo: match.isDemo,
    status: match.status,
    lastSeq: match.lastSeq ?? 0,
    teams: {
      teamA: {
        name: match.teams.teamA.name,
        shortName: match.teams.teamA.shortName,
      },
      teamB: {
        name: match.teams.teamB.name,
        shortName: match.teams.teamB.shortName,
      },
    },
  };
}

export async function resetCompletedDemoMatch(matchId: string): Promise<void> {
  const normalizedMatchId = matchId.trim();
  const match = await getMatchForSimulation(normalizedMatchId);
  if (!match.isDemo) {
    throw new MatchStateError(`Cannot reset non-demo match: ${normalizedMatchId}`);
  }

  // Preserve lastSeq and historical Ball documents; advance cycleStartSeq
  // so Ask-the-Match isolates statistics to the new demo cycle.
  await Match.findOneAndUpdate(
    { matchId: normalizedMatchId, isDemo: true, status: 'COMPLETED' },
    {
      $set: {
        status: 'LIVE',
        currentInnings: 1,
        cycleStartSeq: match.lastSeq,
        innings: [
          {
            inningsNumber: 1,
            battingTeam: match.teams.teamA.shortName,
            bowlingTeam: match.teams.teamB.shortName,
            runs: 0,
            wickets: 0,
            legalBalls: 0,
            startedOver: -1,
          },
        ],
      },
    },
    { returnDocument: 'after' },
  ).lean();
}
