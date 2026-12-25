import type {
  BallEventData,
  InningsScore,
  ScoreboardSummary,
  WicketKind,
} from '../types/api';

export interface WicketTimelineEvent {
  seq: number;
  innings: 1 | 2;
  over: number;
  overNumber: number;
  overLabel: string;
  runsAtDismissal: number;
  kind?: WicketKind;
  playerOut?: string;
  bowler?: string;
}

export interface OverAnalytics {
  innings: 1 | 2;
  over: number;
  overNumber: number;
  runs: number;
  wickets: number;
  legalBalls: number;
  isComplete: boolean;
  deliveries: BallEventData[];
  cumulativeRuns: number;
  cumulativeLegalBalls: number;
  runRate: number;
}

export interface InningsAnalytics {
  inningsNumber: 1 | 2;
  battingTeam: string;
  bowlingTeam: string;
  overs: OverAnalytics[];
  completeOvers: OverAnalytics[];
  wicketTimeline: WicketTimelineEvent[];
  totalRuns: number;
  totalLegalBalls: number;
  totalWickets: number;
  isValidated: boolean;
  isPartial: boolean;
  representedOverRange: { minOver: number; maxOver: number } | null;
  highestScoringOver: OverAnalytics | null;
}

export interface MatchAnalyticsResult {
  innings1: InningsAnalytics | null;
  innings2: InningsAnalytics | null;
  byInnings: Partial<Record<1 | 2, InningsAnalytics>>;
  isPartial: boolean;
  sequenceMatched: boolean;
  historyLastSeq: number;
  cycleBalls: BallEventData[];
}

/**
 * Merges historical and live balls by `seq`, sorts ascending, and trims any
 * earlier demo cycle where `(innings, over)` increases while walking backward
 * from the newest delivery.
 */
export function mergeAndIsolateCycleBalls(
  historyBalls: BallEventData[],
  liveBalls: BallEventData[],
): BallEventData[] {
  const bySeq = new Map<number, BallEventData>();
  for (const ball of historyBalls) {
    bySeq.set(ball.seq, ball);
  }
  for (const ball of liveBalls) {
    bySeq.set(ball.seq, ball);
  }

  const sorted = Array.from(bySeq.values()).sort((a, b) => a.seq - b.seq);
  if (sorted.length <= 1) {
    return sorted;
  }

  let cutIndex = 0;
  for (let i = sorted.length - 1; i > 0; i -= 1) {
    const newer = sorted[i]!;
    const older = sorted[i - 1]!;
    const cycleBoundary =
      older.innings > newer.innings ||
      (older.innings === newer.innings && older.over > newer.over);
    if (cycleBoundary) {
      cutIndex = i;
      break;
    }
  }

  return sorted.slice(cutIndex);
}

