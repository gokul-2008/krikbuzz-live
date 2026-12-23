import http from 'node:http';
import mongoose from 'mongoose';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { Ball } from '../src/models/Ball.js';
import { Commentary } from '../src/models/Commentary.js';
import { Match } from '../src/models/Match.js';
import {
  buildFallbackCommentary,
  generateAndPublishCommentary,
  getCommentaryCooldownRemainingMs,
  MAX_CONCURRENT_COMMENTARY_REQUESTS,
  resetCommentaryStateForTests,
  shouldUseGeminiForBall,
} from '../src/services/commentaryService.js';
import {
  GEMINI_TIMEOUT_MS,
  generateBallCommentaryText,
  type GeminiClient,
} from '../src/services/geminiService.js';
import { recordBall, type PublicBall } from '../src/services/matchService.js';
import * as predictionService from '../src/services/predictionService.js';
import type { ScoreboardSummary } from '../src/services/scoringService.js';
import { LiveHub, liveHub } from '../src/websocket/liveHub.js';

function createSampleBall(seq = 1): PublicBall {
  return {
    matchId: 'demo',
    seq,
    innings: 1,
    over: 0,
    ballNumber: seq,
    overLabel: `0.${seq}`,
    batter: 'V. Kohli',
    bowler: 'M. Starc',
    runs: { batter: 4, wide: 0, noBall: 0, bye: 0, legBye: 0, total: 4 },
    extraType: 'NONE',
    isLegal: true,
    wicket: { isWicket: false },
    summary: 'FOUR! Driven cleanly through extra cover.',
    timestamp: new Date('2026-12-21T15:30:00Z'),
  };
}

function createSampleScoreboard(seq = 1): ScoreboardSummary {
  return {
    matchId: 'demo',
    status: 'LIVE',
    currentInnings: 1,
    lastSeq: seq,
    innings: [
      {
        inningsNumber: 1,
        battingTeam: 'IND',
        bowlingTeam: 'AUS',
        runs: 4,
        wickets: 0,
        legalBalls: 1,
        overs: '0.1',
        runRate: 24,
      },
    ],
  };
}

