import { describe, expect, it } from 'vitest';
import type { BallEventData, ScoreboardSummary } from '../types/api';
import {
  computeMatchAnalytics,
  mergeAndIsolateCycleBalls,
} from '../src/utils/matchAnalytics';

function makeBall(overrides: Partial<BallEventData> & { seq: number }): BallEventData {
  const { seq, ...rest } = overrides;
  return {
    matchId: 'demo',
    seq,
    innings: 1,
    over: 0,
    ballNumber: 1,
    overLabel: '0.1',
    batter: 'S. Gill',
    bowler: 'M. Starc',
    runs: { batter: 1, wide: 0, noBall: 0, bye: 0, legBye: 0, total: 1 },
    extraType: 'NONE',
    isLegal: true,
    wicket: { isWicket: false },
    summary: 'Single.',
    timestamp: '2026-12-25T10:00:00.000Z',
    ...rest,
  };
}

function makeOverBalls(
  startSeq: number,
  innings: 1 | 2,
  over: number,
  runsPerBall = 1,
): BallEventData[] {
  return Array.from({ length: 6 }, (_, i) =>
    makeBall({
      seq: startSeq + i,
      innings,
      over,
      ballNumber: i + 1,
      overLabel: `${over}.${i + 1}`,
      runs: { batter: runsPerBall, wide: 0, noBall: 0, bye: 0, legBye: 0, total: runsPerBall },
    }),
  );
}

