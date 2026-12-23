import mongoose from 'mongoose';
import request from 'supertest';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { Ball } from '../src/models/Ball.js';
import { Match } from '../src/models/Match.js';
import { User, type UserRole } from '../src/models/User.js';
import { matchSimulator } from '../src/simulator/matchSimulator.js';
import { signAuthToken } from '../src/utils/auth.js';

function createSampleMatches() {
  return [
    {
      _id: new mongoose.Types.ObjectId(),
      __v: 0,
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
      lastSeq: 3,
      maxOvers: 20,
      innings: [
        {
          inningsNumber: 1,
          battingTeam: 'IND',
          bowlingTeam: 'AUS',
          runs: 11,
          wickets: 0,
          legalBalls: 2,
        },
      ],
    },
  ];
}

function createSampleBalls() {
  return [
    {
      _id: new mongoose.Types.ObjectId(),
      __v: 0,
      matchId: 'demo',
      seq: 3,
      innings: 1,
      over: 0,
      ballNumber: 2,
      overLabel: '0.2',
      batter: 'V. Kohli',
      bowler: 'M. Starc',
      runs: { batter: 6, wide: 0, noBall: 0, bye: 0, legBye: 0, total: 6 },
      extraType: 'NONE' as const,
      isLegal: true,
      wicket: { isWicket: false },
      summary: 'SIX over long-on!',
      timestamp: new Date('2026-12-21T14:00:06Z'),
    },
    {
      _id: new mongoose.Types.ObjectId(),
      __v: 0,
      matchId: 'demo',
      seq: 1,
      innings: 1,
      over: 0,
      ballNumber: 1,
      overLabel: '0.1',
      batter: 'R. Sharma',
      bowler: 'M. Starc',
      runs: { batter: 4, wide: 0, noBall: 0, bye: 0, legBye: 0, total: 4 },
      extraType: 'NONE' as const,
      isLegal: true,
      wicket: { isWicket: false },
      summary: 'FOUR through cover!',
      timestamp: new Date('2026-12-21T14:00:00Z'),
    },
    {
      _id: new mongoose.Types.ObjectId(),
      __v: 0,
      matchId: 'demo',
      seq: 2,
      innings: 1,
      over: 0,
      ballNumber: 1,
      overLabel: '0.1',
      batter: 'R. Sharma',
      bowler: 'M. Starc',
      runs: { batter: 0, wide: 1, noBall: 0, bye: 0, legBye: 0, total: 1 },
      extraType: 'WIDE' as const,
      isLegal: false,
      wicket: { isWicket: false },
      summary: 'Wide down leg',
      timestamp: new Date('2026-12-21T14:00:03Z'),
    },
  ];
}

