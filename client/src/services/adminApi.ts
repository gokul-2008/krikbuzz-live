import { apiPost } from './apiClient';

export type SimulationAction = 'start' | 'stop';

export interface SimulationResponse {
  matchId: string;
  status: 'started' | 'already_running' | 'stopped' | 'already_stopped';
  running: boolean;
}

export async function triggerMatchSimulation(
  matchId: string,
  action: SimulationAction,
  token: string,
): Promise<SimulationResponse> {
  return apiPost<SimulationResponse>(
    `/api/matches/${encodeURIComponent(matchId)}/simulate`,
    { action },
    { token },
  );
}