describe('matchAnalytics engine', () => {
  it('handles empty history safely as partial', () => {
    const scoreboard: ScoreboardSummary = {
      matchId: 'demo',
      status: 'LIVE',
      currentInnings: 1,
      lastSeq: 6,
      innings: [
        {
          inningsNumber: 1,
          battingTeam: 'IND',
          bowlingTeam: 'AUS',
          runs: 6,
          wickets: 0,
          legalBalls: 6,
          overs: '1.0',
          runRate: 6,
        },
      ],
    };

    const res = computeMatchAnalytics(scoreboard, [], []);
    expect(res.isPartial).toBe(true);
    expect(res.sequenceMatched).toBe(false);
    expect(res.innings1?.overs).toEqual([]);
  });

  it('isolates latest demo cycle when (innings, over) increases backward', () => {
    const oldCycle = [
      ...makeOverBalls(10, 2, 18, 1),
      ...makeOverBalls(16, 2, 19, 2),
    ];
    const newCycle = [
      ...makeOverBalls(22, 1, 0, 1),
      ...makeOverBalls(28, 1, 1, 2),
    ];

    const isolated = mergeAndIsolateCycleBalls(oldCycle, newCycle);
    expect(isolated.map((b) => b.seq)).toEqual(newCycle.map((b) => b.seq));
  });

  it('does not let wides and no-balls consume legal-ball slots for over completion', () => {
    const balls: BallEventData[] = [
      makeBall({ seq: 1, over: 0, ballNumber: 1, extraType: 'WIDE', isLegal: false, runs: { batter: 0, wide: 1, noBall: 0, bye: 0, legBye: 0, total: 1 } }),
      makeBall({ seq: 2, over: 0, ballNumber: 1, extraType: 'NO_BALL', isLegal: false, runs: { batter: 4, wide: 0, noBall: 1, bye: 0, legBye: 0, total: 5 } }),
      ...makeOverBalls(3, 1, 0, 1), // 6 legal balls
    ];
    const scoreboard: ScoreboardSummary = {
      matchId: 'demo',
      status: 'LIVE',
      currentInnings: 1,
      lastSeq: 8,
      innings: [
        {
          inningsNumber: 1,
          battingTeam: 'IND',
          bowlingTeam: 'AUS',
          runs: 12,
          wickets: 0,
          legalBalls: 6,
          overs: '1.0',
          runRate: 12,
        },
      ],
    };

    const res = computeMatchAnalytics(scoreboard, balls, []);
    expect(res.isPartial).toBe(false);
    expect(res.innings1?.overs[0]?.legalBalls).toBe(6);
    expect(res.innings1?.overs[0]?.runs).toBe(12);
    expect(res.innings1?.overs[0]?.isComplete).toBe(true);
  });

  it('marks partial history when sequence mismatches or scoreboard totals disagree', () => {
    const over1 = makeOverBalls(1, 1, 0, 1);
    const over2Partial = [makeBall({ seq: 7, over: 1, ballNumber: 1, runs: { batter: 4, wide: 0, noBall: 0, bye: 0, legBye: 0, total: 4 } })];

    const seqMismatchScoreboard: ScoreboardSummary = {
      matchId: 'demo',
      status: 'LIVE',
      currentInnings: 1,
      lastSeq: 8, // ahead of history (seq 7)
      innings: [
        { inningsNumber: 1, battingTeam: 'IND', bowlingTeam: 'AUS', runs: 10, wickets: 0, legalBalls: 7, overs: '1.1', runRate: 8.57 },
      ],
    };
    const resSeqMismatch = computeMatchAnalytics(seqMismatchScoreboard, over1, over2Partial);
    expect(resSeqMismatch.sequenceMatched).toBe(false);
    expect(resSeqMismatch.isPartial).toBe(true);
    expect(resSeqMismatch.innings1?.completeOvers).toHaveLength(1);

    const totalsMismatchScoreboard: ScoreboardSummary = {
      matchId: 'demo',
      status: 'LIVE',
      currentInnings: 1,
      lastSeq: 7,
      innings: [
        { inningsNumber: 1, battingTeam: 'IND', bowlingTeam: 'AUS', runs: 99, wickets: 0, legalBalls: 7, overs: '1.1', runRate: 84 },
      ],
    };
    const resTotalsMismatch = computeMatchAnalytics(totalsMismatchScoreboard, over1, over2Partial);
    expect(resTotalsMismatch.sequenceMatched).toBe(true);
    expect(resTotalsMismatch.isPartial).toBe(true);
    expect(resTotalsMismatch.innings1?.isValidated).toBe(false);
  });

  it('marks final incomplete over complete on all-out or target-reached when innings totals match', () => {
    // All-out in over 2 with 2 legal balls
    const allOutBalls = [
      ...makeOverBalls(1, 1, 0, 2),
      makeBall({ seq: 7, over: 1, ballNumber: 1, wicket: { isWicket: true, kind: 'BOWLED', playerOut: 'A' }, runs: { batter: 0, wide: 0, noBall: 0, bye: 0, legBye: 0, total: 0 } }),
      makeBall({ seq: 8, over: 1, ballNumber: 2, wicket: { isWicket: true, kind: 'CAUGHT', playerOut: 'B' }, runs: { batter: 0, wide: 0, noBall: 0, bye: 0, legBye: 0, total: 0 } }),
    ];
    const allOutBoard: ScoreboardSummary = {
      matchId: 'demo',
      status: 'INNINGS_BREAK',
      currentInnings: 2,
      lastSeq: 8,
      innings: [
        { inningsNumber: 1, battingTeam: 'IND', bowlingTeam: 'AUS', runs: 12, wickets: 2, legalBalls: 8, overs: '1.2', runRate: 9 },
        { inningsNumber: 2, battingTeam: 'AUS', bowlingTeam: 'IND', runs: 0, wickets: 0, legalBalls: 0, overs: '0.0', runRate: 0, target: 13 },
      ],
    };

    const resAllOut = computeMatchAnalytics(allOutBoard, allOutBalls, []);
    expect(resAllOut.innings1?.isValidated).toBe(true);
    expect(resAllOut.innings1?.overs[1]?.isComplete).toBe(true);
    expect(resAllOut.innings1?.wicketTimeline).toHaveLength(2);

    // Innings 2 target reached in over 1 with 1 legal ball
    const chaseBalls = [
      ...allOutBalls,
      makeBall({ seq: 9, innings: 2, over: 0, ballNumber: 1, runs: { batter: 6, wide: 0, noBall: 0, bye: 0, legBye: 0, total: 6 } }),
    ];
    const completedBoard: ScoreboardSummary = {
      matchId: 'demo',
      status: 'COMPLETED',
      currentInnings: 2,
      lastSeq: 9,
      innings: [
        { inningsNumber: 1, battingTeam: 'IND', bowlingTeam: 'AUS', runs: 12, wickets: 2, legalBalls: 8, overs: '1.2', runRate: 9 },
        { inningsNumber: 2, battingTeam: 'AUS', bowlingTeam: 'IND', runs: 6, wickets: 0, legalBalls: 1, overs: '0.1', runRate: 36, target: 6 },
      ],
    };

    const resChase = computeMatchAnalytics(completedBoard, chaseBalls, []);
    expect(resChase.isPartial).toBe(false);
    expect(resChase.innings2?.overs[0]?.isComplete).toBe(true);
    expect(resChase.innings2?.overs[0]?.cumulativeRuns).toBe(6);
  });
});
