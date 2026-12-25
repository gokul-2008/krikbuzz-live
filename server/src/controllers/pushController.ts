import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { MatchNotFoundError } from '../services/matchService.js';
import {
  getVapidPublicKeyInfo,
  PushEndpointConflictError,
  PushNotConfiguredError,
  PushRateLimitError,
  pushSubscriptionInputSchema,
  pushUnsubscribeInputSchema,
  subscribeToWicketPush,
  unsubscribeFromWicketPush,
} from '../services/pushService.js';

const matchIdParamSchema = z.object({
  id: z.string().trim().min(1, 'Match ID is required').max(64),
});

export function getVapidKeyHandler(req: Request, res: Response): void {
  const paramParsed = matchIdParamSchema.safeParse(req.params);
  if (!paramParsed.success) {
    res.status(400).json({
      error: 'Invalid match ID',
      details: paramParsed.error.flatten().fieldErrors,
    });
    return;
  }

  res.status(200).json(getVapidPublicKeyInfo());
}

export async function subscribePushHandler(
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

  const bodyParsed = pushSubscriptionInputSchema.safeParse(req.body);
  if (!bodyParsed.success) {
    res.status(400).json({
      error: 'Invalid push subscription',
      details: bodyParsed.error.flatten().fieldErrors,
    });
    return;
  }

  try {
    const result = await subscribeToWicketPush(paramParsed.data.id, req.user.id, bodyParsed.data);
    res.status(201).json(result);
  } catch (error) {
    if (error instanceof MatchNotFoundError) {
      res.status(404).json({ error: error.message });
      return;
    }
    if (error instanceof PushNotConfiguredError) {
      res.status(503).json({ error: error.message });
      return;
    }
    if (error instanceof PushEndpointConflictError) {
      res.status(409).json({ error: error.message });
      return;
    }
    if (error instanceof PushRateLimitError) {
      res.set('Retry-After', String(error.retryAfterSeconds));
      res.status(429).json({
        error: error.message,
        retryAfterSeconds: error.retryAfterSeconds,
      });
      return;
    }
    next(error);
  }
}

export async function unsubscribePushHandler(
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

  const bodyParsed = pushUnsubscribeInputSchema.safeParse(req.body);
  if (!bodyParsed.success) {
    res.status(400).json({
      error: 'Invalid unsubscribe request',
      details: bodyParsed.error.flatten().fieldErrors,
    });
    return;
  }

  try {
    const result = await unsubscribeFromWicketPush(
      paramParsed.data.id,
      req.user.id,
      bodyParsed.data.endpoint,
    );
    res.status(200).json(result);
  } catch (error) {
    next(error);
  }
}
