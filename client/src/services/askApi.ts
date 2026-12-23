import { apiPost } from './apiClient';
import type { AskMatchResponse } from '../types/api';

export async function askMatchQuestion(
  matchId: string,
  question: string,
  token: string,
): Promise<AskMatchResponse> {
  return apiPost<AskMatchResponse>(
    `/api/matches/${encodeURIComponent(matchId)}/ask`,
    { question },
    { token },
  );
}
