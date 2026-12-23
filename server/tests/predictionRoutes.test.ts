import mongoose from 'mongoose';
import request from 'supertest';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { ConcurrencyConflictError, MatchNotFoundError } from '../src/services/matchService.js';
import * as predictionService from '../src/services/predictionService.js';
import { signAuthToken } from '../src/utils/auth.js';

describe('Prediction & Leaderboard REST API', () => {
  const app = createApp();

  beforeAll(() => {
    env.JWT_SECRET = 'test-only-super-secret-jwt-key-32-chars';
  });

  beforeEach(() => {
    vi.restoreAllMocks();
  });

  it('requires authentication for POST /api/matches/:id/predictions', async () => {
    const res = await request(app)
      .post('/api/matches/demo/predictions')
      .send({ innings: 1, over: 0, bucket: '6-10' });

    expect(res.status).toBe(401);
  });

  it('validates prediction body and returns 400 on invalid bucket or over', async () => {
    const token = signAuthToken({ sub: new mongoose.Types.ObjectId().toString(), role: 'FAN' });

    const res = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${token}`)
      .send({ innings: 1, over: -1, bucket: '99+' });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Validation failed');
  });

  it('returns 201 on valid prediction submission and maps locked/duplicate/conflict/not-found errors', async () => {
    const userId = new mongoose.Types.ObjectId().toString();
    const token = signAuthToken({ sub: userId, role: 'FAN' });

    const submitSpy = vi.spyOn(predictionService, 'submitPrediction').mockResolvedValueOnce({
      matchId: 'demo',
      innings: 1,
      over: 1,
      bucket: '6-10',
      status: 'PENDING',
      pointsAwarded: 0,
      createdAt: new Date('2026-12-21T15:00:00Z'),
    });

    const okRes = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${token}`)
      .send({ innings: 1, over: 1, bucket: '6-10' });

    expect(okRes.status).toBe(201);
    expect(okRes.body.prediction).toMatchObject({
      matchId: 'demo',
      innings: 1,
      over: 1,
      bucket: '6-10',
      status: 'PENDING',
      pointsAwarded: 0,
    });
    expect(submitSpy).toHaveBeenCalledWith('demo', userId, {
      innings: 1,
      over: 1,
      bucket: '6-10',
    });

    submitSpy.mockRejectedValueOnce(new predictionService.PredictionLockedError('Over locked'));
    const lockedRes = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${token}`)
      .send({ innings: 1, over: 0, bucket: '0-5' });
    expect(lockedRes.status).toBe(400);

    submitSpy.mockRejectedValueOnce(new predictionService.DuplicatePredictionError());
    const dupRes = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${token}`)
      .send({ innings: 1, over: 1, bucket: '6-10' });
    expect(dupRes.status).toBe(409);

    submitSpy.mockRejectedValueOnce(new ConcurrencyConflictError('demo'));
    const conflictRes = await request(app)
      .post('/api/matches/demo/predictions')
      .set('Authorization', `Bearer ${token}`)
      .send({ innings: 1, over: 1, bucket: '6-10' });
    expect(conflictRes.status).toBe(409);

    submitSpy.mockRejectedValueOnce(new MatchNotFoundError('unknown'));
    const notFoundRes = await request(app)
      .post('/api/matches/unknown/predictions')
      .set('Authorization', `Bearer ${token}`)
      .send({ innings: 1, over: 0, bucket: '6-10' });
    expect(notFoundRes.status).toBe(404);
  });

  it('returns public leaderboard for GET /api/matches/:id/leaderboard and 404 for unknown match', async () => {
    const lbSpy = vi.spyOn(predictionService, 'getMatchLeaderboard').mockResolvedValueOnce([
      {
        rank: 1,
        userId: 'u1',
        name: 'Gokul',
        totalPoints: 23,
        predictionsCount: 3,
        exactCount: 2,
        adjacentCount: 1,
      },
    ]);

    const okRes = await request(app).get('/api/matches/demo/leaderboard');
    expect(okRes.status).toBe(200);
    expect(okRes.body).toEqual({
      matchId: 'demo',
      leaderboard: [
        {
          rank: 1,
          userId: 'u1',
          name: 'Gokul',
          totalPoints: 23,
          predictionsCount: 3,
          exactCount: 2,
          adjacentCount: 1,
        },
      ],
    });

    lbSpy.mockRejectedValueOnce(new MatchNotFoundError('missing'));
    const notFoundRes = await request(app).get('/api/matches/missing/leaderboard');
    expect(notFoundRes.status).toBe(404);
  });
});
