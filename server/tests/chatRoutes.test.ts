import mongoose from 'mongoose';
import request from 'supertest';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { chatRateLimiter } from '../src/middleware/rateLimit.js';
import { ChatMessage } from '../src/models/ChatMessage.js';
import { Match } from '../src/models/Match.js';
import { User } from '../src/models/User.js';
import * as chatService from '../src/services/chatService.js';
import * as geminiService from '../src/services/geminiService.js';
import { MatchNotFoundError } from '../src/services/matchService.js';
import { signAuthToken } from '../src/utils/auth.js';
import { liveHub } from '../src/websocket/liveHub.js';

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

  it('enforces real chatRateLimiter singleton on 6 concurrent POST /api/matches/:id/chat requests (5x 201, 1x 429)', async () => {
    const userId = new mongoose.Types.ObjectId();
    const token = signAuthToken({ sub: userId.toString(), role: 'FAN' });

    vi.spyOn(Match, 'findOne').mockReturnValue({
      select: () => ({ lean: async () => ({ matchId: 'demo' }) }),
    } as never);
    vi.spyOn(User, 'findById').mockReturnValue({
      select: () => ({ lean: async () => ({ _id: userId, name: 'Gokul' }) }),
    } as never);
    vi.spyOn(geminiService, 'moderateChatMessage').mockResolvedValue({
      decision: 'APPROVED',
      source: 'LOCAL_FALLBACK',
    });
    vi.spyOn(liveHub, 'broadcastEvent').mockImplementation(() => undefined);

    const createSpy = vi.spyOn(ChatMessage, 'create').mockImplementation((async (
      doc: Record<string, unknown>,
    ) => ({
      _id: new mongoose.Types.ObjectId(),
      ...doc,
    })) as never);

    const responses = await Promise.all(
      Array.from({ length: 6 }, (_, i) =>
        request(app)
          .post('/api/matches/demo/chat')
          .set('Authorization', `Bearer ${token}`)
          .send({ text: `Concurrent rate test ${i + 1}` }),
      ),
    );

    const created = responses.filter((r) => r.status === 201);
    const rateLimited = responses.filter((r) => r.status === 429);

    expect(created).toHaveLength(5);
    expect(rateLimited).toHaveLength(1);
    expect(createSpy).toHaveBeenCalledTimes(5);

    const retryAfter = Number.parseInt(rateLimited[0]!.headers['retry-after'] ?? '', 10);
    expect(Number.isInteger(retryAfter)).toBe(true);
    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(10);
  });

  it('returns HTTP 422 for targeted abusive chat message through real POST /api/matches/:id/chat without persistence or broadcast', async () => {
    const userId = new mongoose.Types.ObjectId();
    const token = signAuthToken({ sub: userId.toString(), role: 'FAN' });

    vi.spyOn(Match, 'findOne').mockReturnValue({
      select: () => ({ lean: async () => ({ matchId: 'demo' }) }),
    } as never);
    const createSpy = vi.spyOn(ChatMessage, 'create');
    const broadcastSpy = vi.spyOn(liveHub, 'broadcastEvent').mockImplementation(() => undefined);

    const res = await request(app)
      .post('/api/matches/demo/chat')
      .set('Authorization', `Bearer ${token}`)
      .send({ text: 'You are stupid and worthless. I hate you.' });

    expect(res.status).toBe(422);
    expect(res.body).toEqual({ error: 'Message violates community guidelines' });
    expect(createSpy).not.toHaveBeenCalled();
    expect(broadcastSpy).not.toHaveBeenCalled();
  });
});
