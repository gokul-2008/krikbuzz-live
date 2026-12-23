import type http from 'node:http';
import { WebSocket, WebSocketServer } from 'ws';
import type { PublicChatMessage } from '../services/chatService.js';
import type { PublicCommentary } from '../services/commentaryService.js';
import {
  ensureMatchExists,
  getMatchBalls,
  MatchNotFoundError,
  type PublicBall,
} from '../services/matchService.js';
import type { ScoreboardSummary } from '../services/scoringService.js';
import { verifyAuthToken } from '../utils/auth.js';

const REPLAY_BATCH_SIZE = 200;
const MAX_CLIENT_BUFFER = 250;
const MAX_SOCKET_BUFFERED_BYTES = 1024 * 1024; // 1 MB
const DEFAULT_GAP_RECOVERY_DELAY_MS = 25;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 15_000;
const MAX_RECOVERY_ATTEMPTS_PER_SEQ = 3;

export interface LiveBallEvent {
  type: 'ball';
  seq: number;
  matchId: string;
  ball: PublicBall;
  scoreboard?: ScoreboardSummary;
}

export interface LiveCommentaryEvent {
  type: 'commentary';
  seq: number;
  matchId: string;
  commentary: PublicCommentary;
}

export interface LiveChatEvent {
  type: 'chat';
  matchId: string;
  message: PublicChatMessage;
}

export type LiveNonBallEvent = LiveCommentaryEvent | LiveChatEvent;

export interface LiveHubOptions {
  gapRecoveryDelayMs?: number;
  heartbeatIntervalMs?: number;
}

interface HubClient {
  ws: WebSocket;
  matchId: string;
  state: 'buffering' | 'live';
  lastSentSeq: number;
  buffer: LiveBallEvent[];
  pendingHoldback: Map<number, LiveBallEvent>;
  recovering: boolean;
  recoveryTimer: NodeJS.Timeout | null;
  recoveryAttemptsForSeq: Map<number, number>;
  lastRecoveryFailureKind: 'db_error' | 'missing_seq' | null;
  isAlive: boolean;
  closed: boolean;
}

function sendJson(ws: WebSocket, payload: unknown): boolean {
  if (ws.readyState !== WebSocket.OPEN) {
    return false;
  }
  try {
    ws.send(JSON.stringify(payload));
    return true;
  } catch {
    return false;
  }
}

function closeWithError(ws: WebSocket, code: number, reason: string): void {
  sendJson(ws, { type: 'error', error: reason });
  if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
    ws.close(code, reason.slice(0, 120));
  }
}

export class LiveHub {
  private wss: WebSocketServer | null = null;
  private attachedServer: http.Server | null = null;
  private readonly clientsByMatch = new Map<string, Set<HubClient>>();
  private readonly gapRecoveryDelayMs: number;
  private readonly heartbeatIntervalMs: number;
  private heartbeatTimer: NodeJS.Timeout | null = null;
  private readonly serverCloseHandler = () => {
    void this.close();
  };

  constructor(options: LiveHubOptions = {}) {
    this.gapRecoveryDelayMs = options.gapRecoveryDelayMs ?? DEFAULT_GAP_RECOVERY_DELAY_MS;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
  }

  attach(server: http.Server): WebSocketServer {
    if (this.wss) {
      if (this.attachedServer === server) {
        return this.wss;
      }
      throw new Error('LiveHub is already attached to another HTTP server');
    }

    const wss = new WebSocketServer({ server, path: '/ws' });
    this.wss = wss;
    this.attachedServer = server;

    wss.on('connection', (ws, req) => {
      void this.handleConnection(ws, req);
    });

    wss.on('error', (error) => {
      console.error('WebSocket server error:', error.message);
    });

    server.once('close', this.serverCloseHandler);
    this.startHeartbeat();
    return wss;
  }

  getClientCount(matchId?: string): number {
    if (matchId !== undefined) {
      return this.clientsByMatch.get(matchId)?.size ?? 0;
    }
    let total = 0;
    for (const group of this.clientsByMatch.values()) {
      total += group.size;
    }
    return total;
  }

  broadcastBall(matchId: string, event: LiveBallEvent): void {
    const clients = this.clientsByMatch.get(matchId);
    if (!clients || clients.size === 0) {
      return;
    }

    for (const client of Array.from(clients)) {
      if (client.closed || client.ws.readyState !== WebSocket.OPEN) {
        this.removeClient(client);
        continue;
      }

      if (client.state === 'buffering') {
        if (client.buffer.length >= MAX_CLIENT_BUFFER) {
          closeWithError(client.ws, 1008, 'Client buffer overflow');
          this.removeClient(client);
          continue;
        }
        client.buffer.push(event);
        continue;
      }

      this.processLiveEvent(client, event);
    }
  }

