import mongoose from 'mongoose';
import { z } from 'zod';
import { chatRateLimiter, type SlidingWindowRateLimiter } from '../middleware/rateLimit.js';
import { ChatMessage } from '../models/ChatMessage.js';
import { User } from '../models/User.js';
import { liveHub } from '../websocket/liveHub.js';
import { moderateChatMessage, type GeminiClient } from './geminiService.js';
import { ensureMatchExists } from './matchService.js';

export const chatMessageInputSchema = z.object({
  text: z
    .string()
    .trim()
    .min(1, 'Message cannot be empty')
    .max(300, 'Message must be at most 300 characters'),
});

export type ChatMessageInput = z.infer<typeof chatMessageInputSchema>;

export class ChatModerationError extends Error {
  constructor(message = 'Message rejected by moderation') {
    super(message);
    this.name = 'ChatModerationError';
  }
}

export class ChatRateLimitError extends Error {
  readonly retryAfterSeconds: number;

  constructor(retryAfterSeconds: number) {
    super('Rate limit exceeded: maximum 5 messages per 10 seconds');
    this.name = 'ChatRateLimitError';
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export interface PublicChatMessage {
  id: string;
  matchId: string;
  userId: string;
  userName: string;
  text: string;
  createdAt: Date;
}

export interface ChatHistoryOptions {
  limit?: number;
  before?: string;
}

const broadcastedMessageIds = new Set<string>();
const MAX_TRACKED_BROADCAST_IDS = 5_000;

function markAndCheckBroadcast(messageId: string): boolean {
  if (broadcastedMessageIds.has(messageId)) {
    return false;
  }
  broadcastedMessageIds.add(messageId);
  if (broadcastedMessageIds.size > MAX_TRACKED_BROADCAST_IDS) {
    const oldest = broadcastedMessageIds.values().next().value;
    if (oldest !== undefined) {
      broadcastedMessageIds.delete(oldest);
    }
  }
  return true;
}

export async function postChatMessage(
  matchId: string,
  userId: string,
  rawInput: ChatMessageInput,
  options: {
    rateLimiter?: SlidingWindowRateLimiter;
    geminiClient?: GeminiClient;
    now?: number;
  } = {},
): Promise<PublicChatMessage> {
  const normalizedMatchId = matchId.trim();
  const parsed = chatMessageInputSchema.parse(rawInput);

  if (!mongoose.isValidObjectId(userId)) {
    throw new Error('Invalid user ID');
  }

  await ensureMatchExists(normalizedMatchId);

  const limiter = options.rateLimiter ?? chatRateLimiter;
  const rateResult = limiter.consume(`${userId}:${normalizedMatchId}`, options.now);
  if (!rateResult.allowed) {
    throw new ChatRateLimitError(rateResult.retryAfterSeconds);
  }

  const moderation = await moderateChatMessage(parsed.text, {}, options.geminiClient);
  if (moderation.decision === 'REJECTED') {
    throw new ChatModerationError(moderation.reason ?? 'Message rejected by moderation');
  }

  const user = await User.findById(userId).select('name').lean();
  const userName = user?.name ?? 'Fan';

  const doc = await ChatMessage.create({
    matchId: normalizedMatchId,
    userId: new mongoose.Types.ObjectId(userId),
    userName,
    text: parsed.text,
    moderationStatus: 'APPROVED',
    createdAt: new Date(),
  });

  const publicMessage: PublicChatMessage = {
    id: doc._id.toString(),
    matchId: doc.matchId,
    userId: doc.userId.toString(),
    userName: doc.userName,
    text: doc.text,
    createdAt: doc.createdAt,
  };

  if (markAndCheckBroadcast(publicMessage.id)) {
    liveHub.broadcastEvent(normalizedMatchId, {
      type: 'chat',
      matchId: normalizedMatchId,
      message: publicMessage,
    });
  }

  return publicMessage;
}

export async function getMatchChatHistory(
  matchId: string,
  options: ChatHistoryOptions = {},
): Promise<{ messages: PublicChatMessage[]; hasMore: boolean }> {
  const normalizedMatchId = matchId.trim();
  await ensureMatchExists(normalizedMatchId);

  const limit = Math.min(Math.max(options.limit ?? 50, 1), 100);
  const query: Record<string, unknown> = {
    matchId: normalizedMatchId,
    moderationStatus: 'APPROVED',
  };

  if (options.before) {
    if (!mongoose.isValidObjectId(options.before)) {
      throw new Error('Invalid cursor');
    }
    query._id = { $lt: new mongoose.Types.ObjectId(options.before) };
  }

  const docs = await ChatMessage.find(query)
    .sort({ createdAt: -1, _id: -1 })
    .limit(limit + 1)
    .lean();

  const hasMore = docs.length > limit;
  const pageDocs = hasMore ? docs.slice(0, limit) : docs;
  pageDocs.reverse();

  return {
    messages: pageDocs.map((d) => ({
      id: d._id.toString(),
      matchId: d.matchId,
      userId: d.userId.toString(),
      userName: d.userName,
      text: d.text,
      createdAt: d.createdAt,
    })),
    hasMore,
  };
}