describe('Gemini service & Commentary', () => {
  const originalApiKey = env.GEMINI_API_KEY;

  beforeAll(() => {
    env.JWT_SECRET = 'test-only-super-secret-jwt-key-32-chars';
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    resetCommentaryStateForTests();
    env.GEMINI_API_KEY = undefined;
  });

  afterEach(() => {
    env.GEMINI_API_KEY = originalApiKey;
  });

  it('returns Gemini commentary on success and normalizes to a single line', async () => {
    const mockClient: GeminiClient = {
      models: {
        generateContent: vi.fn().mockResolvedValue({
          text: '  "Cracking cover drive by Kohli for four!\nIndia race to 4/0."  ',
        }),
      },
    };

    const res = await generateBallCommentaryText(
      { ball: createSampleBall(1), scoreboard: createSampleScoreboard(1) },
      mockClient,
    );

    expect(res).toEqual({
      text: 'Cracking cover drive by Kohli for four! India race to 4/0.',
      source: 'GEMINI',
    });
  });

  it('returns null when GEMINI_API_KEY is missing', async () => {
    env.GEMINI_API_KEY = undefined;
    const res = await generateBallCommentaryText({
      ball: createSampleBall(1),
      scoreboard: createSampleScoreboard(1),
    });

    expect(res).toBeNull();
  });

  it('aborts after default GEMINI_TIMEOUT_MS (15000ms) and publishes fallback commentary', async () => {
    vi.useFakeTimers();
    try {
      vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      vi.spyOn(Commentary, 'findOne').mockReturnValue({
        select: () => ({ lean: async () => null }),
      } as never);
      const createSpy = vi.spyOn(Commentary, 'create').mockResolvedValue({} as never);
      const broadcastSpy = vi.spyOn(liveHub, 'broadcastEvent').mockImplementation(() => undefined);

      const mockClient: GeminiClient = {
        models: {
          generateContent: vi.fn(({ config }) => {
            return new Promise((_resolve, reject) => {
              config?.abortSignal?.addEventListener('abort', () => {
                reject(new Error('Aborted'));
              });
            });
          }),
        },
      };

      expect(GEMINI_TIMEOUT_MS).toBe(15000);

      const promise = generateAndPublishCommentary(
        'demo',
        createSampleBall(1),
        createSampleScoreboard(1),
        mockClient,
      );

      await vi.advanceTimersByTimeAsync(15000);
      const result = await promise;

      expect(result).toMatchObject({
        matchId: 'demo',
        seq: 1,
        source: 'FALLBACK',
        text: buildFallbackCommentary(createSampleBall(1), createSampleScoreboard(1)),
      });
      expect(createSpy).toHaveBeenCalledTimes(1);
      expect(broadcastSpy).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('bounds concurrent Gemini commentary requests and falls back immediately when saturated', async () => {
    vi.spyOn(Commentary, 'findOne').mockReturnValue({
      select: () => ({ lean: async () => null }),
    } as never);
    vi.spyOn(Commentary, 'create').mockResolvedValue({} as never);
    vi.spyOn(liveHub, 'broadcastEvent').mockImplementation(() => undefined);

    const pendingResolvers: Array<(val: { text?: string }) => void> = [];
    const generateContentSpy = vi.fn(
      () =>
        new Promise<{ text?: string }>((resolve) => {
          pendingResolvers.push(resolve);
        }),
    );

    const mockClient: GeminiClient = {
      models: { generateContent: generateContentSpy },
    };

    const inFlightPromises = Array.from({ length: MAX_CONCURRENT_COMMENTARY_REQUESTS }, (_, idx) =>
      generateAndPublishCommentary(
        'demo',
        createSampleBall(idx + 1),
        createSampleScoreboard(idx + 1),
        mockClient,
      ),
    );

    // Let the in-flight calls pass Commentary.findOne and enter generateContent
    await new Promise((r) => setTimeout(r, 10));
    expect(generateContentSpy).toHaveBeenCalledTimes(MAX_CONCURRENT_COMMENTARY_REQUESTS);

    const overflowResult = await generateAndPublishCommentary(
      'demo',
      createSampleBall(MAX_CONCURRENT_COMMENTARY_REQUESTS + 1),
      createSampleScoreboard(MAX_CONCURRENT_COMMENTARY_REQUESTS + 1),
      mockClient,
    );

    expect(generateContentSpy).toHaveBeenCalledTimes(MAX_CONCURRENT_COMMENTARY_REQUESTS);
    expect(overflowResult).toMatchObject({
      seq: MAX_CONCURRENT_COMMENTARY_REQUESTS + 1,
      source: 'FALLBACK',
    });

    for (const resolve of pendingResolvers) {
      resolve({ text: 'Recovered AI commentary line.' });
    }
    const settled = await Promise.all(inFlightPromises);
    expect(settled.every((item) => item?.source === 'GEMINI')).toBe(true);
  });

  it('aborts and returns null when Gemini times out', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const mockClient: GeminiClient = {
      models: {
        generateContent: vi.fn(({ config }) => {
          return new Promise((_resolve, reject) => {
            config?.abortSignal?.addEventListener('abort', () => {
              reject(new Error('Aborted'));
            });
          });
        }),
      },
    };

    const res = await generateBallCommentaryText(
      { ball: createSampleBall(1), scoreboard: createSampleScoreboard(1), timeoutMs: 25 },
      mockClient,
    );

    expect(res).toBeNull();
  });

  it('handles Gemini API errors safely without exposing secrets or throwing', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const mockClient: GeminiClient = {
      models: {
        generateContent: vi.fn().mockRejectedValue(new Error('429 RESOURCE_EXHAUSTED')),
      },
    };

    const res = await generateBallCommentaryText(
      { ball: createSampleBall(1), scoreboard: createSampleScoreboard(1) },
      mockClient,
    );

    expect(res).toBeNull();
    expect(warnSpy).toHaveBeenCalled();
  });

  it('logs sanitized operation, error class, HTTP status, and category for 429, 403, 400, and 503 errors without leaking secrets', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const cases = [
      { status: 429, category: 'quota_or_rate_limit' },
      { status: 403, category: 'permission_denied' },
      { status: 400, category: 'invalid_request' },
      { status: 503, category: 'service_unavailable' },
    ];

    for (const item of cases) {
      const apiErr = Object.assign(
        new Error('https://generativelanguage.googleapis.com?key=AIzaSecretLeakValue'),
        { name: 'ApiError', status: item.status },
      );

      const res = await generateBallCommentaryText(
        { ball: createSampleBall(1), scoreboard: createSampleScoreboard(1) },
        { models: { generateContent: vi.fn().mockRejectedValue(apiErr) } },
      );

      expect(res).toBeNull();
      expect(warnSpy).toHaveBeenLastCalledWith(
        `Gemini commentary unavailable (ApiError status=${item.status}, category=${item.category}); using fallback.`,
      );
    }

    const allLogs = warnSpy.mock.calls.map((c) => c.join(' ')).join('\n');
    expect(allLogs).not.toContain('AIzaSecretLeakValue');
    expect(allLogs).not.toContain('https://');
  });

  it('builds deterministic fallback commentary from structured ball and scoreboard data', () => {
    const text = buildFallbackCommentary(createSampleBall(1), createSampleScoreboard(1));
    expect(text).toBe(
      '0.1 M. Starc to V. Kohli: FOUR! Driven cleanly through extra cover. (IND 4/0, 0.1 ov)',
    );
  });

  it('persists commentary idempotently and prevents duplicate broadcasts', async () => {
    vi.spyOn(Commentary, 'findOne')
      .mockReturnValueOnce({ select: () => ({ lean: async () => null }) } as never)
      .mockReturnValueOnce({ select: () => ({ lean: async () => ({ seq: 1 }) }) } as never);

    const createSpy = vi.spyOn(Commentary, 'create').mockResolvedValue({} as never);
    const broadcastSpy = vi.spyOn(liveHub, 'broadcastEvent').mockImplementation(() => undefined);

    const mockClient: GeminiClient = {
      models: {
        generateContent: vi.fn().mockResolvedValue({ text: 'Crisp boundary through cover!' }),
      },
    };

    const first = await generateAndPublishCommentary(
      'demo',
      createSampleBall(1),
      createSampleScoreboard(1),
      mockClient,
    );
    expect(first).toMatchObject({
      matchId: 'demo',
      seq: 1,
      source: 'GEMINI',
      text: 'Crisp boundary through cover!',
    });
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(broadcastSpy).toHaveBeenCalledTimes(1);

    // Second call for same { matchId, seq } is a no-op and does not broadcast again
    const second = await generateAndPublishCommentary(
      'demo',
      createSampleBall(1),
      createSampleScoreboard(1),
      mockClient,
    );
    expect(second).toBeNull();
    expect(createSpy).toHaveBeenCalledTimes(1);
    expect(broadcastSpy).toHaveBeenCalledTimes(1);
  });

  it('suppresses broadcast on E11000 duplicate key race during Commentary.create', async () => {
    vi.spyOn(Commentary, 'findOne').mockReturnValue({
      select: () => ({ lean: async () => null }),
    } as never);
    vi.spyOn(Commentary, 'create').mockRejectedValue(
      Object.assign(new Error('E11000 duplicate key'), { code: 11000 }),
    );
    const broadcastSpy = vi.spyOn(liveHub, 'broadcastEvent').mockImplementation(() => undefined);

    const result = await generateAndPublishCommentary(
      'demo',
      createSampleBall(1),
      createSampleScoreboard(1),
    );

    expect(result).toBeNull();
    expect(broadcastSpy).not.toHaveBeenCalled();
  });

  it('non-ball broadcastEvent does not affect ball sequence ordering or replay', async () => {
    vi.spyOn(Match, 'findOne').mockReturnValue({
      select: () => ({ lean: async () => ({ matchId: 'demo' }) }),
    } as never);
    vi.spyOn(Ball, 'find').mockReturnValue({
      sort: () => ({
        limit: () => ({
          lean: async () => [createSampleBall(1)],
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

    // Send a commentary event with seq=99 — must NOT affect ball lastSentSeq (1)
    hub.broadcastEvent('demo', {
      type: 'commentary',
      seq: 99,
      matchId: 'demo',
      commentary: {
        matchId: 'demo',
        seq: 99,
        innings: 1,
        overLabel: '0.1',
        text: 'Great shot!',
        source: 'FALLBACK',
        createdAt: new Date(),
      },
    });

    // Next ball seq=2 must still be delivered normally
    hub.broadcastBall('demo', {
      type: 'ball',
      seq: 2,
      matchId: 'demo',
      ball: createSampleBall(2),
    });

    await new Promise((r) => setTimeout(r, 40));

    expect(received.map((m) => `${m.type}:${m.seq}`)).toEqual([
      'ball:1',
      'commentary:99',
      'ball:2',
    ]);

    ws.close();
    await hub.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  });

  it('recordBall commits and broadcasts ball even when background commentary fails', async () => {
    vi.spyOn(predictionService, 'scorePredictionsForOver').mockResolvedValue(0);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const ballBroadcastSpy = vi.spyOn(liveHub, 'broadcastBall').mockImplementation(() => undefined);

    vi.spyOn(mongoose, 'startSession').mockResolvedValue({
      withTransaction: async (fn: () => Promise<void>) => fn(),
      endSession: async () => undefined,
    } as never);
    vi.spyOn(Match, 'findOne').mockReturnValue({
      session: async () => ({
        matchId: 'demo',
        status: 'LIVE',
        currentInnings: 1,
        lastSeq: 0,
        maxOvers: 20,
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
            startedOver: -1,
          },
        ],
      }),
    } as never);
    vi.spyOn(Match, 'findOneAndUpdate').mockResolvedValue({ matchId: 'demo', lastSeq: 1 } as never);
    vi.spyOn(Ball, 'create').mockResolvedValue([createSampleBall(1)] as never);
    vi.spyOn(Commentary, 'findOne').mockReturnValue({
      select: () => ({ lean: async () => Promise.reject(new Error('Commentary DB down')) }),
    } as never);

    const res = await recordBall('demo', {
      batter: 'V. Kohli',
      bowler: 'M. Starc',
      extraType: 'NONE',
      batterRuns: 4,
      summary: 'FOUR!',
    });

    await new Promise((r) => setTimeout(r, 20));

    expect(res.ball.seq).toBe(1);
    expect(ballBroadcastSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalled();
  });

  it('uses Gemini selectively for wickets, boundaries, end-of-over, and match transitions while falling back on ordinary balls', async () => {
    const ordinarySingle: PublicBall = {
      ...createSampleBall(2),
      over: 0,
      ballNumber: 2,
      overLabel: '0.2',
      runs: { batter: 1, wide: 0, noBall: 0, bye: 0, legBye: 0, total: 1 },
      summary: 'Nudged for a single.',
    };
    const wicketBall: PublicBall = {
      ...createSampleBall(3),
      over: 0,
      ballNumber: 3,
      overLabel: '0.3',
      runs: { batter: 0, wide: 0, noBall: 0, bye: 0, legBye: 0, total: 0 },
      wicket: { isWicket: true, kind: 'BOWLED', playerOut: 'V. Kohli' },
      summary: 'BOWLED!',
    };
    const endOfOverBall: PublicBall = {
      ...createSampleBall(6),
      over: 0,
      ballNumber: 6,
      overLabel: '0.6',
      runs: { batter: 0, wide: 0, noBall: 0, bye: 0, legBye: 0, total: 0 },
      summary: 'Dot ball to finish the over.',
    };

    const liveScore = createSampleScoreboard(2);
    expect(shouldUseGeminiForBall(ordinarySingle, liveScore)).toBe(false);
    expect(shouldUseGeminiForBall(createSampleBall(1), liveScore)).toBe(true); // 4 runs
    expect(shouldUseGeminiForBall(wicketBall, liveScore)).toBe(true);
    expect(shouldUseGeminiForBall(endOfOverBall, liveScore)).toBe(true);
    expect(
      shouldUseGeminiForBall(ordinarySingle, { ...liveScore, status: 'INNINGS_BREAK' }),
    ).toBe(true);

    vi.spyOn(Commentary, 'findOne').mockReturnValue({
      select: () => ({ lean: async () => null }),
    } as never);
    const createSpy = vi.spyOn(Commentary, 'create').mockResolvedValue({} as never);
    const broadcastSpy = vi.spyOn(liveHub, 'broadcastEvent').mockImplementation(() => undefined);
    const generateContentSpy = vi.fn().mockResolvedValue({ text: 'Massive wicket!' });

    const ordinaryRes = await generateAndPublishCommentary('demo', ordinarySingle, liveScore, {
      models: { generateContent: generateContentSpy },
    });
    expect(generateContentSpy).not.toHaveBeenCalled();
    expect(ordinaryRes).toMatchObject({
      seq: 2,
      source: 'FALLBACK',
      text: buildFallbackCommentary(ordinarySingle, liveScore),
    });

    const wicketRes = await generateAndPublishCommentary('demo', wicketBall, liveScore, {
      models: { generateContent: generateContentSpy },
    });
    expect(generateContentSpy).toHaveBeenCalledTimes(1);
    expect(wicketRes).toMatchObject({
      seq: 3,
      source: 'GEMINI',
      text: 'Massive wicket!',
    });
    expect(createSpy).toHaveBeenCalledTimes(2);
    expect(broadcastSpy).toHaveBeenCalledTimes(2);
  });

  it('enters cooldown on HTTP 429 and skips Gemini until cooldown expires while still persisting fallback', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(Commentary, 'findOne').mockReturnValue({
      select: () => ({ lean: async () => null }),
    } as never);
    const createSpy = vi.spyOn(Commentary, 'create').mockResolvedValue({} as never);
    const broadcastSpy = vi.spyOn(liveHub, 'broadcastEvent').mockImplementation(() => undefined);

    const rateLimitErr = Object.assign(new Error('Quota exceeded'), {
      name: 'ApiError',
      status: 429,
    });
    const generateContentSpy = vi
      .fn()
      .mockRejectedValueOnce(rateLimitErr)
      .mockResolvedValueOnce({ text: 'Cracking boundary after cooldown!' });

    const mockClient: GeminiClient = {
      models: { generateContent: generateContentSpy },
    };

    const t0 = 1_700_000_000_000;
    const first = await generateAndPublishCommentary(
      'demo',
      createSampleBall(1),
      createSampleScoreboard(1),
      mockClient,
      { now: t0, cooldownMs: 60_000 },
    );
    expect(first?.source).toBe('FALLBACK');
    expect(generateContentSpy).toHaveBeenCalledTimes(1);
    expect(getCommentaryCooldownRemainingMs(t0 + 10_000)).toBe(50_000);

    // During cooldown: even a boundary ball skips Gemini and persists FALLBACK
    const duringCooldown = await generateAndPublishCommentary(
      'demo',
      createSampleBall(2),
      createSampleScoreboard(2),
      mockClient,
      { now: t0 + 10_000, cooldownMs: 60_000 },
    );
    expect(duringCooldown?.source).toBe('FALLBACK');
    expect(generateContentSpy).toHaveBeenCalledTimes(1);

    // After cooldown expires: Gemini is attempted again
    const afterCooldown = await generateAndPublishCommentary(
      'demo',
      createSampleBall(3),
      createSampleScoreboard(3),
      mockClient,
      { now: t0 + 60_001, cooldownMs: 60_000 },
    );
    expect(afterCooldown).toMatchObject({
      seq: 3,
      source: 'GEMINI',
      text: 'Cracking boundary after cooldown!',
    });
    expect(generateContentSpy).toHaveBeenCalledTimes(2);
    expect(createSpy).toHaveBeenCalledTimes(3);
    expect(broadcastSpy).toHaveBeenCalledTimes(3);
  });
});
