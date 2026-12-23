import http from 'node:http';
import mongoose from 'mongoose';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { WebSocket } from 'ws';
import { createApp } from '../src/app.js';
import { env } from '../src/config/env.js';
import { Ball } from '../src/models/Ball.js';
import { Match } from '../src/models/Match.js';
import * as matchService from '../src/services/matchService.js';
import * as commentaryService from '../src/services/commentaryService.js';
import { signAuthToken } from '../src/utils/auth.js';
import { LiveHub, liveHub, type LiveBallEvent } from '../src/websocket/liveHub.js';

interface TestMessage {
  type: string;
  seq?: number;
  error?: string;
  ball?: { seq: number; summary: string };
}

function makeBall(seq: number) {
  return {
    matchId: 'demo',
    seq,
    innings: 1 as const,
    over: 0,
    ballNumber: seq,
    overLabel: `0.${seq}`,
    batter: 'V. Kohli',
    bowler: 'M. Starc',
    runs: { batter: 1, wide: 0, noBall: 0, bye: 0, legBye: 0, total: 1 },
    extraType: 'NONE' as const,
    isLegal: true,
    wicket: { isWicket: false },
    summary: `Ball ${seq}`,
    timestamp: new Date(),
  };
}

function waitForClose(ws: WebSocket): Promise<{ code: number; reason: string; messages: TestMessage[] }> {
  return new Promise((resolve) => {
    const messages: TestMessage[] = [];
    ws.on('message', (data) => {
      messages.push(JSON.parse(data.toString()) as TestMessage);
    });
    ws.on('close', (code, reasonBuf) => {
      resolve({ code, reason: reasonBuf.toString(), messages });
    });
  });
}

