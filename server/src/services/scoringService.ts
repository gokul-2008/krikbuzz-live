import { z } from 'zod';
import { EXTRA_TYPES, WICKET_KINDS, type ExtraType, type WicketKind } from '../models/Ball.js';
import type { MatchStatus } from '../models/Match.js';

export const deliveryInputSchema = z
  .object({
    batter: z.string().trim().min(1, 'Batter is required'),
    bowler: z.string().trim().min(1, 'Bowler is required'),
    extraType: z.enum(EXTRA_TYPES).default('NONE'),
    batterRuns: z.number().int().min(0).max(6).default(0),
    extraRuns: z.number().int().min(0).max(6).default(0),
    byeRuns: z.number().int().min(0).max(6).default(0),
    legByeRuns: z.number().int().min(0).max(6).default(0),
    wicket: z
      .object({
        isWicket: z.boolean().default(false),
        kind: z.enum(WICKET_KINDS).optional(),
        playerOut: z.string().trim().min(1).optional(),
      })
      .default({ isWicket: false }),
    summary: z.string().trim().min(1, 'Summary is required'),
  })
  .superRefine((data, ctx) => {
    if (
      (data.extraType === 'WIDE' || data.extraType === 'BYE' || data.extraType === 'LEG_BYE') &&
      data.batterRuns > 0
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['batterRuns'],
        message: `batterRuns must be 0 for ${data.extraType} deliveries`,
      });
    }
    if ((data.extraType === 'BYE' || data.extraType === 'LEG_BYE') && data.extraRuns < 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['extraRuns'],
        message: `extraRuns must be at least 1 for ${data.extraType} deliveries`,
      });
    }
    if (data.extraType === 'NONE' && data.extraRuns > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['extraRuns'],
        message: 'extraRuns must be 0 for NONE deliveries',
      });
    }
    if (data.extraType === 'NO_BALL') {
      if (data.extraRuns > 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['extraRuns'],
          message: 'Use byeRuns or legByeRuns instead of extraRuns for NO_BALL deliveries',
        });
      }
      if (data.byeRuns > 0 && data.legByeRuns > 0) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['legByeRuns'],
          message: 'NO_BALL cannot have both byeRuns and legByeRuns on the same delivery',
        });
      }
      if (data.batterRuns > 0 && (data.byeRuns > 0 || data.legByeRuns > 0)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['batterRuns'],
          message: 'NO_BALL cannot combine batterRuns with byeRuns or legByeRuns',
        });
      }
    } else if (data.byeRuns > 0 || data.legByeRuns > 0) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [data.byeRuns > 0 ? 'byeRuns' : 'legByeRuns'],
        message: `byeRuns/legByeRuns are only valid on NO_BALL deliveries; use extraType ${data.extraType} with extraRuns`,
      });
    }

    if (data.wicket.isWicket) {
      if (!data.wicket.kind) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['wicket', 'kind'],
          message: 'wicket.kind is required when wicket.isWicket is true',
        });
      } else {
        if (data.extraType === 'NO_BALL' && data.wicket.kind !== 'RUN_OUT') {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['wicket', 'kind'],
            message: `${data.wicket.kind} is not permitted on a NO_BALL delivery; only RUN_OUT is allowed`,
          });
        }
        if (
          data.extraType === 'WIDE' &&
          data.wicket.kind !== 'RUN_OUT' &&
          data.wicket.kind !== 'STUMPED'
        ) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['wicket', 'kind'],
            message: `${data.wicket.kind} is not permitted on a WIDE delivery; only RUN_OUT or STUMPED is allowed`,
          });
        }
        if (
          (data.extraType === 'BYE' || data.extraType === 'LEG_BYE') &&
          data.wicket.kind !== 'RUN_OUT' &&
          data.wicket.kind !== 'STUMPED'
        ) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['wicket', 'kind'],
            message: `${data.wicket.kind} is not permitted on a ${data.extraType} delivery`,
          });
        }
      }
    }
  });

export type DeliveryInput = z.input<typeof deliveryInputSchema>;
export type ValidatedDeliveryInput = z.output<typeof deliveryInputSchema>;

