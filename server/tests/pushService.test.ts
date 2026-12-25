import mongoose from 'mongoose';
import request from 'supertest';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { pushRateLimiter } from '../src/middleware/rateLimit.js';
import { Ball } from '../src/models/Ball.js';
import { Match } from '../src/models/Match.js';
import { PushSubscription } from '../src/models/PushSubscription.js';
import { User } from '../src/models/User.js';
import { WicketNotification } from '../src/models/WicketNotification.js';
import * as commentaryService from '../src/services/commentaryService.js';
import { recordBall, type PublicBall } from '../src/services/matchService.js';
import * as predictionService from '../src/services/predictionService.js';
import {
  buildPublicWicketNotificationPayload,
  notifyWicketSubscribers,
  subscribeToWicketPush,
  unsubscribeFromWicketPush,
  type PushSender,
} from '../src/services/pushService.js';
import type { ScoreboardSummary } from '../src/services/scoringService.js';
import { signAuthToken } from '../src/utils/auth.js';
import { liveHub } from '../src/websocket/liveHub.js';

function makeWicketBall(seq = 5, isWicket = true): PublicBall {
  return {
    matchId: 'demo',
    seq,
    innings: 1,
    over: 0,
    ballNumber: 5,
    overLabel: '0.5',
    batter: 'S. Gill',
    bowler: 'M. Starc',
    runs: { batter: 0, wide: 0, noBall: 0, bye: 0, legBye: 0, total: 0 },
    extraType: 'NONE',
    isLegal: true,
    wicket: isWicket
      ? { isWicket: true, kind: 'BOWLED', playerOut: 'S. Gill' }
      : { isWicket: false },
    summary: isWicket ? 'BOWLED! Starc removes Gill!' : 'Dot ball.',
    timestamp: new Date('2026-12-25T06:00:00Z'),
  };
}

function makeScoreboard(seq = 5): ScoreboardSummary {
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
        runs: 22,
        wickets: 1,
        legalBalls: 5,
        overs: '0.5',
        runRate: 26.4,
      },
    ],
  };
}

