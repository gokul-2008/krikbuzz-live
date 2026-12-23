import { describe, expect, it } from 'vitest';
import { Ball } from '../src/models/Ball.js';
import { Match } from '../src/models/Match.js';

function createValidMatchData() {
  return {
    matchId: 'demo',
    title: 'India vs Australia — Demo T20',
    format: 'T20' as const,
    teams: {
      teamA: { name: 'India', shortName: 'IND' },
      teamB: { name: 'Australia', shortName: 'AUS' },
    },
    status: 'LIVE' as const,
    isDemo: true,
    currentInnings: 1,
    lastSeq: 0,
    maxOvers: 20,
    innings: [
      {
        inningsNumber: 1,
        battingTeam: 'IND',
        bowlingTeam: 'AUS',
        runs: 12,
        wickets: 1,
        legalBalls: 6,
      },
      {
        inningsNumber: 2,
        battingTeam: 'AUS',
        bowlingTeam: 'IND',
        runs: 0,
        wickets: 0,
        legalBalls: 0,
        target: 13,
      },
    ],
  };
}

function createValidBallData() {
  return {
    matchId: 'demo',
    seq: 1,
    innings: 1,
    over: 0,
    ballNumber: 1,
    overLabel: '0.1',
    batter: 'V. Kohli',
    bowler: 'M. Starc',
    runs: {
      batter: 4,
      wide: 0,
      noBall: 0,
      bye: 0,
      legBye: 0,
      total: 4,
    },
    extraType: 'NONE' as const,
    isLegal: true,
    wicket: {
      isWicket: false,
    },
    summary: 'FOUR! Driven cleanly through extra cover.',
  };
}

describe('Match model validation and indexes', () => {
  it('validates a valid Match document', async () => {
    const match = new Match(createValidMatchData());
    await expect(match.validate()).resolves.toBeUndefined();

    expect(match.matchId).toBe('demo');
    expect(match.lastSeq).toBe(0);
  });

  it('rejects invalid match status and innings values', async () => {
    const badStatusMatch = new Match({
      ...createValidMatchData(),
      status: 'PAUSED',
    });
    await expect(badStatusMatch.validate()).rejects.toMatchObject({
      errors: { status: expect.anything() },
    });

    const badInningsMatch = new Match({
      ...createValidMatchData(),
      currentInnings: 3,
    });
    await expect(badInningsMatch.validate()).rejects.toMatchObject({
      errors: { currentInnings: expect.anything() },
    });
  });

  it('rejects negative score, legalBalls, lastSeq, and out-of-range wickets', async () => {
    const data = createValidMatchData();
    data.lastSeq = -1;
    data.innings[0].runs = -5;
    data.innings[0].legalBalls = -2;
    data.innings[0].wickets = 11;

    const match = new Match(data);
    await expect(match.validate()).rejects.toMatchObject({
      errors: {
        lastSeq: expect.anything(),
        'innings.0.runs': expect.anything(),
        'innings.0.legalBalls': expect.anything(),
        'innings.0.wickets': expect.anything(),
      },
    });
  });

  it('defines unique matchId index and { isDemo, status } index', () => {
    const indexes = Match.schema.indexes();

    expect(indexes).toContainEqual([{ matchId: 1 }, expect.objectContaining({ unique: true })]);
    expect(indexes).toContainEqual([{ isDemo: 1, status: 1 }, expect.any(Object)]);
  });
});

describe('Ball model validation and indexes', () => {
  it('validates a valid Ball document including no-ball with batter runs', async () => {
    const legalBall = new Ball(createValidBallData());
    await expect(legalBall.validate()).resolves.toBeUndefined();

    const noBallWithFour = new Ball({
      ...createValidBallData(),
      seq: 2,
      ballNumber: 1,
      overLabel: '0.1',
      runs: {
        batter: 4,
        wide: 0,
        noBall: 1,
        bye: 0,
        legBye: 0,
        total: 5,
      },
      extraType: 'NO_BALL',
      isLegal: false,
      summary: 'No-ball! Swung away for four.',
    });
    await expect(noBallWithFour.validate()).resolves.toBeUndefined();
  });

  it('rejects invalid sequence and innings values', async () => {
    const zeroSeqBall = new Ball({
      ...createValidBallData(),
      seq: 0,
      innings: 3,
    });

    await expect(zeroSeqBall.validate()).rejects.toMatchObject({
      errors: {
        seq: expect.anything(),
        innings: expect.anything(),
      },
    });
  });

  it('rejects negative run values', async () => {
    const negativeRunsBall = new Ball({
      ...createValidBallData(),
      runs: {
        batter: -1,
        wide: -1,
        noBall: 0,
        bye: 0,
        legBye: 0,
        total: -2,
      },
    });

    await expect(negativeRunsBall.validate()).rejects.toMatchObject({
      errors: {
        'runs.batter': expect.anything(),
        'runs.wide': expect.anything(),
        'runs.total': expect.anything(),
      },
    });
  });

  it('defines unique { matchId, seq } index and { matchId, innings, over } index', () => {
    const indexes = Ball.schema.indexes();

    expect(indexes).toContainEqual([
      { matchId: 1, seq: 1 },
      expect.objectContaining({ unique: true }),
    ]);
    expect(indexes).toContainEqual([{ matchId: 1, innings: 1, over: 1 }, expect.any(Object)]);
  });
});