function buildInningsAnalytics(
  inningsScore: InningsScore,
  inningsBalls: BallEventData[],
  scoreboard: ScoreboardSummary,
  sequenceMatched: boolean,
): InningsAnalytics {
  const inningsNumber = inningsScore.inningsNumber;
  const overMap = new Map<number, BallEventData[]>();

  for (const ball of inningsBalls) {
    const list = overMap.get(ball.over) ?? [];
    list.push(ball);
    overMap.set(ball.over, list);
  }

  const sortedOverNums = Array.from(overMap.keys()).sort((a, b) => a - b);

  let totalRuns = 0;
  let totalLegalBalls = 0;
  let totalWickets = 0;

  for (const ball of inningsBalls) {
    totalRuns += ball.runs.total;
    if (ball.isLegal) {
      totalLegalBalls += 1;
    }
    if (ball.wicket.isWicket) {
      totalWickets += 1;
    }
  }

  const totalsMatch =
    totalRuns === inningsScore.runs &&
    totalLegalBalls === inningsScore.legalBalls &&
    totalWickets === inningsScore.wickets;

  const isValidated = sequenceMatched && totalsMatch;
  const isPartial = !isValidated;

  const inningsEnded =
    scoreboard.status === 'COMPLETED' ||
    inningsNumber < scoreboard.currentInnings ||
    inningsScore.wickets >= 10 ||
    (inningsScore.target !== undefined && inningsScore.runs >= inningsScore.target);

  const highestOverInInnings =
    sortedOverNums.length > 0 ? sortedOverNums[sortedOverNums.length - 1]! : -1;

  let cumulativeRuns = 0;
  let cumulativeLegalBalls = 0;
  const overs: OverAnalytics[] = [];
  const wicketTimeline: WicketTimelineEvent[] = [];

  for (const overNum of sortedOverNums) {
    const deliveries = overMap.get(overNum)!;
    let overRuns = 0;
    let overWickets = 0;
    let overLegalBalls = 0;

    for (const ball of deliveries) {
      overRuns += ball.runs.total;
      cumulativeRuns += ball.runs.total;
      if (ball.isLegal) {
        overLegalBalls += 1;
        cumulativeLegalBalls += 1;
      }
      if (ball.wicket.isWicket) {
        overWickets += 1;
        const event: WicketTimelineEvent = {
          seq: ball.seq,
          innings: inningsNumber,
          over: overNum,
          overNumber: overNum + 1,
          overLabel: ball.overLabel,
          runsAtDismissal: cumulativeRuns,
        };
        if (ball.wicket.kind) {
          event.kind = ball.wicket.kind;
        }
        if (ball.wicket.playerOut) {
          event.playerOut = ball.wicket.playerOut;
        }
        if (ball.bowler) {
          event.bowler = ball.bowler;
        }
        wicketTimeline.push(event);
      }
    }

    const isFinalEndedOver =
      isValidated && inningsEnded && overNum === highestOverInInnings;
    const isComplete = overLegalBalls >= 6 || isFinalEndedOver;

    overs.push({
      innings: inningsNumber,
      over: overNum,
      overNumber: overNum + 1,
      runs: overRuns,
      wickets: overWickets,
      legalBalls: overLegalBalls,
      isComplete,
      deliveries,
      cumulativeRuns,
      cumulativeLegalBalls,
      runRate:
        cumulativeLegalBalls > 0
          ? Number(((cumulativeRuns / cumulativeLegalBalls) * 6).toFixed(2))
          : 0,
    });
  }

  const completeOvers = overs.filter((o) => o.isComplete);
  const highestScoringOver =
    completeOvers.length > 0
      ? completeOvers.reduce((best, cur) => (cur.runs > best.runs ? cur : best), completeOvers[0]!)
      : overs.length > 0
        ? overs.reduce((best, cur) => (cur.runs > best.runs ? cur : best), overs[0]!)
        : null;

  const representedOverRange =
    overs.length > 0
      ? { minOver: overs[0]!.overNumber, maxOver: overs[overs.length - 1]!.overNumber }
      : null;

  return {
    inningsNumber,
    battingTeam: inningsScore.battingTeam,
    bowlingTeam: inningsScore.bowlingTeam,
    overs,
    completeOvers,
    wicketTimeline,
    totalRuns,
    totalLegalBalls,
    totalWickets,
    isValidated,
    isPartial,
    representedOverRange,
    highestScoringOver,
  };
}

export function computeMatchAnalytics(
  scoreboard: ScoreboardSummary | null,
  historyBalls: BallEventData[],
  liveBalls: BallEventData[],
): MatchAnalyticsResult {
  const cycleBalls = mergeAndIsolateCycleBalls(historyBalls, liveBalls);
  const historyLastSeq = cycleBalls.length > 0 ? cycleBalls[cycleBalls.length - 1]!.seq : 0;

  if (!scoreboard) {
    return {
      innings1: null,
      innings2: null,
      byInnings: {},
      isPartial: true,
      sequenceMatched: false,
      historyLastSeq,
      cycleBalls,
    };
  }

  const sequenceMatched = historyLastSeq === scoreboard.lastSeq;
  const byInnings: Partial<Record<1 | 2, InningsAnalytics>> = {};

  for (const innScore of scoreboard.innings) {
    const innBalls = cycleBalls.filter((b) => b.innings === innScore.inningsNumber);
    byInnings[innScore.inningsNumber] = buildInningsAnalytics(
      innScore,
      innBalls,
      scoreboard,
      sequenceMatched,
    );
  }

  const innings1 = byInnings[1] ?? null;
  const innings2 = byInnings[2] ?? null;
  const isPartial =
    !sequenceMatched ||
    Boolean(innings1?.isPartial) ||
    Boolean(innings2?.isPartial);

  return {
    innings1,
    innings2,
    byInnings,
    isPartial,
    sequenceMatched,
    historyLastSeq,
    cycleBalls,
  };
}