describe('Web Push Wicket Notifications', () => {
  const app = createApp();
  const origPublic = env.VAPID_PUBLIC_KEY;
  const origPrivate = env.VAPID_PRIVATE_KEY;
  const origSubject = env.VAPID_SUBJECT;

  beforeAll(() => {
    env.JWT_SECRET = 'test-only-super-secret-jwt-key-32-chars';
  });

  beforeEach(() => {
    vi.restoreAllMocks();
    pushRateLimiter.clear();
    env.VAPID_PUBLIC_KEY = 'BTestPublicKey123456789012345678901234567890';
    env.VAPID_PRIVATE_KEY = 'test-private-key-value-123456';
    env.VAPID_SUBJECT = 'mailto:admin@krikbuzz.test';
  });

  afterEach(() => {
    env.VAPID_PUBLIC_KEY = origPublic;
    env.VAPID_PRIVATE_KEY = origPrivate;
    env.VAPID_SUBJECT = origSubject;
  });

  it('rejects unauthenticated push subscribe requests with 401 and never exposes VAPID_PRIVATE_KEY', async () => {
    const res = await request(app)
      .post('/api/matches/demo/push/subscribe')
      .send({
        endpoint: 'https://fcm.googleapis.com/fcm/send/sub-1',
        keys: { p256dh: 'p256dh-valid-key-123456', auth: 'auth-key-1234' },
      });

    expect(res.status).toBe(401);

    const keyRes = await request(app).get('/api/matches/demo/push/vapid-key');
    expect(keyRes.status).toBe(200);
    expect(keyRes.body).toEqual({
      configured: true,
      publicKey: 'BTestPublicKey123456789012345678901234567890',
    });
    expect(JSON.stringify(keyRes.body)).not.toContain('test-private-key-value');
  });

  it('rejects invalid non-HTTPS subscriptions and missing keys with 400', async () => {
    const userId = new mongoose.Types.ObjectId().toString();
    const token = signAuthToken({ sub: userId, role: 'FAN' });
    vi.spyOn(User, 'findById').mockReturnValue({
      select: () => ({ lean: async () => ({ _id: userId, role: 'FAN' }) }),
    } as never);

    const httpEndpoint = await request(app)
      .post('/api/matches/demo/push/subscribe')
      .set('Authorization', `Bearer ${token}`)
      .send({
        endpoint: 'http://insecure.example.com/push',
        keys: { p256dh: 'p256dh-valid-key-123456', auth: 'auth-key-1234' },
      });
    expect(httpEndpoint.status).toBe(400);

    const shortKey = await request(app)
      .post('/api/matches/demo/push/subscribe')
      .set('Authorization', `Bearer ${token}`)
      .send({
        endpoint: 'https://fcm.googleapis.com/fcm/send/sub-1',
        keys: { p256dh: 'short', auth: 'a' },
      });
    expect(shortKey.status).toBe(400);
  });

  it('subscribes (upserting duplicate endpoints) and unsubscribes authenticated FAN users', async () => {
    const userId = new mongoose.Types.ObjectId().toString();
    const token = signAuthToken({ sub: userId, role: 'FAN' });

    vi.spyOn(User, 'findById').mockReturnValue({
      select: () => ({ lean: async () => ({ _id: userId, role: 'FAN' }) }),
    } as never);
    vi.spyOn(Match, 'findOne').mockReturnValue({
      select: () => ({ lean: async () => ({ matchId: 'demo' }) }),
    } as never);

    const upsertSpy = vi.spyOn(PushSubscription, 'findOneAndUpdate').mockReturnValue({
      lean: async () => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/sub-1' }),
    } as never);

    const subPayload = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/sub-1',
      keys: { p256dh: 'p256dh-valid-key-123456', auth: 'auth-key-1234' },
    };

    const res1 = await request(app)
      .post('/api/matches/demo/push/subscribe')
      .set('Authorization', `Bearer ${token}`)
      .send(subPayload);
    expect(res1.status).toBe(201);
    expect(res1.body).toEqual({ subscribed: true, matchId: 'demo' });

    // Duplicate subscription upserts cleanly by unique endpoint
    const res2 = await request(app)
      .post('/api/matches/demo/push/subscribe')
      .set('Authorization', `Bearer ${token}`)
      .send(subPayload);
    expect(res2.status).toBe(201);
    expect(upsertSpy).toHaveBeenCalledTimes(2);
    expect(upsertSpy).toHaveBeenCalledWith(
      {
        endpoint: 'https://fcm.googleapis.com/fcm/send/sub-1',
        userId: new mongoose.Types.ObjectId(userId),
      },
      expect.objectContaining({
        $set: expect.objectContaining({ matchId: 'demo', keys: subPayload.keys }),
      }),
      { upsert: true, returnDocument: 'after' },
    );

    const deleteSpy = vi
      .spyOn(PushSubscription, 'deleteOne')
      .mockResolvedValue({ deletedCount: 1 } as never);

    const unsubRes = await request(app)
      .post('/api/matches/demo/push/unsubscribe')
      .set('Authorization', `Bearer ${token}`)
      .send({ endpoint: subPayload.endpoint });
    expect(unsubRes.status).toBe(200);
    expect(unsubRes.body).toEqual({ unsubscribed: true });
    expect(deleteSpy).toHaveBeenCalledTimes(1);
  });

  it('sends one public wicket notification, suppresses duplicate/replayed seq, ignores non-wickets, and prunes 404/410 subscriptions', async () => {
    const validId = new mongoose.Types.ObjectId();
    const expiredId = new mongoose.Types.ObjectId();

    const nonWicketCount = await notifyWicketSubscribers(
      'demo',
      makeWicketBall(4, false),
      makeScoreboard(4),
      'India vs Australia — Demo T20',
    );
    expect(nonWicketCount).toBe(0);

    vi.spyOn(WicketNotification, 'create')
      .mockResolvedValueOnce({} as never)
      .mockRejectedValueOnce(Object.assign(new Error('E11000 duplicate key'), { code: 11000 }));

    vi.spyOn(PushSubscription, 'find').mockReturnValue({
      select: () => ({
        lean: async () => [
          {
            _id: validId,
            endpoint: 'https://fcm.googleapis.com/fcm/send/valid',
            keys: { p256dh: 'p256dh-valid-key-123456', auth: 'auth-key-1234' },
          },
          {
            _id: expiredId,
            endpoint: 'https://fcm.googleapis.com/fcm/send/expired',
            keys: { p256dh: 'p256dh-expired-key-1234', auth: 'auth-exp-1234' },
          },
        ],
      }),
    } as never);

    const deleteManySpy = vi
      .spyOn(PushSubscription, 'deleteMany')
      .mockResolvedValue({ deletedCount: 1 } as never);

    const mockSender: PushSender = {
      sendNotification: vi
        .fn()
        .mockResolvedValueOnce({ statusCode: 201 })
        .mockRejectedValueOnce(Object.assign(new Error('Gone'), { statusCode: 410 })),
    };

    const wicketBall = makeWicketBall(5, true);
    const scoreboard = makeScoreboard(5);

    const sent = await notifyWicketSubscribers(
      'demo',
      wicketBall,
      scoreboard,
      'India vs Australia — Demo T20',
      { sender: mockSender },
    );

    expect(sent).toBe(1);
    expect(mockSender.sendNotification).toHaveBeenCalledTimes(2);
    expect(deleteManySpy).toHaveBeenCalledWith({ _id: { $in: [expiredId] } });

    const payloadJson = buildPublicWicketNotificationPayload(
      'India vs Australia — Demo T20',
      wicketBall,
      scoreboard,
    );
    expect(payloadJson).toContain('India vs Australia — Demo T20');
    expect(payloadJson).toContain('S. Gill');
    expect(payloadJson).toContain('IND 22/1 (0.5 ov)');
    expect(payloadJson).not.toContain('password');
    expect(payloadJson).not.toContain('ADMIN');
    expect(payloadJson).not.toContain('token');

    // Replayed or concurrent attempt for same (matchId, seq) must send 0 notifications
    const duplicateAttempt = await notifyWicketSubscribers(
      'demo',
      wicketBall,
      scoreboard,
      'India vs Australia — Demo T20',
      { sender: mockSender },
    );
    expect(duplicateAttempt).toBe(0);
    expect(mockSender.sendNotification).toHaveBeenCalledTimes(2);
  });

  it('recordBall commits and broadcasts wicket even if push notification fails', async () => {
    vi.spyOn(commentaryService, 'generateAndPublishCommentary').mockResolvedValue(null);
    vi.spyOn(predictionService, 'scorePredictionsForOver').mockResolvedValue(0);
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const broadcastSpy = vi.spyOn(liveHub, 'broadcastBall').mockImplementation(() => undefined);

    vi.spyOn(mongoose, 'startSession').mockResolvedValue({
      withTransaction: async (fn: () => Promise<void>) => fn(),
      endSession: async () => undefined,
    } as never);
    vi.spyOn(Match, 'findOne').mockReturnValue({
      session: async () => ({
        matchId: 'demo',
        title: 'India vs Australia — Demo T20',
        status: 'LIVE',
        currentInnings: 1,
        lastSeq: 4,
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
            runs: 22,
            wickets: 0,
            legalBalls: 4,
            startedOver: 0,
          },
        ],
      }),
    } as never);
    vi.spyOn(Match, 'findOneAndUpdate').mockResolvedValue({ matchId: 'demo', lastSeq: 5 } as never);
    vi.spyOn(Ball, 'create').mockResolvedValue([makeWicketBall(5, true)] as never);
    vi.spyOn(WicketNotification, 'create').mockRejectedValue(new Error('Push DB down'));

    const res = await recordBall('demo', {
      batter: 'S. Gill',
      bowler: 'M. Starc',
      extraType: 'NONE',
      batterRuns: 0,
      wicket: { isWicket: true, kind: 'BOWLED', playerOut: 'S. Gill' },
      summary: 'BOWLED!',
    });

    await new Promise((r) => setTimeout(r, 20));

    expect(res.ball.seq).toBe(5);
    expect(broadcastSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalled();
  });

  it('enforces rate limiting on subscribeToWicketPush and verifies helper signatures', async () => {
    const userId = new mongoose.Types.ObjectId().toString();
    vi.spyOn(Match, 'findOne').mockReturnValue({
      select: () => ({ lean: async () => ({ matchId: 'demo' }) }),
    } as never);
    vi.spyOn(PushSubscription, 'findOneAndUpdate').mockReturnValue({
      lean: async () => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/sub-1' }),
    } as never);

    const limiter = new (await import('../src/middleware/rateLimit.js')).SlidingWindowRateLimiter({
      windowMs: 60_000,
      maxRequests: 1,
    });

    await subscribeToWicketPush(
      'demo',
      userId,
      {
        endpoint: 'https://fcm.googleapis.com/fcm/send/sub-1',
        keys: { p256dh: 'p256dh-valid-key-123456', auth: 'auth-key-1234' },
      },
      { rateLimiter: limiter, now: 1000 },
    );

    await expect(
      subscribeToWicketPush(
        'demo',
        userId,
        {
          endpoint: 'https://fcm.googleapis.com/fcm/send/sub-1',
          keys: { p256dh: 'p256dh-valid-key-123456', auth: 'auth-key-1234' },
        },
        { rateLimiter: limiter, now: 1500 },
      ),
    ).rejects.toMatchObject({ name: 'PushRateLimitError' });

    vi.spyOn(PushSubscription, 'deleteOne').mockResolvedValue({ deletedCount: 1 } as never);
    const unsub = await unsubscribeFromWicketPush(
      'demo',
      userId,
      'https://fcm.googleapis.com/fcm/send/sub-1',
    );
    expect(unsub).toEqual({ unsubscribed: true });
  });

  it('rejects SSRF, localhost, private/loopback IPv4/IPv6, and credentialed push endpoints on subscribe and unsubscribe', async () => {
    const userId = new mongoose.Types.ObjectId().toString();
    const token = signAuthToken({ sub: userId, role: 'FAN' });
    vi.spyOn(User, 'findById').mockReturnValue({
      select: () => ({ lean: async () => ({ _id: userId, role: 'FAN' }) }),
    } as never);

    const unsafeEndpoints = [
      'https://localhost/push',
      'https://sub.localhost/push',
      'https://127.0.0.1/push',
      'https://169.254.169.254/latest/meta-data',
      'https://10.0.0.1/push',
      'https://172.16.0.1/push',
      'https://192.168.1.1/push',
      'https://[::1]/push',
      'https://[fc00::1]/push',
      'https://[fe80::1]/push',
      'https://[::ffff:127.0.0.1]/push',
      'https://user:pass@example.com/push',
      'https://redis.internal/push',
      'https://device.local/push',
    ];

    for (const endpoint of unsafeEndpoints) {
      const subRes = await request(app)
        .post('/api/matches/demo/push/subscribe')
        .set('Authorization', `Bearer ${token}`)
        .send({
          endpoint,
          keys: { p256dh: 'p256dh-valid-key-123456', auth: 'auth-key-1234' },
        });
      expect(subRes.status, `subscribe should reject ${endpoint}`).toBe(400);

      const unsubRes = await request(app)
        .post('/api/matches/demo/push/unsubscribe')
        .set('Authorization', `Bearer ${token}`)
        .send({ endpoint });
      expect(unsubRes.status, `unsubscribe should reject ${endpoint}`).toBe(400);
    }
  });

  it('prevents User B from unsubscribing User A subscription', async () => {
    const userBId = new mongoose.Types.ObjectId().toString();
    const tokenB = signAuthToken({ sub: userBId, role: 'FAN' });

    const deleteSpy = vi
      .spyOn(PushSubscription, 'deleteOne')
      .mockResolvedValue({ deletedCount: 0 } as never);

    const res = await request(app)
      .post('/api/matches/demo/push/unsubscribe')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({ endpoint: 'https://fcm.googleapis.com/fcm/send/user-a-sub' });

    expect(res.status).toBe(200);
    expect(res.body).toEqual({ unsubscribed: false });
    expect(deleteSpy).toHaveBeenCalledWith({
      matchId: 'demo',
      userId: new mongoose.Types.ObjectId(userBId),
      endpoint: 'https://fcm.googleapis.com/fcm/send/user-a-sub',
    });
  });

  it('ensures two concurrent notifyWicketSubscribers calls for the same (matchId, seq) deliver only once', async () => {
    let created = false;
    vi.spyOn(WicketNotification, 'create').mockImplementation(async () => {
      if (created) {
        throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
      }
      created = true;
      return {} as never;
    });

    vi.spyOn(PushSubscription, 'find').mockReturnValue({
      select: () => ({
        lean: async () => [
          {
            _id: new mongoose.Types.ObjectId(),
            endpoint: 'https://fcm.googleapis.com/fcm/send/sub-1',
            keys: { p256dh: 'p256dh-valid-key-123456', auth: 'auth-key-1234' },
          },
        ],
      }),
    } as never);

    const mockSender: PushSender = {
      sendNotification: vi.fn().mockResolvedValue({ statusCode: 201 }),
    };

    const wicketBall = makeWicketBall(9, true);
    const scoreboard = makeScoreboard(9);

    const results = await Promise.all([
      notifyWicketSubscribers('demo', wicketBall, scoreboard, 'India vs Australia', {
        sender: mockSender,
      }),
      notifyWicketSubscribers('demo', wicketBall, scoreboard, 'India vs Australia', {
        sender: mockSender,
      }),
    ]);

    expect(results.sort()).toEqual([0, 1]);
    expect(mockSender.sendNotification).toHaveBeenCalledTimes(1);
  });

  it('retains subscription and continues delivering to other subscribers when one returns HTTP 500', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(WicketNotification, 'create').mockResolvedValueOnce({} as never);

    const sub1Id = new mongoose.Types.ObjectId();
    const sub2Id = new mongoose.Types.ObjectId();

    vi.spyOn(PushSubscription, 'find').mockReturnValue({
      select: () => ({
        lean: async () => [
          {
            _id: sub1Id,
            endpoint: 'https://fcm.googleapis.com/fcm/send/failing-500',
            keys: { p256dh: 'p256dh-valid-key-123456', auth: 'auth-key-1234' },
          },
          {
            _id: sub2Id,
            endpoint: 'https://fcm.googleapis.com/fcm/send/healthy-sub',
            keys: { p256dh: 'p256dh-valid-key-654321', auth: 'auth-key-5678' },
          },
        ],
      }),
    } as never);

    const deleteManySpy = vi.spyOn(PushSubscription, 'deleteMany');
    const mockSender: PushSender = {
      sendNotification: vi
        .fn()
        .mockRejectedValueOnce(Object.assign(new Error('Upstream 500'), { statusCode: 500 }))
        .mockResolvedValueOnce({ statusCode: 201 }),
    };

    const sent = await notifyWicketSubscribers(
      'demo',
      makeWicketBall(10, true),
      makeScoreboard(10),
      'India vs Australia',
      { sender: mockSender },
    );

    expect(sent).toBe(1);
    expect(mockSender.sendNotification).toHaveBeenCalledTimes(2);
    expect(deleteManySpy).not.toHaveBeenCalled();
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it('accepts allowed FCM, Mozilla, and Apple Web Push provider hostnames and rejects arbitrary/lookalike domains', async () => {
    const userId = new mongoose.Types.ObjectId().toString();
    const token = signAuthToken({ sub: userId, role: 'FAN' });

    vi.spyOn(User, 'findById').mockReturnValue({
      select: () => ({ lean: async () => ({ _id: userId, role: 'FAN' }) }),
    } as never);
    vi.spyOn(Match, 'findOne').mockReturnValue({
      select: () => ({ lean: async () => ({ matchId: 'demo' }) }),
    } as never);
    vi.spyOn(PushSubscription, 'findOneAndUpdate').mockReturnValue({
      lean: async () => ({ endpoint: 'https://fcm.googleapis.com/fcm/send/sub-1' }),
    } as never);

    const allowedEndpoints = [
      'https://fcm.googleapis.com/fcm/send/sub-1',
      'https://android.googleapis.com/gcm/send/sub-2',
      'https://updates.push.services.mozilla.com/wpush/v2/sub-3',
      'https://web.push.apple.com/QBq123',
      'https://us-east.push.apple.com/QBq456',
    ];

    for (const endpoint of allowedEndpoints) {
      const res = await request(app)
        .post('/api/matches/demo/push/subscribe')
        .set('Authorization', `Bearer ${token}`)
        .send({
          endpoint,
          keys: { p256dh: 'p256dh-valid-key-123456', auth: 'auth-key-1234' },
        });
      expect(res.status, `should allow ${endpoint}`).toBe(201);
    }

    const rejectedEndpoints = [
      'https://example.com/push',
      'https://webhook.site/12345',
      'https://attacker.org/fcm/send/sub-1',
      'https://fcm.googleapis.com.evil.com/fcm/send/sub-1',
      'https://evilfcm.googleapis.com/fcm/send/sub-1',
      'https://evil-push.services.mozilla.com/wpush/v2/sub',
      'https://notpush.apple.com/QBq123',
      'https://push.apple.com.attacker.io/QBq123',
    ];

    for (const endpoint of rejectedEndpoints) {
      const subRes = await request(app)
        .post('/api/matches/demo/push/subscribe')
        .set('Authorization', `Bearer ${token}`)
        .send({
          endpoint,
          keys: { p256dh: 'p256dh-valid-key-123456', auth: 'auth-key-1234' },
        });
      expect(subRes.status, `subscribe should reject ${endpoint}`).toBe(400);

      const unsubRes = await request(app)
        .post('/api/matches/demo/push/unsubscribe')
        .set('Authorization', `Bearer ${token}`)
        .send({ endpoint });
      expect(unsubRes.status, `unsubscribe should reject ${endpoint}`).toBe(400);
    }
  });

  it('rejects claiming an existing endpoint owned by User A and allows same-user updates', async () => {
    const userAId = new mongoose.Types.ObjectId().toString();
    const userBId = new mongoose.Types.ObjectId().toString();
    const tokenA = signAuthToken({ sub: userAId, role: 'FAN' });
    const tokenB = signAuthToken({ sub: userBId, role: 'FAN' });

    vi.spyOn(User, 'findById').mockImplementation((id: unknown) => ({
      select: () => ({ lean: async () => ({ _id: String(id), role: 'FAN' }) }),
    }) as never);
    vi.spyOn(Match, 'findOne').mockReturnValue({
      select: () => ({ lean: async () => ({ matchId: 'demo' }) }),
    } as never);

    const sharedEndpoint = 'https://fcm.googleapis.com/fcm/send/owned-by-user-a';

    vi.spyOn(PushSubscription, 'findOneAndUpdate').mockImplementation((filter: unknown) => {
      const f = filter as { userId?: mongoose.Types.ObjectId };
      if (f.userId?.toString() === userBId) {
        return {
          lean: async () => {
            throw Object.assign(new Error('E11000 duplicate key error'), { code: 11000 });
          },
        } as never;
      }
      return { lean: async () => ({ endpoint: sharedEndpoint }) } as never;
    });

    // User A can update their own subscription
    const resA = await request(app)
      .post('/api/matches/demo/push/subscribe')
      .set('Authorization', `Bearer ${tokenA}`)
      .send({
        endpoint: sharedEndpoint,
        keys: { p256dh: 'p256dh-updated-key-1234', auth: 'auth-new-1234' },
      });
    expect(resA.status).toBe(201);

    // User B cannot claim User A's existing endpoint
    const resB = await request(app)
      .post('/api/matches/demo/push/subscribe')
      .set('Authorization', `Bearer ${tokenB}`)
      .send({
        endpoint: sharedEndpoint,
        keys: { p256dh: 'p256dh-attacker-key-12', auth: 'auth-att-1234' },
      });
    expect(resB.status).toBe(409);
    expect(resB.body.error).toContain('already registered');
  });

  it('skips unsafe or non-allowlisted endpoints before sending notifications', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.spyOn(WicketNotification, 'create').mockResolvedValueOnce({} as never);

    vi.spyOn(PushSubscription, 'find').mockReturnValue({
      select: () => ({
        lean: async () => [
          {
            _id: new mongoose.Types.ObjectId(),
            endpoint: 'https://evil.example.com/ssrf',
            keys: { p256dh: 'p256dh-valid-key-123456', auth: 'auth-key-1234' },
          },
          {
            _id: new mongoose.Types.ObjectId(),
            endpoint: 'https://fcm.googleapis.com/fcm/send/safe-sub',
            keys: { p256dh: 'p256dh-valid-key-123456', auth: 'auth-key-1234' },
          },
        ],
      }),
    } as never);

    const mockSender: PushSender = {
      sendNotification: vi.fn().mockResolvedValue({ statusCode: 201 }),
    };

    const sent = await notifyWicketSubscribers(
      'demo',
      makeWicketBall(11, true),
      makeScoreboard(11),
      'India vs Australia',
      { sender: mockSender },
    );

    expect(sent).toBe(1);
    expect(mockSender.sendNotification).toHaveBeenCalledTimes(1);
    expect(mockSender.sendNotification).toHaveBeenCalledWith(
      expect.objectContaining({ endpoint: 'https://fcm.googleapis.com/fcm/send/safe-sub' }),
      expect.any(String),
      expect.any(Object),
    );
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it('imports web-push using ESM named export sendNotification rather than a default export', async () => {
    const webPushModule = await import('web-push');
    expect(typeof webPushModule.sendNotification).toBe('function');
  });
});
