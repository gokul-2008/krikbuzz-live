import { Router } from 'express';
import { postAskHandler } from '../controllers/askController.js';
import { getChatHistoryHandler, postChatHandler } from '../controllers/chatController.js';
import {
  getMatchBallsHandler,
  getMatches,
  simulateMatchHandler,
} from '../controllers/matchController.js';
import {
  createPredictionHandler,
  getLeaderboardHandler,
} from '../controllers/predictionController.js';
import {
  getVapidKeyHandler,
  subscribePushHandler,
  unsubscribePushHandler,
} from '../controllers/pushController.js';
import { requireAuth, requireFreshRole } from '../middleware/auth.js';

export const matchRoutes = Router();

matchRoutes.get('/', getMatches);
matchRoutes.get('/:id/balls', getMatchBallsHandler);
matchRoutes.post('/:id/predictions', requireAuth, createPredictionHandler);
matchRoutes.get('/:id/leaderboard', getLeaderboardHandler);
matchRoutes.post('/:id/chat', requireAuth, postChatHandler);
matchRoutes.get('/:id/chat', getChatHistoryHandler);
matchRoutes.post('/:id/ask', requireAuth, postAskHandler);
matchRoutes.get('/:id/push/vapid-key', getVapidKeyHandler);
matchRoutes.post('/:id/push/subscribe', requireAuth, requireFreshRole('FAN', 'ADMIN'), subscribePushHandler);
matchRoutes.post('/:id/push/unsubscribe', requireAuth, unsubscribePushHandler);
matchRoutes.post('/:id/simulate', requireAuth, requireFreshRole('ADMIN'), simulateMatchHandler);
