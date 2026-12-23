import mongoose from 'mongoose';
import { z } from 'zod';
import { askRateLimiter, type SlidingWindowRateLimiter } from '../middleware/rateLimit.js';
import { Ball } from '../models/Ball.js';
import { Match } from '../models/Match.js';
import {
  answerMatchQuestion,
  UNSUPPORTED_QUESTION_REFUSAL,
  type GeminiClient,
} from './geminiService.js';
import { MatchNotFoundError } from './matchService.js';
import { buildScoreboard, type ScoreboardSummary } from './scoringService.js';

export const BALL_HISTORY_LIMIT = 300;

export interface AskMatchResult {
  answer: string;
  matchId: string;
  lastSeq: number;
  currentInnings: 1 | 2;
  scoreboard: ScoreboardSummary;
}

export const askInputSchema = z.object({
  question: z
    .string()
    .trim()
    .min(3, 'Question must be at least 3 characters')
    .max(300, 'Question must be at most 300 characters'),
});

export type AskInput = z.infer<typeof askInputSchema>;

export class AskRateLimitError extends Error {
  readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number) {
    super('Rate limit exceeded for Ask-the-Match; please wait before asking again');
    this.name = 'AskRateLimitError';
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

interface BatterStats {
  name: string;
  runs: number;
  ballsFaced: number;
  fours: number;
  sixes: number;
  out: boolean;
}

interface BowlerStats {
  name: string;
  runsConceded: number;
  legalBalls: number;
  overs: string;
  wickets: number;
}

const UNTRACKED_PLAYER_POSITION_PATTERN =
  /\b(on\s+strike|current\s+striker|non[-\s]?striker|who\s+is\s+(the\s+)?striker|who\s+is\s+batting\s+now|current\s+bowler|who\s+is\s+bowling\s+now)\b/i;

export async function askMatchQuestion(
  matchId: string,
  userId: string,
  rawInput: AskInput,
  options: {
    rateLimiter?: SlidingWindowRateLimiter;
    geminiClient?: GeminiClient;
    now?: number;
  } = {},
): Promise<AskMatchResult> {
  const normalizedMatchId = matchId.trim();
  const parsed = askInputSchema.parse(rawInput);

  if (!mongoose.isValidObjectId(userId)) {
    throw new Error('Invalid user ID');
  }

  const matchDoc = await Match.findOne({ matchId: normalizedMatchId }).lean();
  if (!matchDoc) {
    throw new MatchNotFoundError(normalizedMatchId);
  }

  const limiter = options.rateLimiter ?? askRateLimiter;
  const rateResult = limiter.consume(`${userId}:${normalizedMatchId}`, options.now);
  if (!rateResult.allowed) {
    throw new AskRateLimitError(rateResult.retryAfterSeconds);
  }

  const cycleStartSeq = matchDoc.cycleStartSeq ?? 0;
  const recentBallsDesc = await Ball.find({
    matchId: normalizedMatchId,
    seq: { $gt: cycleStartSeq },
  })
    .sort({ seq: -1 })
    .limit(BALL_HISTORY_LIMIT)
    .lean();

  const balls = [...recentBallsDesc].reverse();

  const scoreboard = buildScoreboard({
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
  });

  if (balls.length === 0) {
    return {
      answer: `${UNSUPPORTED_QUESTION_REFUSAL} No deliveries have been recorded yet in the current cycle for ${matchDoc.title} (status: ${matchDoc.status}).`,
      matchId: scoreboard.matchId,
      lastSeq: scoreboard.lastSeq,
      currentInnings: scoreboard.currentInnings,
      scoreboard,
    };
  }

  if (UNTRACKED_PLAYER_POSITION_PATTERN.test(parsed.question)) {
    return {
      answer: `${UNSUPPORTED_QUESTION_REFUSAL} Current striker, non-striker, and current bowler positions are not tracked in match records.`,
      matchId: scoreboard.matchId,
      lastSeq: scoreboard.lastSeq,
      currentInnings: scoreboard.currentInnings,
      scoreboard,
    };
  }

  const currentInn = scoreboard.innings.find(
    (inn) => inn.inningsNumber === scoreboard.currentInnings,
  );
  const currentOverIndex = currentInn ? Math.floor(currentInn.legalBalls / 6) : 0;

  const currentInningsBalls = balls.filter((b) => b.innings === scoreboard.currentInnings);
  const currentOverBalls = currentInningsBalls.filter((b) => b.over === currentOverIndex);
  const previousOverIndex = currentOverIndex > 0 ? currentOverIndex - 1 : null;
  const previousOverBalls =
    previousOverIndex !== null
      ? currentInningsBalls.filter((b) => b.over === previousOverIndex)
      : [];

  const batterMap = new Map<string, BatterStats>();
  const bowlerMap = new Map<string, { runs: number; legalBalls: number; wickets: number }>();

  for (const ball of currentInningsBalls) {
    const bat = batterMap.get(ball.batter) ?? {
      name: ball.batter,
      runs: 0,
      ballsFaced: 0,
      fours: 0,
      sixes: 0,
      out: false,
    };
    bat.runs += ball.runs.batter;
    if (ball.extraType !== 'WIDE') {
      bat.ballsFaced += 1;
    }
    if (ball.runs.batter === 4) bat.fours += 1;
    if (ball.runs.batter === 6) bat.sixes += 1;
    batterMap.set(ball.batter, bat);

    if (ball.wicket.isWicket) {
      const dismissedName = ball.wicket.playerOut ?? ball.batter;
      const dismissedEntry = batterMap.get(dismissedName) ?? {
        name: dismissedName,
        runs: 0,
        ballsFaced: 0,
        fours: 0,
        sixes: 0,
        out: true,
      };
      dismissedEntry.out = true;
      batterMap.set(dismissedName, dismissedEntry);
    }

    const bowl = bowlerMap.get(ball.bowler) ?? { runs: 0, legalBalls: 0, wickets: 0 };
    bowl.runs += ball.runs.batter + ball.runs.wide + ball.runs.noBall;
    if (ball.isLegal) {
      bowl.legalBalls += 1;
    }
    if (ball.wicket.isWicket && ball.wicket.kind !== 'RUN_OUT') {
      bowl.wickets += 1;
    }
    bowlerMap.set(ball.bowler, bowl);
  }

  const batterStatsFromHistory = Array.from(batterMap.values()).sort((a, b) => b.runs - a.runs);
  const bowlerStatsFromHistory: BowlerStats[] = Array.from(bowlerMap.entries())
    .map(([name, s]) => ({
      name,
      runsConceded: s.runs,
      legalBalls: s.legalBalls,
      overs: `${Math.floor(s.legalBalls / 6)}.${s.legalBalls % 6}`,
      wickets: s.wickets,
    }))
    .sort((a, b) => b.wickets - a.wickets || a.runsConceded - b.runsConceded);

  const latestBall = balls[balls.length - 1];
  const recentDeliveries = balls.slice(-12).map((b) => ({
    seq: b.seq,
    innings: b.innings,
    overLabel: b.overLabel,
    batter: b.batter,
    bowler: b.bowler,
    runsTotal: b.runs.total,
    extraType: b.extraType,
    isWicket: b.wicket.isWicket,
    wicketKind: b.wicket.kind,
    summary: b.summary,
  }));

  const context: Record<string, unknown> = {
    match: {
      matchId: matchDoc.matchId,
      title: matchDoc.title,
      format: matchDoc.format,
      status: matchDoc.status,
      teams: matchDoc.teams,
      currentInnings: scoreboard.currentInnings,
      currentOver: currentOverIndex,
      maxOvers: matchDoc.maxOvers,
    },
    inningsScoreboard: scoreboard.innings.map((inn) => ({
      inningsNumber: inn.inningsNumber,
      battingTeam: inn.battingTeam,
      bowlingTeam: inn.bowlingTeam,
      runs: inn.runs,
      wickets: inn.wickets,
      overs: inn.overs,
      runRate: inn.runRate,
      ...(inn.target !== undefined
        ? {
            target: inn.target,
            runsRequired: Math.max(0, inn.target - inn.runs),
          }
        : {}),
    })),
    playerPositionTracking: {
      strikerTracked: false,
      nonStrikerTracked: false,
      currentBowlerTracked: false,
      note: 'Only the batter and bowler on each recorded delivery are stored; current striker, non-striker, and next bowler are not tracked.',
    },
    lastRecordedDelivery: latestBall
      ? {
          overLabel: latestBall.overLabel,
          batterOnThatBall: latestBall.batter,
          bowlerOnThatBall: latestBall.bowler,
          runsTotal: latestBall.runs.total,
          summary: latestBall.summary,
        }
      : null,
    currentOverSummary: {
      over: currentOverIndex,
      legalBallsInOver: currentOverBalls.filter((b) => b.isLegal).length,
      totalDeliveriesInOver: currentOverBalls.length,
      runs: currentOverBalls.reduce((s, b) => s + b.runs.total, 0),
      balls: currentOverBalls.map((b) => `${b.overLabel}: ${b.runs.total} (${b.summary})`),
    },
    previousOverSummary:
      previousOverIndex !== null && previousOverBalls.length > 0
        ? {
            over: previousOverIndex,
            runs: previousOverBalls.reduce((s, b) => s + b.runs.total, 0),
            wickets: previousOverBalls.filter((b) => b.wicket.isWicket).length,
            balls: previousOverBalls.map((b) => `${b.overLabel}: ${b.runs.total} (${b.summary})`),
          }
        : null,
    ballHistoryScope: {
      cycleStartSeq,
      deliveriesAnalyzed: balls.length,
      isCompleteMatchHistory:
        balls.length < BALL_HISTORY_LIMIT || balls[0]?.seq === cycleStartSeq + 1,
    },
    batterStatsFromHistory,
    bowlerStatsFromHistory,
    recentDeliveries,
  };

  const aiResponse = await answerMatchQuestion(
    { context, question: parsed.question },
    options.geminiClient,
  );

  if (!aiResponse) {
    const scoreLine = currentInn
      ? `${currentInn.battingTeam} ${currentInn.runs}/${currentInn.wickets} (${currentInn.overs} ov)`
      : matchDoc.status;
    return {
      answer: `AI assistant is temporarily unavailable. Verified scoreboard: ${scoreLine}.`,
      matchId: scoreboard.matchId,
      lastSeq: scoreboard.lastSeq,
      currentInnings: scoreboard.currentInnings,
      scoreboard,
    };
  }

  return {
    answer: aiResponse.answer,
    matchId: scoreboard.matchId,
    lastSeq: scoreboard.lastSeq,
    currentInnings: scoreboard.currentInnings,
    scoreboard,
  };
}