function connectAndCollect(
  url: string,
  expectedCount: number,
  headers?: Record<string, string>,
): Promise<{ ws: WebSocket; messages: TestMessage[] }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, headers ? { headers } : undefined);
    const messages: TestMessage[] = [];
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for ${expectedCount} WS messages (got ${messages.length})`));
    }, 3000);

    ws.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });

    ws.on('message', (data) => {
      messages.push(JSON.parse(data.toString()) as TestMessage);
      if (messages.length >= expectedCount) {
        clearTimeout(timer);
        resolve({ ws, messages });
      }
    });

    if (expectedCount === 0) {
      ws.on('open', () => {
        clearTimeout(timer);
        resolve({ ws, messages });
      });
    }
  });
}

describe('WebSocket LiveHub (/ws)', () => {
  let server: http.Server;
  let baseUrl: string;
  let hub: LiveHub;
  let storedBalls: ReturnType<typeof makeBall>[];

  beforeAll(() => {
    env.JWT_SECRET = 'test-only-super-secret-jwt-key-32-chars';
  });

  beforeEach(async () => {
    vi.restoreAllMocks();
    vi.spyOn(commentaryService, 'generateAndPublishCommentary').mockResolvedValue(null);
    storedBalls = [makeBall(1), makeBall(2), makeBall(3)];

    vi.spyOn(Match, 'findOne').mockImplementation(((query: { matchId: string }) => ({
      select: () => ({
        lean: async () => (query.matchId === 'demo' ? { matchId: 'demo' } : null),
      }),
      session: async () =>
        query.matchId === 'demo'
          ? {
              matchId: 'demo',
              status: 'LIVE',
              currentInnings: 1,
              lastSeq: storedBalls.length,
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
                  runs: storedBalls.length,
                  wickets: 0,
                  legalBalls: storedBalls.length,
                },
              ],
            }
          : null,
    })) as never);

    vi.spyOn(Ball, 'find').mockImplementation(((query: {
      matchId: string;
      seq?: { $gt: number };
    }) => {
      const gt = query.seq?.$gt ?? 0;
      const filtered = storedBalls
        .filter((b) => b.matchId === query.matchId && b.seq > gt)
        .sort((a, b) => a.seq - b.seq);
      return {
        sort: () => ({
          limit: (n: number) => ({
            lean: async () => filtered.slice(0, n),
          }),
        }),
      };
    }) as never);

    hub = new LiveHub();
    server = http.createServer(createApp());
    hub.attach(server);

    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to resolve ephemeral test port');
    }
    baseUrl = `ws://127.0.0.1:${addr.port}/ws`;
  });

  afterEach(async () => {
    await hub.close();
    await new Promise<void>((resolve) => {
      server.close(() => resolve());
    });
  });

  it('allows public spectator connection without JWT and replays balls in ascending order', async () => {
    const { ws, messages } = await connectAndCollect(`${baseUrl}?matchId=demo&since=0`, 3);

    expect(messages.map((m) => m.seq)).toEqual([1, 2, 3]);
    expect(messages.every((m) => m.type === 'ball')).toBe(true);
    expect(hub.getClientCount('demo')).toBe(1);

    ws.close();
    await new Promise((r) => setTimeout(r, 30));
    expect(hub.getClientCount('demo')).toBe(0);
  });

  it('replays only missed balls when since=1', async () => {
    const { ws, messages } = await connectAndCollect(`${baseUrl}?matchId=demo&since=1`, 2);
    expect(messages.map((m) => m.seq)).toEqual([2, 3]);
    ws.close();
  });

  it('rejects missing/unknown matchId and invalid since with close code 1008', async () => {
    const missingMatch = await waitForClose(new WebSocket(`${baseUrl}?since=0`));
    expect(missingMatch.code).toBe(1008);
    expect(missingMatch.messages[0]?.type).toBe('error');

    const unknownMatch = await waitForClose(new WebSocket(`${baseUrl}?matchId=unknown&since=0`));
    expect(unknownMatch.code).toBe(1008);
    expect(unknownMatch.messages[0]?.error).toContain('Match not found');

    const badSince = await waitForClose(new WebSocket(`${baseUrl}?matchId=demo&since=-5`));
    expect(badSince.code).toBe(1008);
    expect(badSince.messages[0]?.error).toContain('Invalid since');
  });

  it('rejects invalid supplied JWT and accepts valid JWT', async () => {
    const badJwt = await waitForClose(
      new WebSocket(`${baseUrl}?matchId=demo&since=0`, {
        headers: { Authorization: 'Bearer invalid.jwt.token' },
      }),
    );
    expect(badJwt.code).toBe(1008);
    expect(badJwt.messages[0]?.error).toContain('Invalid or expired token');

    const validToken = signAuthToken({ sub: 'fan-1', role: 'FAN' });
    const { ws, messages } = await connectAndCollect(`${baseUrl}?matchId=demo&since=2`, 1, {
      Authorization: `Bearer ${validToken}`,
    });
    expect(messages.map((m) => m.seq)).toEqual([3]);
    ws.close();
  });

  it('rejects write attempts over WebSocket as read-only', async () => {
    const { ws } = await connectAndCollect(`${baseUrl}?matchId=demo&since=3`, 0);

    const errorPromise = new Promise<TestMessage>((resolve) => {
      ws.once('message', (data) => resolve(JSON.parse(data.toString()) as TestMessage));
    });
    ws.send(JSON.stringify({ action: 'createBall', runs: 6 }));

    const reply = await errorPromise;
    expect(reply).toEqual({ type: 'error', error: 'WebSocket connection is read-only' });
    ws.close();
  });

  it('buffers live events during DB replay, deduplicates, and transitions to live without gaps', async () => {
    let releaseReplay!: () => void;
    const replayGate = new Promise<void>((resolve) => {
      releaseReplay = resolve;
    });

    vi.spyOn(matchService, 'getMatchBalls').mockImplementationOnce(async () => {
      await replayGate;
      return [makeBall(2), makeBall(3)];
    });

    const received: TestMessage[] = [];
    const ws = new WebSocket(`${baseUrl}?matchId=demo&since=1`);
    await new Promise<void>((resolve) => ws.once('open', () => resolve()));

    ws.on('message', (data) => {
      received.push(JSON.parse(data.toString()) as TestMessage);
    });

    // Wait briefly so handleConnection is inside getMatchBalls replay
    await new Promise((r) => setTimeout(r, 40));

    // Broadcast a duplicate (seq=3) and a new live ball (seq=4) DURING replay
    hub.broadcastBall('demo', { type: 'ball', seq: 3, matchId: 'demo', ball: makeBall(3) });
    hub.broadcastBall('demo', { type: 'ball', seq: 4, matchId: 'demo', ball: makeBall(4) });

    // Release replay and wait for drain + live transition
    releaseReplay();
    await new Promise((r) => setTimeout(r, 60));

    // Broadcast another duplicate (seq=4) and next live ball (seq=5) in live mode
    hub.broadcastBall('demo', { type: 'ball', seq: 4, matchId: 'demo', ball: makeBall(4) });
    hub.broadcastBall('demo', { type: 'ball', seq: 5, matchId: 'demo', ball: makeBall(5) });

    await new Promise((r) => setTimeout(r, 60));

    expect(received.map((m) => m.seq)).toEqual([2, 3, 4, 5]);
    ws.close();
  });

  it('broadcasts via liveHub only after recordBall transaction commits and never on failure', async () => {
    const broadcastSpy = vi.spyOn(liveHub, 'broadcastBall');

    vi.spyOn(mongoose, 'startSession').mockImplementation((async () => ({
      withTransaction: async (fn: () => Promise<void>) => {
        await fn();
      },
      endSession: async () => undefined,
    })) as never);

    vi.spyOn(Match, 'findOneAndUpdate').mockResolvedValueOnce({
      matchId: 'demo',
      lastSeq: 4,
    } as never);
    vi.spyOn(Ball, 'create').mockResolvedValueOnce([makeBall(4)] as never);

    await matchService.recordBall('demo', {
      batter: 'V. Kohli',
      bowler: 'M. Starc',
      extraType: 'NONE',
      batterRuns: 1,
      summary: 'Ball 4',
    });

    expect(broadcastSpy).toHaveBeenCalledTimes(1);
    const eventArg = broadcastSpy.mock.calls[0]?.[1] as LiveBallEvent;
    expect(eventArg.type).toBe('ball');
    expect(eventArg.seq).toBe(4);

    // Now simulate a transaction failure
    vi.spyOn(Match, 'findOneAndUpdate').mockResolvedValueOnce({
      matchId: 'demo',
      lastSeq: 5,
    } as never);
    vi.spyOn(Ball, 'create').mockRejectedValueOnce(new Error('DB write failed'));

    await expect(
      matchService.recordBall('demo', {
        batter: 'V. Kohli',
        bowler: 'M. Starc',
        extraType: 'NONE',
        batterRuns: 1,
        summary: 'Ball 5',
      }),
    ).rejects.toThrow('DB write failed');

    expect(broadcastSpy).toHaveBeenCalledTimes(1);
  });

  it('holds live seq=11 when seq=10 is missing and delivers 10 then 11 when 10 arrives', async () => {
    storedBalls = Array.from({ length: 9 }, (_, i) => makeBall(i + 1));
    const { ws, messages } = await connectAndCollect(`${baseUrl}?matchId=demo&since=8`, 1);
    expect(messages.map((m) => m.seq)).toEqual([9]);

    // Broadcast seq=11 before seq=10
    hub.broadcastBall('demo', { type: 'ball', seq: 11, matchId: 'demo', ball: makeBall(11) });
    await new Promise((r) => setTimeout(r, 10));
    // seq=11 should be held back, not sent yet
    expect(messages.map((m) => m.seq)).toEqual([9]);

    // Now seq=10 arrives via live broadcast before recovery timer fires
    hub.broadcastBall('demo', { type: 'ball', seq: 10, matchId: 'demo', ball: makeBall(10) });
    await new Promise((r) => setTimeout(r, 30));

    expect(messages.map((m) => m.seq)).toEqual([9, 10, 11]);
    ws.close();
  });

  it('recovers missing seq=10 from MongoDB and then delivers buffered seq=11', async () => {
    storedBalls = Array.from({ length: 9 }, (_, i) => makeBall(i + 1));
    const { ws, messages } = await connectAndCollect(`${baseUrl}?matchId=demo&since=8`, 1);
    expect(messages.map((m) => m.seq)).toEqual([9]);

    // Persist seq=10 in DB without broadcasting it, then broadcast only seq=11
    storedBalls.push(makeBall(10));
    storedBalls.push(makeBall(11));
    hub.broadcastBall('demo', { type: 'ball', seq: 11, matchId: 'demo', ball: makeBall(11) });

    // Wait for gap recovery timer (25ms) + async fetch
    await new Promise((r) => setTimeout(r, 80));

    expect(messages.map((m) => m.seq)).toEqual([9, 10, 11]);
    ws.close();
  });

  it('handles out-of-order events during replay-to-live transition', async () => {
    let releaseReplay!: () => void;
    const replayGate = new Promise<void>((resolve) => {
      releaseReplay = resolve;
    });

    vi.spyOn(matchService, 'getMatchBalls').mockImplementationOnce(async () => {
      await replayGate;
      return [makeBall(2), makeBall(3)];
    });

    const received: TestMessage[] = [];
    const ws = new WebSocket(`${baseUrl}?matchId=demo&since=1`);
    await new Promise<void>((resolve) => ws.once('open', () => resolve()));
    ws.on('message', (data) => {
      received.push(JSON.parse(data.toString()) as TestMessage);
    });

    await new Promise((r) => setTimeout(r, 30));
    // seq=5 arrives during replay (skipping seq=4)
    hub.broadcastBall('demo', { type: 'ball', seq: 5, matchId: 'demo', ball: makeBall(5) });

    releaseReplay();
    await new Promise((r) => setTimeout(r, 20));

    // Now seq=4 arrives in live mode
    hub.broadcastBall('demo', { type: 'ball', seq: 4, matchId: 'demo', ball: makeBall(4) });
    await new Promise((r) => setTimeout(r, 40));

    expect(received.map((m) => m.seq)).toEqual([2, 3, 4, 5]);
    ws.close();
  });

  it('replays more than 200 balls across multiple batches in ascending order', async () => {
    storedBalls = Array.from({ length: 205 }, (_, i) => makeBall(i + 1));
    const { ws, messages } = await connectAndCollect(`${baseUrl}?matchId=demo&since=0`, 205);

    expect(messages).toHaveLength(205);
    expect(messages[0]?.seq).toBe(1);
    expect(messages[199]?.seq).toBe(200);
    expect(messages[204]?.seq).toBe(205);
    ws.close();
  });

  it('evicts overflowing buffer client without blocking healthy clients', async () => {
    let releaseReplay!: () => void;
    const replayGate = new Promise<void>((resolve) => {
      releaseReplay = resolve;
    });

    // Healthy client connects first and finishes replay immediately
    const healthy = await connectAndCollect(`${baseUrl}?matchId=demo&since=3`, 0);

    // Slow/stalled client connects while replay is gated
    vi.spyOn(matchService, 'getMatchBalls').mockImplementationOnce(async () => {
      await replayGate;
      return [];
    });
    const stalledWs = new WebSocket(`${baseUrl}?matchId=demo&since=3`);
    const stalledClosed = waitForClose(stalledWs);
    await new Promise<void>((resolve) => stalledWs.once('open', () => resolve()));

    // Overflow stalled client's 250-item buffer (healthy client receives all 251)
    for (let seq = 4; seq <= 254; seq++) {
      hub.broadcastBall('demo', { type: 'ball', seq, matchId: 'demo', ball: makeBall(seq) });
    }

    const closedResult = await stalledClosed;
    expect(closedResult.code).toBe(1008);
    expect(closedResult.messages.some((m) => m.error === 'Client buffer overflow')).toBe(true);

    // Healthy client received all 251 live balls without being blocked
    await new Promise((r) => setTimeout(r, 40));
    expect(healthy.messages).toHaveLength(251);
    expect(healthy.messages[250]?.seq).toBe(254);

    releaseReplay();
    healthy.ws.close();
  });

  it('cancels pending gap recovery when client disconnects', async () => {
    storedBalls = [makeBall(1), makeBall(2)];
    const { ws } = await connectAndCollect(`${baseUrl}?matchId=demo&since=0`, 2);
    const getBallsSpy = vi.spyOn(matchService, 'getMatchBalls');
    getBallsSpy.mockClear();

    // Trigger a gap (seq=4 while seq=3 is missing), then disconnect immediately
    hub.broadcastBall('demo', { type: 'ball', seq: 4, matchId: 'demo', ball: makeBall(4) });
    ws.close();

    // Wait past the 25ms gap recovery delay
    await new Promise((r) => setTimeout(r, 80));

    expect(getBallsSpy).not.toHaveBeenCalled();
    expect(hub.getClientCount('demo')).toBe(0);
  });

  it('delivers the same sequence in order to multiple connected clients', async () => {
    const c1 = await connectAndCollect(`${baseUrl}?matchId=demo&since=3`, 0);
    const c2 = await connectAndCollect(`${baseUrl}?matchId=demo&since=3`, 0);

    hub.broadcastBall('demo', { type: 'ball', seq: 5, matchId: 'demo', ball: makeBall(5) });
    hub.broadcastBall('demo', { type: 'ball', seq: 4, matchId: 'demo', ball: makeBall(4) });

    await new Promise((r) => setTimeout(r, 50));

    expect(c1.messages.map((m) => m.seq)).toEqual([4, 5]);
    expect(c2.messages.map((m) => m.seq)).toEqual([4, 5]);

    c1.ws.close();
    c2.ws.close();
  });

  it('retries after a transient DB recovery error and delivers missing + pending live events in order', async () => {
    storedBalls = [makeBall(1), makeBall(2)];
    const { ws, messages } = await connectAndCollect(`${baseUrl}?matchId=demo&since=0`, 2);

    const getBallsSpy = vi.spyOn(matchService, 'getMatchBalls');
    getBallsSpy
      .mockRejectedValueOnce(new Error('Transient Mongo timeout'))
      .mockResolvedValueOnce([makeBall(3)]);

    // Broadcast seq=4 while seq=3 is missing
    hub.broadcastBall('demo', { type: 'ball', seq: 4, matchId: 'demo', ball: makeBall(4) });

    // Wait for first failed recovery (25ms) + second successful retry (25ms)
    await new Promise((r) => setTimeout(r, 120));

    expect(getBallsSpy).toHaveBeenCalledTimes(2);
    expect(messages.map((m) => m.seq)).toEqual([1, 2, 3, 4]);
    expect(hub.getClientCount('demo')).toBe(1);
    ws.close();
  });

  it('closes with 1011 after exhausting bounded retries on repeated DB failures', async () => {
    storedBalls = [makeBall(1), makeBall(2)];
    const { ws } = await connectAndCollect(`${baseUrl}?matchId=demo&since=0`, 2);
    const closedPromise = waitForClose(ws);

    vi.spyOn(matchService, 'getMatchBalls').mockRejectedValue(new Error('Persistent DB outage'));

    hub.broadcastBall('demo', { type: 'ball', seq: 4, matchId: 'demo', ball: makeBall(4) });

    const closed = await closedPromise;
    expect(closed.code).toBe(1011);
    expect(closed.messages.some((m) => m.error === 'Sequence recovery failed')).toBe(true);
    expect(hub.getClientCount('demo')).toBe(0);
  });

  it('closes with 1008 after bounded retries when missing sequence never appears in DB', async () => {
    storedBalls = [makeBall(1), makeBall(2)];
    const { ws } = await connectAndCollect(`${baseUrl}?matchId=demo&since=0`, 2);
    const closedPromise = waitForClose(ws);

    vi.spyOn(matchService, 'getMatchBalls').mockResolvedValue([]);

    hub.broadcastBall('demo', { type: 'ball', seq: 4, matchId: 'demo', ball: makeBall(4) });

    const closed = await closedPromise;
    expect(closed.code).toBe(1008);
    expect(closed.messages.some((m) => m.error === 'Unrecoverable sequence gap')).toBe(true);
    expect(hub.getClientCount('demo')).toBe(0);
  });

  it('does not skip an internal sequence gap across a 200-item batch boundary', async () => {
    storedBalls = [makeBall(1)];
    const { ws, messages } = await connectAndCollect(`${baseUrl}?matchId=demo&since=0`, 1);

    // Simulate a 200-item batch starting at seq=2..202 where seq=5 is missing
    const batchWithGap: ReturnType<typeof makeBall>[] = [];
    for (let seq = 2; seq <= 202; seq++) {
      if (seq !== 5) {
        batchWithGap.push(makeBall(seq));
      }
      if (batchWithGap.length === 200) {
        break;
      }
    }

    const getBallsSpy = vi.spyOn(matchService, 'getMatchBalls');
    getBallsSpy
      .mockResolvedValueOnce(batchWithGap)
      .mockResolvedValueOnce([makeBall(5)]);

    // Trigger recovery with seq=203
    hub.broadcastBall('demo', { type: 'ball', seq: 203, matchId: 'demo', ball: makeBall(203) });

    await new Promise((r) => setTimeout(r, 120));

    // Second recovery call must query since=4 (the last contiguous delivered seq), not 201
    expect(getBallsSpy).toHaveBeenNthCalledWith(1, 'demo', 1, 200);
    expect(getBallsSpy).toHaveBeenNthCalledWith(2, 'demo', 4, 200);
    expect(messages[0]?.seq).toBe(1);
    expect(messages[3]?.seq).toBe(4);
    expect(messages[4]?.seq).toBe(5);
    expect(messages[messages.length - 1]?.seq).toBe(203);
    ws.close();
  });

  it('cancels retry timer and prevents later DB queries when disconnecting between retries', async () => {
    storedBalls = [makeBall(1), makeBall(2)];
    const { ws } = await connectAndCollect(`${baseUrl}?matchId=demo&since=0`, 2);

    let markAttempted!: () => void;
    const firstAttemptDone = new Promise<void>((resolve) => {
      markAttempted = resolve;
    });

    const getBallsSpy = vi.spyOn(matchService, 'getMatchBalls');
    getBallsSpy.mockImplementationOnce(async () => {
      markAttempted();
      throw new Error('Transient failure');
    });

    hub.broadcastBall('demo', { type: 'ball', seq: 4, matchId: 'demo', ball: makeBall(4) });

    // Disconnect immediately once the first recovery attempt executes
    await firstAttemptDone;
    ws.close();

    await new Promise((r) => setTimeout(r, 80));
    expect(getBallsSpy).toHaveBeenCalledTimes(1);
    expect(hub.getClientCount('demo')).toBe(0);
  });

  it('pings responsive clients, terminates unresponsive clients, and clears heartbeat on close', async () => {
    const heartbeatHub = new LiveHub({ heartbeatIntervalMs: 30 });
    const heartbeatServer = http.createServer(createApp());
    heartbeatHub.attach(heartbeatServer);
    await new Promise<void>((resolve) => heartbeatServer.listen(0, '127.0.0.1', () => resolve()));

    const addr = heartbeatServer.address();
    if (!addr || typeof addr === 'string') {
      throw new Error('Failed to bind heartbeat test server');
    }
    const wsUrl = `ws://127.0.0.1:${addr.port}/ws?matchId=demo&since=0`;

    // Healthy client responds to ping with automatic pong
    const healthyWs = new WebSocket(wsUrl);
    let healthyPings = 0;
    healthyWs.on('ping', () => {
      healthyPings += 1;
    });
    await new Promise<void>((resolve) => healthyWs.once('open', () => resolve()));

    // Unresponsive client suppresses pong
    const staleWs = new WebSocket(wsUrl);
    staleWs.pong = () => undefined;
    await new Promise<void>((resolve) => staleWs.once('open', () => resolve()));

    await new Promise((r) => setTimeout(r, 120));

    expect(healthyPings).toBeGreaterThanOrEqual(1);
    expect(healthyWs.readyState).toBe(WebSocket.OPEN);
    expect(staleWs.readyState).not.toBe(WebSocket.OPEN);
    expect(heartbeatHub.getClientCount('demo')).toBe(1);

    const clearSpy = vi.spyOn(globalThis, 'clearInterval');
    healthyWs.close();
    await heartbeatHub.close();
    expect(clearSpy).toHaveBeenCalled();

    await new Promise<void>((resolve) => heartbeatServer.close(() => resolve()));
  });
});
