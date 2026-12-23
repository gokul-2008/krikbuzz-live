import { apiGet, apiPost } from './apiClient';
import type {
  LeaderboardEntry,
  PredictionSubmission,
  PublicPrediction,
} from '../types/api';

export async function submitPrediction(
  matchId: string,
  payload: PredictionSubmission,
  token: string,
): Promise<PublicPrediction> {
  const data = await apiPost<{ prediction: PublicPrediction }>(
    `/api/matches/${encodeURIComponent(matchId)}/predictions`,
    payload,
    { token },
  );
  return data.prediction;
}

export async function fetchLeaderboard(
  matchId: string,
  signal?: AbortSignal,
): Promise<LeaderboardEntry[]> {
  const data = await apiGet<{ matchId: string; leaderboard: LeaderboardEntry[] }>(
    `/api/matches/${encodeURIComponent(matchId)}/leaderboard`,
    { signal },
  );
  return data.leaderboard;
}
