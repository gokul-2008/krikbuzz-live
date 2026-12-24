import http from 'node:http';
import mongoose from 'mongoose';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { SlidingWindowRateLimiter } from '../src/middleware/rateLimit.js';
import { Ball } from '../src/models/Ball.js';
import { ChatMessage } from '../src/models/ChatMessage.js';
import { Match } from '../src/models/Match.js';
import { User } from '../src/models/User.js';
import {
  ChatModerationError,
  ChatRateLimitError,
  getMatchChatHistory,
  postChatMessage,
} from '../src/services/chatService.js';
import {
  moderateChatMessage,
  type GeminiClient,
} from '../src/services/geminiService.js';
import { LiveHub, liveHub } from '../src/websocket/liveHub.js';

describe('Chat service, rate limiting & AI moderation', () => {
  const originalApiKey = env.GEMINI_API_KEY;

  beforeAll(() => {
    env.JWT_SECRET = 'test-only-super-secret-jwt-key-32-chars';
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    env.GEMINI_API_KEY = undefined;
  });

  afterEach(() => {
    env.GEMINI_API_KEY = originalApiKey;
  });

  it('approves clean message via Gemini, persists it, and broadcasts type: chat', async () => {
    const userId = new mongoose.Types.ObjectId();
    const msgId = new mongoose.Types.ObjectId();

    vi.spyOn(Match, 'findOne').mockReturnValue({
      select: () => ({ lean: async () => ({ matchId: 'demo' }) }),
    } as never);
    vi.spyOn(User, 'findById').mockReturnValue({
      select: () => ({ lean: async () => ({ _id: userId, name: 'Gokul' }) }),
    } as never);

    const createSpy = vi.spyOn(ChatMessage, 'create').mockResolvedValue({
      _id: msgId,
      matchId: 'demo',
      userId,
      userName: 'Gokul',
      text: 'What a cover drive!',
      moderationStatus: 'APPROVED',
      createdAt: new Date('2026-12-21T16:00:00Z'),
    } as never);

    const broadcastSpy = vi.spyOn(liveHub, 'broadcastEvent').mockImplementation(() => undefined);
    const mockGemini: GeminiClient = {
      models: {
        generateContent: vi.fn().mockResolvedValue({ text: 'APPROVED' }),
      },
    };

    const limiter = new SlidingWindowRateLimiter({ windowMs: 10_000, maxRequests: 5 });
    const result = await postChatMessage(
      'demo',
      userId.toString(),
      { text: '  What a cover drive!  ' },
      { rateLimiter: limiter, geminiClient: mockGemini, now: 1000 },
    );

    expect(result).toMatchObject({
      id: msgId.toString(),
      matchId: 'demo',
      userId: userId.toString(),
      userName: 'Gokul',
      text: 'What a cover drive!',
    });
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(broadcastSpy).toHaveBeenCalledTimes(1);
    expect(broadcastSpy).toHaveBeenCalledWith('demo', {
      type: 'chat',
      matchId: 'demo',
      message: result,
    });
  });

  it('rejects abusive message via Gemini without persisting or broadcasting', async () => {
    const userId = new mongoose.Types.ObjectId();
    vi.spyOn(Match, 'findOne').mockReturnValue({
      select: () => ({ lean: async () => ({ matchId: 'demo' }) }),
    } as never);
    const createSpy = vi.spyOn(ChatMessage, 'create');
    const broadcastSpy = vi.spyOn(liveHub, 'broadcastEvent');

    const mockGemini: GeminiClient = {
      models: {
        generateContent: vi.fn().mockResolvedValue({ text: 'REJECTED' }),
      },
    };

    await expect(
      postChatMessage(
        'demo',
        userId.toString(),
        { text: 'You are a terrible loser' },
        { rateLimiter: new SlidingWindowRateLimiter(), geminiClient: mockGemini },
      ),
    ).rejects.toBeInstanceOf(ChatModerationError);

    expect(createSpy).not.toHaveBeenCalled();
    expect(broadcastSpy).not.toHaveBeenCalled();
  });

  it('uses conservative local fallback when Gemini is unavailable or times out', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const failingClient: GeminiClient = {
      models: {
        generateContent: vi.fn().mockRejectedValue(new Error('Network down')),
      },
    };

    const cleanFallback = await moderateChatMessage('Go India!', {}, failingClient);
    expect(cleanFallback).toEqual({ decision: 'APPROVED', source: 'LOCAL_FALLBACK' });

    const abusiveFallback = await moderateChatMessage(
      'You fucking idiot',
      {},
      failingClient,
    );
    expect(abusiveFallback).toMatchObject({
      decision: 'REJECTED',
      source: 'LOCAL_FALLBACK',
    });
  });

  it('enforces 5 messages per 10 seconds, rejects 6th, expires window, and isolates matches', async () => {
    const userId = new mongoose.Types.ObjectId();
    vi.spyOn(Match, 'findOne').mockReturnValue({
      select: () => ({ lean: async () => ({ matchId: 'demo' }) }),
    } as never);
    vi.spyOn(User, 'findById').mockReturnValue({
      select: () => ({ lean: async () => ({ _id: userId, name: 'Fan' }) }),
    } as never);
    vi.spyOn(liveHub, 'broadcastEvent').mockImplementation(() => undefined);

    let counter = 0;
    vi.spyOn(ChatMessage, 'create').mockImplementation((async (doc: Record<string, unknown>) => ({
      _id: new mongoose.Types.ObjectId(),
      ...doc,
      seq: ++counter,
    })) as never);

    const limiter = new SlidingWindowRateLimiter({ windowMs: 10_000, maxRequests: 5 });

    // 5 messages in 10s succeed
    for (let i = 0; i < 5; i++) {
      await postChatMessage(
        'demo',
        userId.toString(),
        { text: `Msg ${i}` },
        { rateLimiter: limiter, now: 1000 + i * 100 },
      );
    }

    // 6th message at t=2000ms is rate-limited
    await expect(
      postChatMessage(
        'demo',
        userId.toString(),
        { text: 'Msg 6' },
        { rateLimiter: limiter, now: 2000 },
      ),
    ).rejects.toBeInstanceOf(ChatRateLimitError);

    // Same user in a different match is isolated and allowed
    await expect(
      postChatMessage(
        'match-2',
        userId.toString(),
        { text: 'Other match msg' },
        { rateLimiter: limiter, now: 2000 },
      ),
    ).resolves.toMatchObject({ matchId: 'match-2' });

    // After 10s window expires (t=11001ms), user can post in 'demo' again
    await expect(
      postChatMessage(
        'demo',
        userId.toString(),
        { text: 'After window' },
        { rateLimiter: limiter, now: 11_001 },
      ),
    ).resolves.toMatchObject({ text: 'After window' });
  });

  it('prevents duplicate broadcasts for the same message ID', async () => {
    const userId = new mongoose.Types.ObjectId();
    const sameMsgId = new mongoose.Types.ObjectId();

    vi.spyOn(Match, 'findOne').mockReturnValue({
      select: () => ({ lean: async () => ({ matchId: 'demo' }) }),
    } as never);
    vi.spyOn(User, 'findById').mockReturnValue({
      select: () => ({ lean: async () => ({ _id: userId, name: 'Gokul' }) }),
    } as never);
    vi.spyOn(ChatMessage, 'create').mockResolvedValue({
      _id: sameMsgId,
      matchId: 'demo',
      userId,
      userName: 'Gokul',
      text: 'Nice!',
      moderationStatus: 'APPROVED',
      createdAt: new Date(),
    } as never);

    const broadcastSpy = vi.spyOn(liveHub, 'broadcastEvent').mockImplementation(() => undefined);
    const limiter = new SlidingWindowRateLimiter();

    await postChatMessage('demo', userId.toString(), { text: 'Nice!' }, { rateLimiter: limiter });
    await postChatMessage('demo', userId.toString(), { text: 'Nice!' }, { rateLimiter: limiter });

    expect(broadcastSpy).toHaveBeenCalledTimes(1);
  });

  it('returns chronological chat history with cursor pagination and no private fields', async () => {
    const id1 = new mongoose.Types.ObjectId();
    const id2 = new mongoose.Types.ObjectId();
    const id3 = new mongoose.Types.ObjectId();
    const uId = new mongoose.Types.ObjectId();

    vi.spyOn(Match, 'findOne').mockReturnValue({
      select: () => ({ lean: async () => ({ matchId: 'demo' }) }),
    } as never);

    // Query returns newest-first (limit + 1 = 3 items when limit = 2)
    vi.spyOn(ChatMessage, 'find').mockReturnValue({
      sort: () => ({
        limit: () => ({
          lean: async () => [
            { _id: id3, matchId: 'demo', userId: uId, userName: 'Fan', text: 'Third', createdAt: new Date('2026-12-21T16:00:03Z'), email: 'secret@x.com' },
            { _id: id2, matchId: 'demo', userId: uId, userName: 'Fan', text: 'Second', createdAt: new Date('2026-12-21T16:00:02Z'), email: 'secret@x.com' },
            { _id: id1, matchId: 'demo', userId: uId, userName: 'Fan', text: 'First', createdAt: new Date('2026-12-21T16:00:01Z'), email: 'secret@x.com' },
          ],
        }),
      }),
    } as never);

    const history = await getMatchChatHistory('demo', { limit: 2 });

    expect(history.hasMore).toBe(true);
    expect(history.messages.map((m) => m.text)).toEqual(['Second', 'Third']);
    expect(JSON.stringify(history)).not.toContain('email');
    expect(JSON.stringify(history)).not.toContain('passwordHash');
  });

  it('WebSocket chat events do not affect ball sequence state or replay', async () => {
    vi.spyOn(Match, 'findOne').mockReturnValue({
      select: () => ({ lean: async () => ({ matchId: 'demo' }) }),
    } as never);
    vi.spyOn(Ball, 'find').mockReturnValue({
      sort: () => ({
        limit: () => ({
          lean: async () => [
            {
              matchId: 'demo',
              seq: 1,
              innings: 1,
              over: 0,
              ballNumber: 1,
              overLabel: '0.1',
              batter: 'V. Kohli',
              bowler: 'M. Starc',
              runs: { batter: 1, wide: 0, noBall: 0, bye: 0, legBye: 0, total: 1 },
              extraType: 'NONE',
              isLegal: true,
              wicket: { isWicket: false },
              summary: 'Single',
              timestamp: new Date(),
            },
          ],
        }),
      }),
    } as never);

    const hub = new LiveHub();
    const server = http.createServer(createApp());
    hub.attach(server);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const addr = server.address();
    if (!addr || typeof addr === 'string') throw new Error('No port');

    const received: Array<{ type: string; seq?: number }> = [];
    const ws = new WebSocket(`ws://127.0.0.1:${addr.port}/ws?matchId=demo&since=0`);
    ws.on('message', (d) => received.push(JSON.parse(d.toString()) as { type: string; seq?: number }));
    await new Promise<void>((resolve) => ws.once('open', () => resolve()));

    await new Promise((r) => setTimeout(r, 40));

    hub.broadcastEvent('demo', {
      type: 'chat',
      matchId: 'demo',
      message: {
        id: 'm1',
        matchId: 'demo',
        userId: 'u1',
        userName: 'Gokul',
        text: 'Hello chat!',
        createdAt: new Date(),
      },
    });

    hub.broadcastBall('demo', {
      type: 'ball',
      seq: 2,
      matchId: 'demo',
      ball: {
        matchId: 'demo',
        seq: 2,
        innings: 1,
        over: 0,
        ballNumber: 2,
        overLabel: '0.2',
        batter: 'V. Kohli',
        bowler: 'M. Starc',
        runs: { batter: 4, wide: 0, noBall: 0, bye: 0, legBye: 0, total: 4 },
        extraType: 'NONE',
        isLegal: true,
        wicket: { isWicket: false },
        summary: 'FOUR!',
        timestamp: new Date(),
      },
    });

    await new Promise((r) => setTimeout(r, 40));

    expect(received.map((m) => m.type)).toEqual(['ball', 'chat', 'ball']);
    expect(received[2]?.seq).toBe(2);

    ws.close();
    await hub.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('rejects targeted personal harassment even when Gemini is unavailable or returns 429', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const abusiveText = 'You are stupid and worthless. I hate you.';

    env.GEMINI_API_KEY = undefined;
    const noKeyResult = await moderateChatMessage(abusiveText);
    expect(noKeyResult).toMatchObject({
      decision: 'REJECTED',
      source: 'LOCAL_FALLBACK',
    });

    const rateLimitClient: GeminiClient = {
      models: {
        generateContent: vi.fn().mockRejectedValue(
          Object.assign(new Error('https://generativelanguage.googleapis.com?key=AIzaSecret'), {
            name: 'ApiError',
            status: 429,
          }),
        ),
      },
    };
    const rateLimitedResult = await moderateChatMessage(abusiveText, {}, rateLimitClient);
    expect(rateLimitedResult).toMatchObject({
      decision: 'REJECTED',
      source: 'LOCAL_FALLBACK',
    });

    // Sanitized 429 logging when a clean-looking message triggers Gemini and hits 429
    const cleanFallback = await moderateChatMessage('What a match!', {}, rateLimitClient);
    expect(cleanFallback).toMatchObject({
      decision: 'APPROVED',
      source: 'LOCAL_FALLBACK',
    });
    expect(warnSpy).toHaveBeenCalledWith(
      'Gemini moderation unavailable (ApiError status=429, category=quota_or_rate_limit); using conservative local fallback.',
    );
    const logs = warnSpy.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(logs).not.toContain('AIzaSecret');
    expect(logs).not.toContain('What a match!');

    // Harmless cricket discussion & match criticism remain approved
    expect(await moderateChatMessage('That was a terrible shot by the opener.')).toMatchObject({
      decision: 'APPROVED',
      source: 'LOCAL_FALLBACK',
    });
    expect(await moderateChatMessage('I hate losing wickets in the powerplay!')).toMatchObject({
      decision: 'APPROVED',
      source: 'LOCAL_FALLBACK',
    });
  });

  it('rejects conservatively when Gemini returns an empty or unparseable moderation response', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const emptyClient: GeminiClient = {
      models: {
        generateContent: vi.fn().mockResolvedValue({ text: undefined }),
      },
    };

    const result = await moderateChatMessage('Ambiguous message', {}, emptyClient);
    expect(result).toMatchObject({
      decision: 'REJECTED',
      source: 'GEMINI',
    });
  });
});
