import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import {
  getMatchBalls,
  getMatchForSimulation,
  listMatches,
  MatchNotFoundError,
} from '../services/matchService.js';
import { matchSimulator, NonDemoMatchError } from '../simulator/matchSimulator.js';

const matchIdParamSchema = z.object({
  id: z.string().trim().min(1, 'Match ID is required').max(64),
});

const simulateBodySchema = z
  .object({
    action: z.enum(['start', 'stop']).default('start'),
  })
  .default({ action: 'start' });

const ballsQuerySchema = z.object({
  since: z
    .string()
    .regex(/^\d+$/, 'since must be a non-negative integer')
    .transform((v) => Number.parseInt(v, 10))
    .optional(),
  limit: z
    .string()
    .regex(/^\d+$/, 'limit must be a positive integer')
    .transform((v) => Number.parseInt(v, 10))
    .refine((v) => v >= 1 && v <= 500, 'limit must be between 1 and 500')
    .optional(),
});

export async function getMatches(
  _req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const matches = await listMatches();
    res.status(200).json({ matches });
  } catch (error) {
    next(error);
  }
}

export async function getMatchBallsHandler(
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

  const queryParsed = ballsQuerySchema.safeParse(req.query);
  if (!queryParsed.success) {
    res.status(400).json({
      error: 'Invalid query parameters',
      details: queryParsed.error.flatten().fieldErrors,
    });
    return;
  }

  const since = queryParsed.data.since ?? 0;
  const limit = queryParsed.data.limit ?? 200;

  try {
    const balls = await getMatchBalls(paramParsed.data.id, since, limit);
    res.status(200).json({ balls });
  } catch (error) {
    if (error instanceof MatchNotFoundError) {
      res.status(404).json({ error: error.message });
      return;
    }
    next(error);
  }
}

export async function simulateMatchHandler(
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

  const bodyParsed = simulateBodySchema.safeParse(req.body);
  if (!bodyParsed.success) {
    res.status(400).json({
      error: 'Invalid simulation action',
      details: bodyParsed.error.flatten().fieldErrors,
    });
    return;
  }

  const matchId = paramParsed.data.id;
  const { action } = bodyParsed.data;

  try {
    const match = await getMatchForSimulation(matchId);
    if (!match.isDemo) {
      res.status(403).json({
        error: 'Only demo matches can be simulated',
        matchId,
      });
      return;
    }

    if (action === 'stop') {
      const stopped = matchSimulator.stop(matchId);
      res.status(200).json({
        matchId,
        status: stopped ? 'stopped' : 'already_stopped',
        running: matchSimulator.isRunning(matchId),
      });
      return;
    }

    const startStatus = await matchSimulator.start(matchId);
    res.status(200).json({
      matchId,
      status: startStatus,
      running: matchSimulator.isRunning(matchId),
    });
  } catch (error) {
    if (error instanceof MatchNotFoundError) {
      res.status(404).json({ error: error.message });
      return;
    }
    if (error instanceof NonDemoMatchError) {
      res.status(403).json({ error: error.message, matchId });
      return;
    }
    next(error);
  }
}