  broadcastEvent(matchId: string, event: LiveNonBallEvent): void {
    const clients = this.clientsByMatch.get(matchId);
    if (!clients || clients.size === 0) {
      return;
    }

    for (const client of Array.from(clients)) {
      if (client.closed || client.ws.readyState !== WebSocket.OPEN) {
        this.removeClient(client);
        continue;
      }

      // Non-ball events are only sent to live clients and never alter
      // ball sequence state (lastSentSeq or pendingHoldback).
      if (client.state !== 'live') {
        continue;
      }

      if (client.ws.bufferedAmount > MAX_SOCKET_BUFFERED_BYTES) {
        closeWithError(client.ws, 1008, 'Slow consumer backpressure');
        this.removeClient(client);
        continue;
      }

      if (!sendJson(client.ws, event)) {
        this.removeClient(client);
      }
    }
  }

  async close(): Promise<void> {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }

    if (this.attachedServer) {
      this.attachedServer.off('close', this.serverCloseHandler);
      this.attachedServer = null;
    }

    for (const clients of this.clientsByMatch.values()) {
      for (const client of Array.from(clients)) {
        this.cleanupClientState(client);
        if (
          client.ws.readyState === WebSocket.OPEN ||
          client.ws.readyState === WebSocket.CONNECTING
        ) {
          client.ws.close(1001, 'Server shutting down');
        }
        clients.delete(client);
      }
    }
    this.clientsByMatch.clear();

    const wss = this.wss;
    this.wss = null;
    if (!wss) {
      return;
    }

