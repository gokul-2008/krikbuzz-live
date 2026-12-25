import net from 'node:net';
import mongoose from 'mongoose';
import { sendNotification } from 'web-push';
import { z } from 'zod';
import { env } from '../config/env.js';
import { pushRateLimiter, type SlidingWindowRateLimiter } from '../middleware/rateLimit.js';
import { PushSubscription } from '../models/PushSubscription.js';
import { WicketNotification } from '../models/WicketNotification.js';
import { ensureMatchExists, type PublicBall } from './matchService.js';
import type { ScoreboardSummary } from './scoringService.js';

function isPrivateOrReservedIpv4(ip: string): boolean {
  const parts = ip.split('.').map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return true;
  }
  const [a, b] = parts;
  if (a === 0 || a === 10 || a === 127) return true; // 0.0.0.0/8, 10.0.0.0/8, 127.0.0.0/8
  if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 (CGNAT)
  if (a === 169 && b === 254) return true; // 169.254.0.0/16 (link-local / metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12 (private)
  if (a === 192 && b === 168) return true; // 192.168.0.0/16 (private)
  if (a === 192 && b === 0) return true; // 192.0.0.0/24, 192.0.2.0/24
  if (a === 198 && (b === 18 || b === 19)) return true; // 198.18.0.0/15 (benchmark)
  if (a >= 224) return true; // multicast & reserved (224.0.0.0/4, 240.0.0.0/4)
  return false;
}

function isPrivateOrReservedIpv6(ip: string): boolean {
  const normalized = ip.toLowerCase();
  if (normalized === '::' || normalized === '::1') return true;
  // IPv4-mapped IPv6 (e.g., ::ffff:127.0.0.1 or normalized ::ffff:7f00:1)
  if (normalized.startsWith('::ffff:')) {
    const suffix = normalized.slice('::ffff:'.length);
    if (net.isIPv4(suffix)) {
      return isPrivateOrReservedIpv4(suffix);
    }
    const hexParts = suffix.split(':');
    if (hexParts.length === 2) {
      const hi = Number.parseInt(hexParts[0]!, 16);
      const lo = Number.parseInt(hexParts[1]!, 16);
      if (Number.isInteger(hi) && Number.isInteger(lo)) {
        const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
        return isPrivateOrReservedIpv4(ipv4);
      }
    }
    return true;
  }
  // Unique local (fc00::/7 -> fc.. / fd..), link-local (fe80::/10 -> fe8.. / fe9.. / fea.. / feb..), multicast (ff00::/8)
  if (
    normalized.startsWith('fc') ||
    normalized.startsWith('fd') ||
    normalized.startsWith('fe8') ||
    normalized.startsWith('fe9') ||
    normalized.startsWith('fea') ||
    normalized.startsWith('feb') ||
    normalized.startsWith('ff')
  ) {
    return true;
  }
  return false;
}

const ALLOWED_PUSH_EXACT_HOSTS = new Set([
  'fcm.googleapis.com',
  'android.googleapis.com',
  'updates.push.services.mozilla.com',
  'push.services.mozilla.com',
  'web.push.apple.com',
]);

const ALLOWED_PUSH_PARENT_DOMAINS = [
  'push.services.mozilla.com',
  'push.apple.com',
];

function isAllowedPushProviderHost(host: string): boolean {
  if (ALLOWED_PUSH_EXACT_HOSTS.has(host)) {
    return true;
  }
  return ALLOWED_PUSH_PARENT_DOMAINS.some((domain) => host.endsWith(`.${domain}`));
}

export function isSafePushEndpoint(value: string): boolean {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }

  if (url.protocol !== 'https:') {
    return false;
  }

  if (url.username !== '' || url.password !== '') {
    return false;
  }

  if (url.port !== '' && url.port !== '443') {
    return false;
  }

  const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase().replace(/\.+$/, '');
  if (!host) {
    return false;
  }

  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host.endsWith('.localdomain')
  ) {
    return false;
  }

  const ipVersion = net.isIP(host);
  if (ipVersion === 4) {
    // Reject all IPv4 literals (explicitly including loopback, private, link-local, reserved)
    if (isPrivateOrReservedIpv4(host) || true) {
      return false;
    }
  }
  if (ipVersion === 6) {
    // Reject all IPv6 literals (explicitly including loopback, private, link-local, IPv4-mapped)
    if (isPrivateOrReservedIpv6(host) || true) {
      return false;
    }
  }

  if (!host.includes('.')) {
    return false;
  }

  return isAllowedPushProviderHost(host);
}

