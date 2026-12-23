import mongoose from 'mongoose';
import request from 'supertest';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { askRateLimiter } from '../src/middleware/rateLimit.js';
import * as askService from '../src/services/askService.js';
import { MatchNotFoundError } from '../src/services/matchService.js';
import { signAuthToken } from '../src/utils/auth.js';

describe('Ask-the-Match REST API', () => {
  const app = createApp();

  beforeAll(() => {
    env.JWT_SECRET = 'test-only-super-secret-jwt-key-32-chars';
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    askRateLimiter.clear();
  });

  it('requires authentication on POST /api/matches/:id/ask', async () => {
    const res = await request(app)
      .post('/api/matches/demo/ask')
      .send({ question: 'What is the score?' });

    expect(res.status).toBe(401);
  });

  it('validates question length (3-300 chars) and returns 400 on invalid input', async () => {
    const token = signAuthToken({ sub: new mongoose.Types.ObjectId().toString(), role: 'FAN' });

    const shortRes = await request(app)
      .post('/api/matches/demo/ask')
      .set('Authorization', `Bearer ${token}`)
      .send({ question: 'Hi' });
    expect(shortRes.status).toBe(400);

    const longRes = await request(app)
      .post('/api/matches/demo/ask')
      .set('Authorization', `Bearer ${token}`)
      .send({ question: 'a'.repeat(301) });
    expect(longRes.status).toBe(400);
  });

  it('returns 200 { answer }, 404 for unknown match, and 429 with Retry-After on rate limit', async () => {
    const userId = new mongoose.Types.ObjectId().toString();
    const token = signAuthToken({ sub: userId, role: 'FAN' });
    const askSpy = vi.spyOn(askService, 'askMatchQuestion');

    const sampleScoreboard = {
      matchId: 'demo',
      status: 'LIVE' as const,
      currentInnings: 1 as const,
      lastSeq: 7,
      innings: [
        {
          inningsNumber: 1 as const,
          battingTeam: 'IND',
          bowlingTeam: 'AUS',
          runs: 24,
          wickets: 1,
          legalBalls: 7,
          overs: '1.1',
          runRate: 20.57,
        },
      ],
    };

    askSpy.mockResolvedValueOnce({
      answer: 'India is 24/1 after 1.1 overs.',
      matchId: 'demo',
      lastSeq: 7,
      currentInnings: 1,
      scoreboard: sampleScoreboard,
    });
    const okRes = await request(app)
      .post('/api/matches/demo/ask')
      .set('Authorization', `Bearer ${token}`)
      .send({ question: 'What is the current score?' });
    expect(okRes.status).toBe(200);
    expect(okRes.body).toEqual({
      answer: 'India is 24/1 after 1.1 overs.',
      matchId: 'demo',
      lastSeq: 7,
      currentInnings: 1,
      scoreboard: sampleScoreboard,
    });

    askSpy.mockRejectedValueOnce(new MatchNotFoundError('missing'));
    const notFound = await request(app)
      .post('/api/matches/missing/ask')
      .set('Authorization', `Bearer ${token}`)
      .send({ question: 'What is the current score?' });
    expect(notFound.status).toBe(404);

    askSpy.mockRejectedValueOnce(new askService.AskRateLimitError(45));
    const rateLimited = await request(app)
      .post('/api/matches/demo/ask')
      .set('Authorization', `Bearer ${token}`)
      .send({ question: 'What is the current score?' });
    expect(rateLimited.status).toBe(429);
    expect(rateLimited.headers['retry-after']).toBe('45');
  });
});