describe('Match REST API', () => {
  const app = createApp();
  let sampleMatches = createSampleMatches();
  let sampleBalls = createSampleBalls();
  let dbUsers: Map<string, { _id: mongoose.Types.ObjectId; role: UserRole; passwordHash: string }>;

  beforeAll(() => {
    env.JWT_SECRET = 'test-only-super-secret-jwt-key-32-chars';
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    sampleMatches = createSampleMatches();
    sampleBalls = createSampleBalls();
    dbUsers = new Map();

    vi.spyOn(Match, 'find').mockImplementation((() => ({
      sort: () => ({
        lean: async () => sampleMatches,
      }),
    })) as never);

    vi.spyOn(Match, 'findOne').mockImplementation(((query: { matchId: string }) => ({
      select: () => ({
        lean: async () => sampleMatches.find((m) => m.matchId === query.matchId) ?? null,
      }),
    })) as never);

    vi.spyOn(Ball, 'find').mockImplementation(((query: {
      matchId: string;
      seq?: { $gt: number };
    }) => {
      const gtSeq = query.seq?.$gt ?? 0;
      const filtered = sampleBalls.filter((b) => b.matchId === query.matchId && b.seq > gtSeq);
      return {
        sort: (sortSpec: { seq: number }) => {
          const sorted = [...filtered].sort((a, b) =>
            sortSpec.seq >= 0 ? a.seq - b.seq : b.seq - a.seq,
          );
          return {
            limit: (n: number) => ({
              lean: async () => sorted.slice(0, n),
            }),
          };
        },
      };
    }) as never);

    vi.spyOn(User, 'findById').mockImplementation(((id: string) => ({
      select: () => ({
        lean: async () => {
          const found = dbUsers.get(id);
          return found ? { _id: found._id, role: found.role } : null;
        },
      }),
    })) as never);
  });

  it('lists available matches with scoreboard and without internal MongoDB fields', async () => {
    const res = await request(app).get('/api/matches');

    expect(res.status).toBe(200);
    expect(res.body.matches).toHaveLength(1);
    const match = res.body.matches[0];
    expect(match).toMatchObject({
      matchId: 'demo',
      title: 'India vs Australia — Demo T20',
      format: 'T20',
      status: 'LIVE',
      currentInnings: 1,
      scoreboard: {
        matchId: 'demo',
        lastSeq: 3,
        innings: [
          {
            inningsNumber: 1,
            runs: 11,
            wickets: 0,
            legalBalls: 2,
            overs: '0.2',
            runRate: 33,
          },
        ],
      },
    });
    expect(match._id).toBeUndefined();
    expect(match.__v).toBeUndefined();
  });

  it('returns 404 for unknown match when fetching balls', async () => {
    const res = await request(app).get('/api/matches/non-existent/balls');

    expect(res.status).toBe(404);
    expect(res.body).toEqual({ error: 'Match not found: non-existent' });
  });

  it('returns balls sorted by ascending seq, defaults since=0, and omits internal fields', async () => {
    const res = await request(app).get('/api/matches/demo/balls');

    expect(res.status).toBe(200);
    expect(res.body.balls.map((b: { seq: number }) => b.seq)).toEqual([1, 2, 3]);
    expect(res.body.balls[0]._id).toBeUndefined();
    expect(res.body.balls[0].__v).toBeUndefined();
  });

  it('filters balls with seq > since and supports limit pagination', async () => {
    const sinceRes = await request(app).get('/api/matches/demo/balls?since=1');
    expect(sinceRes.status).toBe(200);
    expect(sinceRes.body.balls.map((b: { seq: number }) => b.seq)).toEqual([2, 3]);

    const pagedRes = await request(app).get('/api/matches/demo/balls?since=0&limit=2');
    expect(pagedRes.status).toBe(200);
    expect(pagedRes.body.balls.map((b: { seq: number }) => b.seq)).toEqual([1, 2]);
  });

  it('rejects invalid since query parameter with 400', async () => {
    const negRes = await request(app).get('/api/matches/demo/balls?since=-1');
    expect(negRes.status).toBe(400);
    expect(negRes.body.error).toBe('Invalid query parameters');

    const alphaRes = await request(app).get('/api/matches/demo/balls?since=abc');
    expect(alphaRes.status).toBe(400);
    expect(alphaRes.body.error).toBe('Invalid query parameters');
  });

  it('rejects missing or invalid JWT on POST /api/matches/:id/simulate with 401', async () => {
    const noAuth = await request(app).post('/api/matches/demo/simulate');
    expect(noAuth.status).toBe(401);

    const badAuth = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', 'Bearer invalid.token.here');
    expect(badAuth.status).toBe(401);
  });

  it('rejects FAN user on POST /api/matches/:id/simulate with 403', async () => {
    const fanId = new mongoose.Types.ObjectId();
    dbUsers.set(fanId.toString(), {
      _id: fanId,
      role: 'FAN',
      passwordHash: '$2b$12$secret',
    });

    const fanToken = signAuthToken({ sub: fanId.toString(), role: 'FAN' });
    const res = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${fanToken}`);

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Forbidden: insufficient permissions' });
  });

  it('verifies current database role so demoted or deleted ADMIN tokens are rejected', async () => {
    const userId = new mongoose.Types.ObjectId();
    // User has an ADMIN JWT, but was demoted to FAN in MongoDB
    dbUsers.set(userId.toString(), {
      _id: userId,
      role: 'FAN',
      passwordHash: '$2b$12$secret',
    });
    const staleAdminToken = signAuthToken({ sub: userId.toString(), role: 'ADMIN' });

    const demotedRes = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${staleAdminToken}`);
    expect(demotedRes.status).toBe(403);

    // User deleted from MongoDB
    dbUsers.delete(userId.toString());
    const deletedRes = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${staleAdminToken}`);
    expect(deletedRes.status).toBe(401);
  });

  it('allows fresh DB ADMIN to start/stop demo simulator and rejects non-demo, unknown, or invalid actions', async () => {
    const adminId = new mongoose.Types.ObjectId();
    dbUsers.set(adminId.toString(), {
      _id: adminId,
      role: 'ADMIN',
      passwordHash: '$2b$12$secret',
    });
    const adminToken = signAuthToken({ sub: adminId.toString(), role: 'ADMIN' });

    sampleMatches.push({
      ...sampleMatches[0]!,
      _id: new mongoose.Types.ObjectId(),
      matchId: 'official-1',
      isDemo: false,
    });

    // Invalid action -> 400
    const badActionRes = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'pause' });
    expect(badActionRes.status).toBe(400);

    // Unknown match -> 404
    const unknownRes = await request(app)
      .post('/api/matches/unknown-id/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'start' });
    expect(unknownRes.status).toBe(404);

    // Non-demo match -> 403
    const nonDemoRes = await request(app)
      .post('/api/matches/official-1/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'start' });
    expect(nonDemoRes.status).toBe(403);
    expect(nonDemoRes.body.error).toBe('Only demo matches can be simulated');

    // Start demo simulator (empty body defaults to start) -> 200
    const startSpy = vi.spyOn(matchSimulator, 'start').mockResolvedValueOnce('started');
    const isRunningSpy = vi.spyOn(matchSimulator, 'isRunning').mockReturnValueOnce(true);
    const startRes = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`);

    expect(startRes.status).toBe(200);
    expect(startRes.body).toEqual({
      matchId: 'demo',
      status: 'started',
      running: true,
    });
    expect(startSpy).toHaveBeenCalledWith('demo');
    expect(isRunningSpy).toHaveBeenCalledWith('demo');

    // Stop demo simulator -> 200
    const stopSpy = vi.spyOn(matchSimulator, 'stop').mockReturnValueOnce(true);
    vi.spyOn(matchSimulator, 'isRunning').mockReturnValueOnce(false);
    const stopRes = await request(app)
      .post('/api/matches/demo/simulate')
      .set('Authorization', `Bearer ${adminToken}`)
      .send({ action: 'stop' });

    expect(stopRes.status).toBe(200);
    expect(stopRes.body).toEqual({
      matchId: 'demo',
      status: 'stopped',
      running: false,
    });
    expect(stopSpy).toHaveBeenCalledWith('demo');
    expect(JSON.stringify(startRes.body)).not.toContain('passwordHash');
  });
});
