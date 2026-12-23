import mongoose from 'mongoose';
import request from 'supertest';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { chatRateLimiter } from '../src/middleware/rateLimit.js';
import * as chatService from '../src/services/chatService.js';
import { MatchNotFoundError } from '../src/services/matchService.js';
import { signAuthToken } from '../src/utils/auth.js';

describe('Chat REST API', () => {
  const app = createApp();

  beforeAll(() => {
    env.JWT_SECRET = 'test-only-super-secret-jwt-key-32-chars';
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    chatRateLimiter.clear();
  });

  it('requires authentication on POST /api/matches/:id/chat', async () => {
    const res = await request(app).post('/api/matches/demo/chat').send({ text: 'Hello' });
    expect(res.status).toBe(401);
  });

  it('returns 400 for invalid or empty chat text without consuming rate limit', async () => {
    const userId = new mongoose.Types.ObjectId().toString();
    const token = signAuthToken({ sub: userId, role: 'FAN' });

    const emptyRes = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ text: '   ' });
    expect(emptyRes.status).toBe(400);

    const longRes = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'a'.repeat(301) });
    expect(longRes.status).toBe(400);

    expect(chatRateLimiter.getTrackedKeyCount()).toBe(0);
  });

  it('returns 404 for unknown match, 422 for moderated message, 429 with Retry-After, and 201 for approved message', async () => {
    const userId = new mongoose.Types.ObjectId().toString();
    const token = signAuthToken({ sub: userId, role: 'FAN' });
    const postSpy = vi.spyOn(chatService, 'postChatMessage');

    postSpy.mockRejectedValueOnce(new MatchNotFoundError('missing'));
    const notFound = await request(app)
      .post('/api/matches/missing/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'Hello' });
    expect(notFound.status).toBe(404);

    postSpy.mockRejectedValueOnce(new chatService.ChatModerationError('Message rejected'));
    const moderated = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'Abusive text' });
    expect(moderated.status).toBe(422);

    postSpy.mockRejectedValueOnce(new chatService.ChatRateLimitError(7));
    const rateLimited = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'Too fast' });
    expect(rateLimited.status).toBe(429);
    expect(rateLimited.headers['retry-after']).toBe('7');

    postSpy.mockResolvedValueOnce({
      id: 'c1',
      matchId: 'demo',
      userId,
      userName: 'Gokul',
      text: 'Great six!',
      createdAt: new Date('2026-12-21T16:00:00Z'),
    });
    const okRes = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'Great six!' });
    expect(okRes.status).toBe(201);
    expect(okRes.body.message).toMatchObject({
      id: 'c1',
      matchId: 'demo',
      userName: 'Gokul',
      text: 'Great six!',
    });
  });

  it('serves public chat history on GET /api/matches/:id/chat and validates query params', async () => {
    const historySpy = vi.spyOn(chatService, 'getMatchChatHistory').mockResolvedValueOnce({
      messages: [
        {
          id: 'c1',
          matchId: 'demo',
          userId: 'u1',
          userName: 'Gokul',
          text: 'Go India!',
          createdAt: new Date('2026-12-21T16:00:00Z'),
        },
      ],
      hasMore: false,
    });

    const okRes = await request(app).get('/api/matches/demo/chat?limit=20');
    expect(okRes.status).toBe(200);
    expect(okRes.body.matchId).toBe('demo');
    expect(okRes.body.messages).toHaveLength(1);
    expect(okRes.body.hasMore).toBe(false);
    expect(historySpy).toHaveBeenCalledWith('demo', { limit: 20, before: undefined });

    const badBefore = await request(app).get('/api/matches/demo/chat?before=not-an-objectid');
    expect(badBefore.status).toBe(400);
  });
});