export interface InningsState {
  inningsNumber: 1 | 2;
  battingTeam: string;
  bowlingTeam: string;
  runs: number;
  wickets: number;
  legalBalls: number;
  startedOver?: number;
  target?: number;
}

export interface MatchScoringState {
  matchId: string;
  status: MatchStatus;
  currentInnings: 1 | 2;
  lastSeq: number;
  maxOvers: number;
  teams: {
    teamA: { name: string; shortName: string };
    teamB: { name: string; shortName: string };
  };
  innings: InningsState[];
}

export interface BallRunsBreakdown {
  batter: number;
  wide: number;
  noBall: number;
  bye: number;
  legBye: number;
  total: number;
}

export interface ComputedBallRecord {
  matchId: string;
  seq: number;
  innings: 1 | 2;
  over: number;
  ballNumber: number;
  overLabel: string;
  batter: string;
  bowler: string;
  runs: BallRunsBreakdown;
  extraType: ExtraType;
  isLegal: boolean;
  wicket: {
    isWicket: boolean;
    kind?: WicketKind;
    playerOut?: string;
  };
  summary: string;
}

export interface ScoreboardSummary {
  matchId: string;
  status: MatchStatus;
  currentInnings: 1 | 2;
  lastSeq: number;
  innings: Array<
    InningsState & {
      overs: string;
      runRate: number;
    }
  >;
}

export interface DeliveryTransitionResult {
  nextMatchState: MatchScoringState;
  ballRecord: ComputedBallRecord;
  scoreboard: ScoreboardSummary;
  completedOver?: {
    innings: 1 | 2;
    over: number;
  };
}

export function formatOvers(legalBalls: number): string {
  const completedOvers = Math.floor(legalBalls / 6);
  const remainingBalls = legalBalls % 6;
  return `${completedOvers}.${remainingBalls}`;
}

export function calculateRunRate(runs: number, legalBalls: number): number {
  if (legalBalls <= 0) {
    return 0;
  }
  return Number(((runs * 6) / legalBalls).toFixed(2));
}

function computeRunsBreakdown(delivery: ValidatedDeliveryInput): {
  isLegal: boolean;
  runs: BallRunsBreakdown;
} {
  switch (delivery.extraType) {
    case 'WIDE': {
      const wide = 1 + delivery.extraRuns;
      return {
        isLegal: false,
        runs: { batter: 0, wide, noBall: 0, bye: 0, legBye: 0, total: wide },
      };
    }
    case 'NO_BALL': {
      const noBall = 1;
      const batter = delivery.batterRuns;
      const bye = delivery.byeRuns;
      const legBye = delivery.legByeRuns;
      return {
        isLegal: false,
        runs: {
          batter,
          wide: 0,
          noBall,
          bye,
          legBye,
          total: noBall + batter + bye + legBye,
        },
      };
    }
    case 'BYE': {
      const bye = delivery.extraRuns;
      return {
        isLegal: true,
        runs: { batter: 0, wide: 0, noBall: 0, bye, legBye: 0, total: bye },
      };
    }
    case 'LEG_BYE': {
      const legBye = delivery.extraRuns;
      return {
        isLegal: true,
        runs: { batter: 0, wide: 0, noBall: 0, bye: 0, legBye, total: legBye },
      };
    }
    case 'NONE':
    default: {
      const batter = delivery.batterRuns;
      return {
        isLegal: true,
        runs: { batter, wide: 0, noBall: 0, bye: 0, legBye: 0, total: batter },
      };
    }
  }
}

export function buildScoreboard(state: MatchScoringState): ScoreboardSummary {
  return {
    matchId: state.matchId,
    status: state.status,
    currentInnings: state.currentInnings,
    lastSeq: state.lastSeq,
    innings: state.innings.map((inn) => ({
      ...inn,
      overs: formatOvers(inn.legalBalls),
      runRate: calculateRunRate(inn.runs, inn.legalBalls),
    })),
  };
}

