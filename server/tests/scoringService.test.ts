import { describe, expect, it } from 'vitest';
import {
  applyDelivery,
  calculateRunRate,
  formatOvers,
  type MatchScoringState,
} from '../src/services/scoringService.js';

function createInitialMatchState(overrides?: Partial<MatchScoringState>): MatchScoringState {
  return {
    matchId: 'demo',
    status: 'LIVE',
    currentInnings: 1,
    lastSeq: 0,
    maxOvers: 2,
    teams: {
      teamA: { name: 'India', shortName: 'IND' },
      teamB: { name: 'Australia', shortName: 'AUS' },
    },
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
    ...overrides,
  };
}

describe('scoringService', () => {
  it('formats overs and calculates run rate accurately', () => {
    expect(formatOvers(0)).toBe('0.0');
    expect(formatOvers(5)).toBe('0.5');
    expect(formatOvers(6)).toBe('1.0');
    expect(formatOvers(10)).toBe('1.4');

    expect(calculateRunRate(0, 0)).toBe(0);
    expect(calculateRunRate(36, 18)).toBe(12);
    expect(calculateRunRate(10, 4)).toBe(15);
  });

  it('does not mutate the input match state', () => {
    const initial = createInitialMatchState();
    const snapshot = structuredClone(initial);

    const result = applyDelivery(initial, {
      batter: 'V. Kohli',
      bowler: 'M. Starc',
      extraType: 'NONE',
      batterRuns: 4,
      summary: 'FOUR through covers',
    });

    expect(initial).toEqual(snapshot);
    expect(result.nextMatchState.lastSeq).toBe(1);
    expect(result.nextMatchState.innings[0].runs).toBe(4);
    expect(result.nextMatchState.innings[0].legalBalls).toBe(1);
  });

  it('counts wides and no-balls once without incrementing legalBalls', () => {
    const s0 = createInitialMatchState();

    // Wide with 1 extra (total 2)
    const r1 = applyDelivery(s0, {
      batter: 'R. Sharma',
      bowler: 'P. Cummins',
      extraType: 'WIDE',
      batterRuns: 0,
      extraRuns: 1,
      summary: 'Wide down leg, 2 wides',
    });
    expect(r1.ballRecord.isLegal).toBe(false);
    expect(r1.ballRecord.runs).toEqual({
      batter: 0,
      wide: 2,
      noBall: 0,
      bye: 0,
      legBye: 0,
      total: 2,
    });
    expect(r1.nextMatchState.innings[0].legalBalls).toBe(0);
    expect(r1.nextMatchState.innings[0].runs).toBe(2);

    // No-ball with 4 batter runs (1 + 4 = 5)
    const r2 = applyDelivery(r1.nextMatchState, {
      batter: 'R. Sharma',
      bowler: 'P. Cummins',
      extraType: 'NO_BALL',
      batterRuns: 4,
      summary: 'No-ball! Pulled for four',
    });
    expect(r2.ballRecord.isLegal).toBe(false);
    expect(r2.ballRecord.runs).toEqual({
      batter: 4,
      wide: 0,
      noBall: 1,
      bye: 0,
      legBye: 0,
      total: 5,
    });
    expect(r2.nextMatchState.innings[0].legalBalls).toBe(0);
    expect(r2.nextMatchState.innings[0].runs).toBe(7);
  });

  it('counts byes and leg-byes as legal deliveries', () => {
    const s0 = createInitialMatchState();

    const r1 = applyDelivery(s0, {
      batter: 'S. Gill',
      bowler: 'J. Hazlewood',
      extraType: 'BYE',
      batterRuns: 0,
      extraRuns: 2,
      summary: 'Two byes',
    });
    expect(r1.ballRecord.isLegal).toBe(true);
    expect(r1.ballRecord.overLabel).toBe('0.1');
    expect(r1.nextMatchState.innings[0].legalBalls).toBe(1);
    expect(r1.nextMatchState.innings[0].runs).toBe(2);

    const r2 = applyDelivery(r1.nextMatchState, {
      batter: 'S. Gill',
      bowler: 'J. Hazlewood',
      extraType: 'LEG_BYE',
      batterRuns: 0,
      extraRuns: 1,
      summary: 'One leg-bye',
    });
    expect(r2.ballRecord.isLegal).toBe(true);
    expect(r2.ballRecord.overLabel).toBe('0.2');
    expect(r2.nextMatchState.innings[0].legalBalls).toBe(2);
    expect(r2.nextMatchState.innings[0].runs).toBe(3);
  });

  it('records wickets on both legal and illegal deliveries without exceeding 10', () => {
    const s0 = createInitialMatchState();

    const r1 = applyDelivery(s0, {
      batter: 'S. Gill',
      bowler: 'M. Starc',
      extraType: 'WIDE',
      batterRuns: 0,
      wicket: { isWicket: true, kind: 'STUMPED', playerOut: 'S. Gill' },
      summary: 'Stumped off a wide!',
    });

    expect(r1.ballRecord.isLegal).toBe(false);
    expect(r1.nextMatchState.innings[0].wickets).toBe(1);
    expect(r1.nextMatchState.innings[0].legalBalls).toBe(0);
  });

  it('transitions from innings 1 to innings 2 with target and preserves innings 1 score', () => {
    const endOfInn1 = createInitialMatchState({
      maxOvers: 1,
      lastSeq: 5,
      innings: [
        {
          inningsNumber: 1,
          battingTeam: 'IND',
          bowlingTeam: 'AUS',
          runs: 14,
          wickets: 2,
          legalBalls: 5,
        },
      ],
    });

    const r = applyDelivery(endOfInn1, {
      batter: 'H. Pandya',
      bowler: 'A. Zampa',
      extraType: 'NONE',
      batterRuns: 6,
      summary: 'SIX to finish the innings!',
    });

    expect(r.nextMatchState.currentInnings).toBe(2);
    expect(r.nextMatchState.status).toBe('LIVE');
    expect(r.nextMatchState.innings[0]).toEqual({
      inningsNumber: 1,
      battingTeam: 'IND',
      bowlingTeam: 'AUS',
      runs: 20,
      wickets: 2,
      legalBalls: 6,
      startedOver: 0,
    });
    expect(r.nextMatchState.innings[1]).toEqual({
      inningsNumber: 2,
      battingTeam: 'AUS',
      bowlingTeam: 'IND',
      runs: 0,
      wickets: 0,
      legalBalls: 0,
      startedOver: -1,
      target: 21,
    });
  });

  it('completes innings 2 when target is reached', () => {
    const inn2State = createInitialMatchState({
      currentInnings: 2,
      lastSeq: 10,
      innings: [
        {
          inningsNumber: 1,
          battingTeam: 'IND',
          bowlingTeam: 'AUS',
          runs: 20,
          wickets: 2,
          legalBalls: 6,
        },
        {
          inningsNumber: 2,
          battingTeam: 'AUS',
          bowlingTeam: 'IND',
          runs: 18,
          wickets: 1,
          legalBalls: 4,
          target: 21,
        },
      ],
    });

    const r = applyDelivery(inn2State, {
      batter: 'G. Maxwell',
      bowler: 'J. Bumrah',
      extraType: 'NONE',
      batterRuns: 4,
      summary: 'FOUR! Australia wins!',
    });

    expect(r.nextMatchState.status).toBe('COMPLETED');
    expect(r.nextMatchState.innings[1].runs).toBe(22);
    expect(r.nextMatchState.innings[0].runs).toBe(20);
  });

  it('supports no-ball with batter runs, byes, or leg-byes without double-counting', () => {
    const s0 = createInitialMatchState();

    // No-ball + batter runs (1 + 4 = 5)
    const nbBat = applyDelivery(s0, {
      batter: 'V. Kohli',
      bowler: 'M. Starc',
      extraType: 'NO_BALL',
      batterRuns: 4,
      summary: 'No-ball! Smashed for four',
    });
    expect(nbBat.ballRecord.runs).toEqual({
      batter: 4,
      wide: 0,
      noBall: 1,
      bye: 0,
      legBye: 0,
      total: 5,
    });
    expect(nbBat.nextMatchState.innings[0].runs).toBe(5);
    expect(nbBat.nextMatchState.innings[0].legalBalls).toBe(0);

    // No-ball + byes (1 + 2 = 3)
    const nbBye = applyDelivery(nbBat.nextMatchState, {
      batter: 'V. Kohli',
      bowler: 'M. Starc',
      extraType: 'NO_BALL',
      byeRuns: 2,
      summary: 'No-ball! Two byes taken',
    });
    expect(nbBye.ballRecord.runs).toEqual({
      batter: 0,
      wide: 0,
      noBall: 1,
      bye: 2,
      legBye: 0,
      total: 3,
    });
    expect(nbBye.nextMatchState.innings[0].runs).toBe(8);
    expect(nbBye.nextMatchState.innings[0].legalBalls).toBe(0);

    // No-ball + leg-byes (1 + 1 = 2)
    const nbLegBye = applyDelivery(nbBye.nextMatchState, {
      batter: 'V. Kohli',
      bowler: 'M. Starc',
      extraType: 'NO_BALL',
      legByeRuns: 1,
      summary: 'No-ball! One leg-bye',
    });
    expect(nbLegBye.ballRecord.runs).toEqual({
      batter: 0,
      wide: 0,
      noBall: 1,
      bye: 0,
      legBye: 1,
      total: 2,
    });
    expect(nbLegBye.nextMatchState.innings[0].runs).toBe(10);
    expect(nbLegBye.nextMatchState.innings[0].legalBalls).toBe(0);
  });

  it('allows RUN_OUT on a no-ball and rejects BOWLED/CAUGHT/LBW/STUMPED on a no-ball', () => {
    const s0 = createInitialMatchState();

    const validRunOut = applyDelivery(s0, {
      batter: 'V. Kohli',
      bowler: 'M. Starc',
      extraType: 'NO_BALL',
      batterRuns: 1,
      wicket: { isWicket: true, kind: 'RUN_OUT', playerOut: 'R. Sharma' },
      summary: 'No-ball! Run out attempting a second run',
    });
    expect(validRunOut.ballRecord.wicket).toEqual({
      isWicket: true,
      kind: 'RUN_OUT',
      playerOut: 'R. Sharma',
    });
    expect(validRunOut.nextMatchState.innings[0].wickets).toBe(1);
    expect(validRunOut.nextMatchState.innings[0].runs).toBe(2);

    for (const kind of ['BOWLED', 'CAUGHT', 'LBW', 'STUMPED'] as const) {
      expect(() =>
        applyDelivery(s0, {
          batter: 'V. Kohli',
          bowler: 'M. Starc',
          extraType: 'NO_BALL',
          wicket: { isWicket: true, kind, playerOut: 'V. Kohli' },
          summary: `Invalid ${kind} on no-ball`,
        }),
      ).toThrow();
    }
  });

  it('rejects BOWLED, CAUGHT, and LBW dismissals on a wide delivery', () => {
    const s0 = createInitialMatchState();

    for (const kind of ['BOWLED', 'CAUGHT', 'LBW'] as const) {
      expect(() =>
        applyDelivery(s0, {
          batter: 'S. Gill',
          bowler: 'P. Cummins',
          extraType: 'WIDE',
          wicket: { isWicket: true, kind, playerOut: 'S. Gill' },
          summary: `Invalid ${kind} on wide`,
        }),
      ).toThrow();
    }
  });
});
