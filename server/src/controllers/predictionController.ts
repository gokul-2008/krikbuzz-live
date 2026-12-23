import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { ConcurrencyConflictError, MatchNotFoundError } from '../services/matchService.js';
import {
  DuplicatePredictionError,
  getMatchLeaderboard,
  PredictionLockedError,
  predictionInputSchema,
  submitPrediction,
} from '../services/predictionService.js';

const matchIdParamSchema = z.object({
  id: z.string().trim().min(1, 'Match ID is required').max(64),
});

export async function createPredictionHandler(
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

  const bodyParsed = predictionInputSchema.safeParse(req.body);
  if (!bodyParsed.success) {
    res.status(400).json({
      error: 'Validation failed',
      details: bodyParsed.error.flatten().fieldErrors,
    });
    return;
  }

  try {
    const prediction = await submitPrediction(
      paramParsed.data.id,
      req.user.id,
      bodyParsed.data,
    );
    res.status(201).json({ prediction });
  } catch (error) {
    if (error instanceof MatchNotFoundError) {
      res.status(404).json({ error: error.message });
      return;
    }
    if (error instanceof PredictionLockedError) {
      res.status(400).json({ error: error.message });
      return;
    }
    if (error instanceof DuplicatePredictionError) {
      res.status(409).json({ error: error.message });
      return;
    }
    if (error instanceof ConcurrencyConflictError) {
      res.status(409).json({ error: 'Match state changed concurrently; please retry' });
      return;
    }
    next(error);
  }
}

export async function getLeaderboardHandler(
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

  try {
    const leaderboard = await getMatchLeaderboard(paramParsed.data.id);
    res.status(200).json({
      matchId: paramParsed.data.id,
      leaderboard,
    });
  } catch (error) {
    if (error instanceof MatchNotFoundError) {
      res.status(404).json({ error: error.message });
      return;
    }
    next(error);
  }
}
