import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { askInputSchema, askMatchQuestion, AskRateLimitError } from '../services/askService.js';
import { MatchNotFoundError } from '../services/matchService.js';

const matchIdParamSchema = z.object({
  id: z.string().trim().min(1, 'Match ID is required').max(64),
});

export async function postAskHandler(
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

  const bodyParsed = askInputSchema.safeParse(req.body);
  if (!bodyParsed.success) {
    res.status(400).json({
      error: 'Validation failed',
      details: bodyParsed.error.flatten().fieldErrors,
    });
    return;
  }

  try {
    const result = await askMatchQuestion(paramParsed.data.id, req.user.id, bodyParsed.data);
    res.status(200).json(result);
  } catch (error) {
    if (error instanceof MatchNotFoundError) {
      res.status(404).json({ error: error.message });
      return;
    }
    if (error instanceof AskRateLimitError) {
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
