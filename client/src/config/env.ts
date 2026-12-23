function trimTrailingSlash(value: string): string {
  return value.replace(/\/+$/, '');
}

const rawApiBase = (import.meta.env.VITE_API_BASE_URL as string | undefined)?.trim() ?? '';
const rawWsBase = (import.meta.env.VITE_WS_BASE_URL as string | undefined)?.trim() ?? '';

export const API_BASE_URL = rawApiBase ? trimTrailingSlash(rawApiBase) : '';

export function buildApiUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return API_BASE_URL ? `${API_BASE_URL}${normalizedPath}` : normalizedPath;
}

export function getWebSocketBaseUrl(): string {
  if (rawWsBase) {
    return trimTrailingSlash(rawWsBase);
  }

  if (API_BASE_URL) {
    const parsed = new URL(API_BASE_URL);
    parsed.protocol = parsed.protocol === 'https:' ? 'wss:' : 'ws:';
    return trimTrailingSlash(parsed.origin);
  }

  if (typeof window !== 'undefined') {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    return `${protocol}//${window.location.host}`;
  }

  return 'ws://localhost:5173';
}
