import { apiGet, apiPost } from './apiClient';
import type { PublicChatMessage } from '../types/api';

export interface ChatHistoryResponse {
  matchId: string;
  messages: PublicChatMessage[];
  hasMore: boolean;
}

export async function fetchChatHistory(
  matchId: string,
  options: { limit?: number; before?: string; signal?: AbortSignal } = {},
): Promise<ChatHistoryResponse> {
  const params = new URLSearchParams();
  if (options.limit !== undefined) {
    params.set('limit', String(options.limit));
  }
  if (options.before) {
    params.set('before', options.before);
  }
  const queryString = params.toString();
  const suffix = queryString ? `?${queryString}` : '';

  return apiGet<ChatHistoryResponse>(
    `/api/matches/${encodeURIComponent(matchId)}/chat${suffix}`,
    { signal: options.signal },
  );
}

export async function postChatMessage(
  matchId: string,
  text: string,
  token: string,
): Promise<PublicChatMessage> {
  const data = await apiPost<{ message: PublicChatMessage }>(
    `/api/matches/${encodeURIComponent(matchId)}/chat`,
    { text },
    { token },
  );
  return data.message;
}
