import { buildApiUrl } from '../config/env';
import type { ApiErrorBody } from '../types/api';

export class ApiClientError extends Error {
  readonly status: number;
  readonly details?: Record<string, string[] | undefined>;
  readonly retryAfterSeconds?: number;

  constructor(
    message: string,
    status: number,
    options?: {
      details?: Record<string, string[] | undefined>;
      retryAfterSeconds?: number;
    },
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.details = options?.details;
    this.retryAfterSeconds = options?.retryAfterSeconds;
  }
}

interface RequestOptions {
  token?: string | null;
  signal?: AbortSignal;
}

function parseRetryAfter(headerValue: string | null, bodyValue?: number): number | undefined {
  if (typeof bodyValue === 'number' && Number.isFinite(bodyValue) && bodyValue > 0) {
    return bodyValue;
  }
  if (!headerValue) {
    return undefined;
  }
  const parsed = Number.parseInt(headerValue, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : undefined;
}

function safeStatusMessage(status: number, serverMessage?: string): string {
  if (status >= 500) {
    return 'Server error. Please try again in a moment.';
  }
  if (serverMessage && serverMessage.trim().length > 0) {
    return serverMessage;
  }
  if (status === 401) return 'Authentication required.';
  if (status === 403) return 'You do not have permission for this action.';
  if (status === 404) return 'Requested resource was not found.';
  if (status === 429) return 'Too many requests. Please slow down.';
  return `Request failed (${status}).`;
}

async function requestJson<T>(
  method: 'GET' | 'POST',
  path: string,
  body?: unknown,
  options: RequestOptions = {},
): Promise<T> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
  };

  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }

  let response: Response;
  try {
    response = await fetch(buildApiUrl(path), {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: options.signal,
    });
  } catch {
    throw new ApiClientError('Network error. Please check your connection.', 0);
  }

  const contentType = response.headers.get('content-type') ?? '';
  const isJson = contentType.includes('application/json');

  let parsedBody: unknown = null;
  if (isJson) {
    try {
      parsedBody = await response.json();
    } catch {
      parsedBody = null;
    }
  }

  if (!response.ok) {
    const errBody =
      typeof parsedBody === 'object' && parsedBody !== null
        ? (parsedBody as ApiErrorBody)
        : undefined;

    throw new ApiClientError(safeStatusMessage(response.status, errBody?.error), response.status, {
      details: errBody?.details,
      retryAfterSeconds: parseRetryAfter(
        response.headers.get('retry-after'),
        errBody?.retryAfterSeconds,
      ),
    });
  }

  if (!isJson || parsedBody === null) {
    throw new ApiClientError('Unexpected server response format.', response.status);
  }

  return parsedBody as T;
}

export function apiGet<T>(path: string, options?: RequestOptions): Promise<T> {
  return requestJson<T>('GET', path, undefined, options);
}

export function apiPost<T>(path: string, body?: unknown, options?: RequestOptions): Promise<T> {
  return requestJson<T>('POST', path, body ?? {}, options);
}
