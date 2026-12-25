import { apiGet, apiPost } from './apiClient';

export interface VapidKeyResponse {
  configured: boolean;
  publicKey: string | null;
}

export interface BrowserPushSubscriptionPayload {
  endpoint: string;
  keys: {
    p256dh: string;
    auth: string;
  };
}

export function urlBase64ToUint8Array(base64String: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const buffer = new ArrayBuffer(rawData.length);
  const outputArray = new Uint8Array(buffer);
  for (let i = 0; i < rawData.length; i += 1) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

export async function fetchVapidPublicKey(
  matchId: string,
  signal?: AbortSignal,
): Promise<VapidKeyResponse> {
  return apiGet<VapidKeyResponse>(
    `/api/matches/${encodeURIComponent(matchId)}/push/vapid-key`,
    { signal },
  );
}

export async function subscribeToWicketAlerts(
  matchId: string,
  subscription: BrowserPushSubscriptionPayload,
  token: string,
): Promise<{ subscribed: boolean; matchId: string }> {
  return apiPost<{ subscribed: boolean; matchId: string }>(
    `/api/matches/${encodeURIComponent(matchId)}/push/subscribe`,
    subscription,
    { token },
  );
}

export async function unsubscribeFromWicketAlerts(
  matchId: string,
  endpoint: string,
  token: string,
): Promise<{ unsubscribed: boolean }> {
  return apiPost<{ unsubscribed: boolean }>(
    `/api/matches/${encodeURIComponent(matchId)}/push/unsubscribe`,
    { endpoint },
    { token },
  );
}