const pushEndpointSchema = z
  .string()
  .trim()
  .url('Push endpoint must be a valid URL')
  .max(2048, 'Push endpoint is too long')
  .refine(isSafePushEndpoint, 'Push endpoint must be a valid public HTTPS URL');

export const pushSubscriptionInputSchema = z.object({
  endpoint: pushEndpointSchema,
  keys: z.object({
    p256dh: z.string().trim().min(16, 'Invalid p256dh key').max(512),
    auth: z.string().trim().min(8, 'Invalid auth key').max(256),
  }),
});

export const pushUnsubscribeInputSchema = z.object({
  endpoint: pushEndpointSchema,
});

export type PushSubscriptionInput = z.infer<typeof pushSubscriptionInputSchema>;

export class PushRateLimitError extends Error {
  readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number) {
    super('Too many push subscription requests; please wait before retrying');
    this.name = 'PushRateLimitError';
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export class PushNotConfiguredError extends Error {
  constructor() {
    super('Push notifications are not configured on this server');
    this.name = 'PushNotConfiguredError';
  }
}

export class PushEndpointConflictError extends Error {
  constructor() {
    super('Push subscription endpoint is already registered to another account');
    this.name = 'PushEndpointConflictError';
  }
}

export interface PushSender {
  sendNotification(
    subscription: { endpoint: string; keys: { p256dh: string; auth: string } },
    payload: string,
    options?: {
      vapidDetails?: { subject: string; publicKey: string; privateKey: string };
      TTL?: number;
    },
  ): Promise<unknown>;
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 11000
  );
}

function extractPushStatusCode(error: unknown): number | undefined {
  if (typeof error !== 'object' || error === null || !('statusCode' in error)) {
    return undefined;
  }
  const code = (error as { statusCode?: unknown }).statusCode;
  return typeof code === 'number' && Number.isInteger(code) ? code : undefined;
}

export function isVapidConfigured(): boolean {
  return Boolean(env.VAPID_PUBLIC_KEY && env.VAPID_PRIVATE_KEY && env.VAPID_SUBJECT);
}

export function getVapidPublicKeyInfo(): { configured: boolean; publicKey: string | null } {
  if (!isVapidConfigured() || !env.VAPID_PUBLIC_KEY) {
    return { configured: false, publicKey: null };
  }
  return {
    configured: true,
    publicKey: env.VAPID_PUBLIC_KEY,
  };
}

export async function subscribeToWicketPush(
  matchId: string,
  userId: string,
  rawInput: PushSubscriptionInput,
  options: {
    rateLimiter?: SlidingWindowRateLimiter;
    now?: number;
  } = {},
): Promise<{ subscribed: true; matchId: string }> {
  const normalizedMatchId = matchId.trim();
  const parsed = pushSubscriptionInputSchema.parse(rawInput);

  if (!mongoose.isValidObjectId(userId)) {
    throw new Error('Invalid user ID');
  }

  if (!isVapidConfigured()) {
    throw new PushNotConfiguredError();
  }

  await ensureMatchExists(normalizedMatchId);

  const limiter = options.rateLimiter ?? pushRateLimiter;
  const rateResult = limiter.consume(`${userId}:${normalizedMatchId}`, options.now);
  if (!rateResult.allowed) {
    throw new PushRateLimitError(rateResult.retryAfterSeconds);
  }

  const userObjectId = new mongoose.Types.ObjectId(userId);
  try {
    await PushSubscription.findOneAndUpdate(
      { endpoint: parsed.endpoint, userId: userObjectId },
      {
        $set: {
          userId: userObjectId,
          matchId: normalizedMatchId,
          keys: parsed.keys,
        },
      },
      { upsert: true, returnDocument: 'after' },
    ).lean();
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      throw new PushEndpointConflictError();
    }
    throw error;
  }

  return {
    subscribed: true,
    matchId: normalizedMatchId,
  };
}

