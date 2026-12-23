import type { NextFunction, Request, Response } from 'express';
import mongoose from 'mongoose';
import { z } from 'zod';
import {
  ChatModerationError,
  ChatRateLimitError,
  chatMessageInputSchema,
  getMatchChatHistory,
  postChatMessage,
} from '../services/chatService.js';
import { MatchNotFoundError } from '../services/matchService.js';

const matchIdParamSchema = z.object({
  id: z.string().trim().min(1, 'Match ID is required').max(64),
});

const chatHistoryQuerySchema = z.object({
  limit: z
    .string()
    .regex(/^\d+$/, 'limit must be a positive integer')
    .transform((v) => Number.parseInt(v, 10))
    .refine((v) => v >= 1 && v <= 100, 'limit must be between 1 and 100')
    .optional(),
  before: z
    .string()
    .trim()
    .refine((v) => mongoose.isValidObjectId(v), 'before must be a valid message ID')
    .optional(),
});

export async function postChatHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  if (!req.user) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }

  const paramParsed = matchIdParamSchema.safeParse(req.params);
  if (!paramParsed.success) {
    res.status(400).json({
      error: 'Invalid match ID',
      details: paramParsed.error.flatten().fieldErrors,
    });
    return;
  }

  const bodyParsed = chatMessageInputSchema.safeParse(req.body);
  if (!bodyParsed.success) {
    res.status(400).json({
      error: 'Validation failed',
      details: bodyParsed.error.flatten().fieldErrors,
    });
    return;
  }

  try {
    const message = await postChatMessage(paramParsed.data.id, req.user.id, bodyParsed.data);
    res.status(201).json({ message });
  } catch (error) {
    if (error instanceof MatchNotFoundError) {
      res.status(404).json({ error: error.message });
      return;
    }
    if (error instanceof ChatRateLimitError) {
      res.set('Retry-After', String(error.retryAfterSeconds));
      res.status(429).json({
        error: error.message,
        retryAfterSeconds: error.retryAfterSeconds,
      });
      return;
    }
    if (error instanceof ChatModerationError) {
      res.status(422).json({ error: error.message });
      return;
    }
    next(error);
  }
}

export async function getChatHistoryHandler(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  const paramParsed = matchIdParamSchema.safeParse(req.params);
  if (!paramParsed.success) {
    res.status(400).json({
      error: 'Invalid match ID',
      details: paramParsed.error.flatten().fieldErrors,
    });
    return;
  }

  const queryParsed = chatHistoryQuerySchema.safeParse(req.query);
  if (!queryParsed.success) {
    res.status(400).json({
      error: 'Invalid query parameters',
      details: queryParsed.error.flatten().fieldErrors,
    });
    return;
  }

  try {
    const result = await getMatchChatHistory(paramParsed.data.id, {
      limit: queryParsed.data.limit,
      before: queryParsed.data.before,
    });
    res.status(200).json({
      matchId: paramParsed.data.id,
      ...result,
    });
  } catch (error) {
    if (error instanceof MatchNotFoundError) {
      res.status(404).json({ error: error.message });
      return;
    }
    next(error);
  }
}