export function applyDelivery(
  matchState: MatchScoringState,
  rawDelivery: DeliveryInput,
): DeliveryTransitionResult {
  if (matchState.status === 'COMPLETED' || matchState.status === 'UPCOMING') {
    throw new Error(`Cannot record delivery when match status is ${matchState.status}`);
  }

  const delivery = deliveryInputSchema.parse(rawDelivery);
  const inningsList: InningsState[] = matchState.innings.map((inn) => ({ ...inn }));
  const currentIdx = inningsList.findIndex(
    (inn) => inn.inningsNumber === matchState.currentInnings,
  );

  if (currentIdx === -1) {
    throw new Error(`Missing innings ${matchState.currentInnings} state for match ${matchState.matchId}`);
  }

  const currentInn = { ...inningsList[currentIdx] };
  if (currentInn.wickets >= 10) {
    throw new Error('Cannot record delivery: innings already has 10 wickets');
  }

  const maxLegalBalls = matchState.maxOvers * 6;
  if (currentInn.legalBalls >= maxLegalBalls) {
    throw new Error('Cannot record delivery: maximum overs already completed');
  }

  const { isLegal, runs } = computeRunsBreakdown(delivery);
  const over = Math.floor(currentInn.legalBalls / 6);
  const nextLegalBalls = currentInn.legalBalls + (isLegal ? 1 : 0);
  const ballNumber = isLegal ? ((nextLegalBalls - 1) % 6) + 1 : currentInn.legalBalls % 6;
  const overLabel = `${over}.${ballNumber}`;

  const nextRuns = currentInn.runs + runs.total;
  const nextWickets = Math.min(10, currentInn.wickets + (delivery.wicket.isWicket ? 1 : 0));

  currentInn.runs = nextRuns;
  currentInn.wickets = nextWickets;
  currentInn.legalBalls = nextLegalBalls;
  currentInn.startedOver = Math.max(currentInn.startedOver ?? -1, over);
  inningsList[currentIdx] = currentInn;

  const nextSeq = matchState.lastSeq + 1;
  let nextStatus: MatchStatus = 'LIVE';
  let nextCurrentInnings: 1 | 2 = matchState.currentInnings;

  const allOut = nextWickets >= 10;
  const oversCompleted = nextLegalBalls >= maxLegalBalls;
  let inningsEnded = false;

  if (matchState.currentInnings === 1 && (allOut || oversCompleted)) {
    inningsEnded = true;
    const target = nextRuns + 1;
    nextCurrentInnings = 2;

    const existingInn2Idx = inningsList.findIndex((inn) => inn.inningsNumber === 2);
    const inn2State: InningsState = {
      inningsNumber: 2,
      battingTeam: currentInn.bowlingTeam,
      bowlingTeam: currentInn.battingTeam,
      runs: 0,
      wickets: 0,
      legalBalls: 0,
      startedOver: -1,
      target,
    };

    if (existingInn2Idx === -1) {
      inningsList.push(inn2State);
    } else {
      inningsList[existingInn2Idx] = inn2State;
    }
  } else if (matchState.currentInnings === 2) {
    const targetReached = currentInn.target !== undefined && nextRuns >= currentInn.target;
    if (targetReached || allOut || oversCompleted) {
      inningsEnded = true;
      nextStatus = 'COMPLETED';
    }
  }

  const overCompleted = (isLegal && nextLegalBalls % 6 === 0) || inningsEnded;

  const nextMatchState: MatchScoringState = {
    ...matchState,
    status: nextStatus,
    currentInnings: nextCurrentInnings,
    lastSeq: nextSeq,
    innings: inningsList,
  };

  const ballRecord: ComputedBallRecord = {
    matchId: matchState.matchId,
    seq: nextSeq,
    innings: matchState.currentInnings,
    over,
    ballNumber,
    overLabel,
    batter: delivery.batter,
    bowler: delivery.bowler,
    runs,
    extraType: delivery.extraType,
    isLegal,
    wicket: {
      isWicket: delivery.wicket.isWicket,
      ...(delivery.wicket.kind ? { kind: delivery.wicket.kind } : {}),
      ...(delivery.wicket.playerOut ? { playerOut: delivery.wicket.playerOut } : {}),
    },
    summary: delivery.summary,
  };

  return {
    nextMatchState,
    ballRecord,
    scoreboard: buildScoreboard(nextMatchState),
    ...(overCompleted
      ? {
          completedOver: {
            innings: matchState.currentInnings,
            over,
          },
        }
      : {}),
  };
}