export async function unsubscribeFromWicketPush(
  matchId: string,
  userId: string,
  endpointRaw: string,
): Promise<{ unsubscribed: boolean }> {
  const normalizedMatchId = matchId.trim();
  const parsed = pushUnsubscribeInputSchema.parse({ endpoint: endpointRaw });

  if (!mongoose.isValidObjectId(userId)) {
    throw new Error('Invalid user ID');
  }

  const res = await PushSubscription.deleteOne({
    matchId: normalizedMatchId,
    userId: new mongoose.Types.ObjectId(userId),
    endpoint: parsed.endpoint,
  });

  return { unsubscribed: (res.deletedCount ?? 0) > 0 };
}

export function buildPublicWicketNotificationPayload(
  matchTitle: string,
  ball: PublicBall,
  scoreboard: ScoreboardSummary,
): string {
  const inn = scoreboard.innings.find((item) => item.inningsNumber === ball.innings);
  const scorePart = inn
    ? `${inn.battingTeam} ${inn.runs}/${inn.wickets} (${inn.overs} ov)`
    : `Over ${ball.overLabel}`;
  const outPlayer = ball.wicket.playerOut ?? ball.batter;
  const kindLabel = ball.wicket.kind ? ball.wicket.kind.toLowerCase().replace('_', ' ') : 'out';

  return JSON.stringify({
    title: `WICKET! ${matchTitle}`,
    body: `${outPlayer} (${kindLabel} off ${ball.bowler}) at ${ball.overLabel} — ${scorePart}`,
    tag: `wicket-${ball.matchId}-${ball.seq}`,
    url: '/',
  });
}

export async function notifyWicketSubscribers(
  matchId: string,
  ball: PublicBall,
  scoreboard: ScoreboardSummary,
  matchTitle: string,
  options: { sender?: PushSender } = {},
): Promise<number> {
  if (!ball.wicket.isWicket) {
    return 0;
  }

  if (!isVapidConfigured() || !env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY || !env.VAPID_SUBJECT) {
    return 0;
  }

  const normalizedMatchId = matchId.trim();

  // Enforce at-most-once wicket notification per (matchId, seq) across concurrent workers/replays.
  try {
    await WicketNotification.create({
      matchId: normalizedMatchId,
      seq: ball.seq,
      createdAt: new Date(),
    });
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      return 0;
    }
    throw error;
  }

  const subscriptions = await PushSubscription.find({ matchId: normalizedMatchId })
    .select('_id endpoint keys')
    .lean();

  if (subscriptions.length === 0) {
    return 0;
  }

  const payload = buildPublicWicketNotificationPayload(matchTitle, ball, scoreboard);
  const sender: PushSender = options.sender ?? { sendNotification };
  const vapidDetails = {
    subject: env.VAPID_SUBJECT,
    publicKey: env.VAPID_PUBLIC_KEY,
    privateKey: env.VAPID_PRIVATE_KEY,
  };

  let sentCount = 0;
  const expiredIds: mongoose.Types.ObjectId[] = [];

  await Promise.allSettled(
    subscriptions.map(async (sub) => {
      if (!isSafePushEndpoint(sub.endpoint)) {
        console.warn(
          `Skipped unsafe Web Push endpoint for ${normalizedMatchId} seq ${ball.seq}.`,
        );
        return;
      }
      try {
        await sender.sendNotification(
          {
            endpoint: sub.endpoint,
            keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth },
          },
          payload,
          { vapidDetails, TTL: 60 },
        );
        sentCount += 1;
      } catch (error) {
        const statusCode = extractPushStatusCode(error);
        if (statusCode === 404 || statusCode === 410) {
          expiredIds.push(sub._id);
        } else {
          console.warn(
            `Web Push delivery failed for ${normalizedMatchId} seq ${ball.seq} (status=${statusCode ?? 'unknown'}).`,
          );
        }
      }
    }),
  );

  if (expiredIds.length > 0) {
    await PushSubscription.deleteMany({ _id: { $in: expiredIds } });
  }

  return sentCount;
}