    await new Promise<void>((resolve) => {
      wss.close(() => resolve());
    });
  }

  private startHeartbeat(): void {
    if (this.heartbeatTimer || this.heartbeatIntervalMs <= 0) {
      return;
    }

    this.heartbeatTimer = setInterval(() => {
      this.runHeartbeatSweep();
    }, this.heartbeatIntervalMs);
  }

  private runHeartbeatSweep(): void {
    for (const clients of this.clientsByMatch.values()) {
      for (const client of Array.from(clients)) {
        if (client.closed) {
          this.removeClient(client);
          continue;
        }
        if (client.ws.readyState === WebSocket.CONNECTING) {
          continue;
        }
        if (client.ws.readyState !== WebSocket.OPEN) {
          this.removeClient(client);
          continue;
        }
        if (!client.isAlive) {
          this.removeClient(client);
          client.ws.terminate();
          continue;
        }
        client.isAlive = false;
        try {
          client.ws.ping();
        } catch {
          this.removeClient(client);
          client.ws.terminate();
        }
      }
    }
  }

  private addClient(client: HubClient): void {
    let group = this.clientsByMatch.get(client.matchId);
    if (!group) {
      group = new Set<HubClient>();
      this.clientsByMatch.set(client.matchId, group);
    }
    group.add(client);
  }

  private cleanupClientState(client: HubClient): void {
    client.closed = true;
    if (client.recoveryTimer) {
      clearTimeout(client.recoveryTimer);
      client.recoveryTimer = null;
    }
    client.buffer.length = 0;
    client.pendingHoldback.clear();
    client.recoveryAttemptsForSeq.clear();
    client.lastRecoveryFailureKind = null;
  }

  private removeClient(client: HubClient): void {
    this.cleanupClientState(client);
    const group = this.clientsByMatch.get(client.matchId);
    if (!group) {
      return;
    }
    group.delete(client);
    if (group.size === 0) {
      this.clientsByMatch.delete(client.matchId);
    }
  }

  private sendLiveEvent(client: HubClient, event: LiveBallEvent): boolean {
    if (client.closed || client.ws.readyState !== WebSocket.OPEN) {
      this.removeClient(client);
      return false;
    }

    if (event.seq <= client.lastSentSeq) {
      return true;
    }

    if (client.ws.bufferedAmount > MAX_SOCKET_BUFFERED_BYTES) {
      closeWithError(client.ws, 1008, 'Slow consumer backpressure');
      this.removeClient(client);
      return false;
    }

    if (sendJson(client.ws, event)) {
      client.lastSentSeq = event.seq;
      client.recoveryAttemptsForSeq.delete(event.seq);
      client.lastRecoveryFailureKind = null;
      return true;
    }

    this.removeClient(client);
    return false;
  }

  private flushContiguousHoldback(client: HubClient): boolean {
    while (!client.closed && client.pendingHoldback.has(client.lastSentSeq + 1)) {
      const nextEvent = client.pendingHoldback.get(client.lastSentSeq + 1)!;
      client.pendingHoldback.delete(nextEvent.seq);
      if (!this.sendLiveEvent(client, nextEvent)) {
        return false;
      }
    }

    if (client.pendingHoldback.size === 0 && client.recoveryTimer) {
      clearTimeout(client.recoveryTimer);
      client.recoveryTimer = null;
    }

    return true;
  }

  private processLiveEvent(client: HubClient, event: LiveBallEvent): void {
    if (client.closed || client.ws.readyState !== WebSocket.OPEN) {
      this.removeClient(client);
      return;
    }

    if (event.seq <= client.lastSentSeq) {
      return;
    }

    if (event.seq === client.lastSentSeq + 1) {
      if (!this.sendLiveEvent(client, event)) {
        return;
      }
      this.flushContiguousHoldback(client);
      return;
    }

    // Out-of-order event (seq > lastSentSeq + 1): hold and trigger gap recovery.
    if (!client.pendingHoldback.has(event.seq)) {
      if (client.pendingHoldback.size >= MAX_CLIENT_BUFFER) {
        closeWithError(client.ws, 1008, 'Client buffer overflow');
        this.removeClient(client);
        return;
      }
      client.pendingHoldback.set(event.seq, event);
    }

    this.scheduleGapRecovery(client);
  }

  private scheduleGapRecovery(client: HubClient): void {
    if (client.closed || client.recovering || client.recoveryTimer) {
      return;
    }

    client.recoveryTimer = setTimeout(() => {
      client.recoveryTimer = null;
      void this.recoverMissingBalls(client);
    }, this.gapRecoveryDelayMs);
  }

  private async recoverMissingBalls(client: HubClient): Promise<void> {
    if (
      client.closed ||
      client.recovering ||
      client.ws.readyState !== WebSocket.OPEN ||
      client.pendingHoldback.size === 0
    ) {
      return;
    }

    const gapSeq = client.lastSentSeq + 1;
    const attempts = (client.recoveryAttemptsForSeq.get(gapSeq) ?? 0) + 1;
    if (attempts > MAX_RECOVERY_ATTEMPTS_PER_SEQ) {
      if (client.lastRecoveryFailureKind === 'db_error') {
        closeWithError(client.ws, 1011, 'Sequence recovery failed');
      } else {
        closeWithError(client.ws, 1008, 'Unrecoverable sequence gap');
      }
      this.removeClient(client);
      return;
    }
    client.recoveryAttemptsForSeq.set(gapSeq, attempts);
    client.recovering = true;

    try {
      let cursorSince = client.lastSentSeq;
      while (!client.closed && client.ws.readyState === WebSocket.OPEN && client.pendingHoldback.size > 0) {
        const missed = await getMatchBalls(client.matchId, cursorSince, REPLAY_BATCH_SIZE);
        if (client.closed || client.ws.readyState !== WebSocket.OPEN) {
          return;
        }
        if (missed.length === 0) {
          client.lastRecoveryFailureKind = 'missing_seq';
          break;
        }

        let sawInternalGap = false;
        for (const ball of missed) {
          if (client.closed || client.ws.readyState !== WebSocket.OPEN) {
            return;
          }
          if (ball.seq <= client.lastSentSeq) {
            continue;
          }
          if (ball.seq === client.lastSentSeq + 1) {
            if (
              !this.sendLiveEvent(client, {
                type: 'ball',
                seq: ball.seq,
                matchId: client.matchId,
                ball,
              })
            ) {
              return;
            }
            if (!this.flushContiguousHoldback(client)) {
              return;
            }
          } else {
            sawInternalGap = true;
            if (!client.pendingHoldback.has(ball.seq)) {
              if (client.pendingHoldback.size >= MAX_CLIENT_BUFFER) {
                closeWithError(client.ws, 1008, 'Client buffer overflow');
                this.removeClient(client);
                return;
              }
              client.pendingHoldback.set(ball.seq, {
                type: 'ball',
                seq: ball.seq,
                matchId: client.matchId,
                ball,
              });
            }
          }
        }

        // Advance cursor only to the last contiguous delivered sequence.
        if (sawInternalGap || client.lastSentSeq <= cursorSince) {
          client.lastRecoveryFailureKind = 'missing_seq';
          break;
        }

        cursorSince = client.lastSentSeq;
        if (missed.length < REPLAY_BATCH_SIZE) {
          if (client.pendingHoldback.size > 0) {
            client.lastRecoveryFailureKind = 'missing_seq';
          }
          break;
        }
      }
    } catch {
      client.lastRecoveryFailureKind = 'db_error';
    } finally {
      client.recovering = false;
    }

    if (!client.closed && client.ws.readyState === WebSocket.OPEN && client.pendingHoldback.size > 0) {
      this.scheduleGapRecovery(client);
    }
  }

  private validateOptionalToken(req: http.IncomingMessage, url: URL): boolean {
    const authHeader = req.headers.authorization;
    const queryToken = url.searchParams.get('token');

    let token: string | null = null;
    if (authHeader !== undefined) {
      if (!authHeader.startsWith('Bearer ')) {
        return false;
      }
      token = authHeader.slice('Bearer '.length).trim();
      if (!token) {
        return false;
      }
    } else if (queryToken !== null) {
      token = queryToken.trim();
      if (!token) {
        return false;
      }
    }

    if (!token) {
      return true;
    }

    try {
      verifyAuthToken(token);
      return true;
    } catch {
      return false;
    }
  }

  private async handleConnection(ws: WebSocket, req: http.IncomingMessage): Promise<void> {
    let url: URL;
    try {
      url = new URL(req.url ?? '/ws', 'http://localhost');
    } catch {
      closeWithError(ws, 1008, 'Malformed WebSocket URL');
      return;
    }

    if (!this.validateOptionalToken(req, url)) {
      closeWithError(ws, 1008, 'Invalid or expired token');
      return;
    }

    const matchId = url.searchParams.get('matchId')?.trim() ?? '';
    if (!matchId || matchId.length > 64) {
      closeWithError(ws, 1008, 'Invalid or missing matchId');
      return;
    }

    const sinceRaw = url.searchParams.get('since');
    let since = 0;
    if (sinceRaw !== null && sinceRaw !== '') {
      if (!/^\d+$/.test(sinceRaw)) {
        closeWithError(ws, 1008, 'Invalid since parameter');
        return;
      }
      since = Number.parseInt(sinceRaw, 10);
      if (!Number.isSafeInteger(since) || since < 0) {
        closeWithError(ws, 1008, 'Invalid since parameter');
        return;
      }
    }

    const client: HubClient = {
      ws,
      matchId,
      state: 'buffering',
      lastSentSeq: since,
      buffer: [],
      pendingHoldback: new Map(),
      recovering: false,
      recoveryTimer: null,
      recoveryAttemptsForSeq: new Map(),
      lastRecoveryFailureKind: null,
      isAlive: true,
      closed: false,
    };

    // Register in buffering state BEFORE database replay so live events
    // arriving during replay are captured instead of lost.
    this.addClient(client);

    ws.on('pong', () => {
      client.isAlive = true;
    });

    ws.on('close', () => {
      this.removeClient(client);
    });

    ws.on('error', () => {
      this.removeClient(client);
    });

    ws.on('message', () => {
      sendJson(ws, { type: 'error', error: 'WebSocket connection is read-only' });
    });

    try {
      await ensureMatchExists(matchId);

      let cursorSince = since;
      while (!client.closed && ws.readyState === WebSocket.OPEN) {
        const batch = await getMatchBalls(matchId, cursorSince, REPLAY_BATCH_SIZE);
        if (client.closed || ws.readyState !== WebSocket.OPEN) {
          this.removeClient(client);
          return;
        }
        if (batch.length === 0) {
          break;
        }

        for (const ball of batch) {
          if (client.closed || ws.readyState !== WebSocket.OPEN) {
            this.removeClient(client);
            return;
          }
          if (ball.seq <= client.lastSentSeq) {
            continue;
          }
          if (
            !this.sendLiveEvent(client, {
              type: 'ball',
              seq: ball.seq,
              matchId,
              ball,
            })
          ) {
            return;
          }
        }

        cursorSince = batch[batch.length - 1].seq;
        if (batch.length < REPLAY_BATCH_SIZE) {
          break;
        }
      }

      if (client.closed || ws.readyState !== WebSocket.OPEN) {
        this.removeClient(client);
        return;
      }

      // Transition to live mode and drain buffered events through ordered delivery
      // synchronously so no live event can interleave between drain and transition.
      const buffered = client.buffer.splice(0, client.buffer.length);
      buffered.sort((a, b) => a.seq - b.seq);
      client.state = 'live';

      for (const bufferedEvent of buffered) {
        if (client.closed || ws.readyState !== WebSocket.OPEN) {
          this.removeClient(client);
          return;
        }
        this.processLiveEvent(client, bufferedEvent);
      }
    } catch (error) {
      this.removeClient(client);
      if (error instanceof MatchNotFoundError) {
        closeWithError(ws, 1008, error.message);
        return;
      }
      closeWithError(ws, 1011, 'Failed to initialize live stream');
    }
  }
}

export const liveHub = new LiveHub();
