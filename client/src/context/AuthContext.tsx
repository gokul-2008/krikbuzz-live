import { useCallback, useMemo, useState, type ReactNode } from 'react';
import { apiPost } from '../services/apiClient';
import type { AuthResponse, LoginRequest, SafeUser, SignupRequest } from '../types/api';
import { AuthContext, type AuthContextValue } from './authContextObject';

const STORAGE_KEY = 'krikbuzz_auth_session';

interface StoredSession {
  token: string;
  user: SafeUser;
}

function isValidStoredUser(value: unknown): value is SafeUser {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const obj = value as Record<string, unknown>;
  return (
    typeof obj.id === 'string' &&
    typeof obj.name === 'string' &&
    typeof obj.email === 'string' &&
    (obj.role === 'FAN' || obj.role === 'ADMIN')
  );
}

function readStoredSession(): StoredSession | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) {
      return null;
    }
    const parsed = JSON.parse(raw) as unknown;
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      typeof (parsed as StoredSession).token === 'string' &&
      (parsed as StoredSession).token.length > 0 &&
      isValidStoredUser((parsed as StoredSession).user)
    ) {
      return {
        token: (parsed as StoredSession).token,
        user: {
          id: (parsed as StoredSession).user.id,
          name: (parsed as StoredSession).user.name,
          email: (parsed as StoredSession).user.email,
          role: (parsed as StoredSession).user.role,
          createdAt: (parsed as StoredSession).user.createdAt,
        },
      };
    }
  } catch {
    // Ignore corrupted storage entries
  }
  window.localStorage.removeItem(STORAGE_KEY);
  return null;
}

/**
 * Provides authentication state using the backend's JWT + SafeUser contract.
 *
 * Security note (XSS trade-off):
 * Storing the JWT in localStorage enables simple cross-origin Bearer requests
 * from Vercel to the separately hosted backend and survives page refreshes,
 * but means any XSS vulnerability could read the token. Always sanitize
 * rendered user content and avoid dangerouslySetInnerHTML.
 * Backend role enforcement (requireFreshRole) remains authoritative.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<StoredSession | null>(() => readStoredSession());

  const persistSession = useCallback((auth: AuthResponse) => {
    const safeUser: SafeUser = {
      id: auth.user.id,
      name: auth.user.name,
      email: auth.user.email,
      role: auth.user.role,
      createdAt: auth.user.createdAt,
    };
    const nextSession: StoredSession = { token: auth.token, user: safeUser };
    setSession(nextSession);
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(nextSession));
    return safeUser;
  }, []);

  const login = useCallback(
    async (credentials: LoginRequest): Promise<SafeUser> => {
      const response = await apiPost<AuthResponse>('/api/auth/login', {
        email: credentials.email.trim(),
        password: credentials.password,
      });
      return persistSession(response);
    },
    [persistSession],
  );

  const signup = useCallback(
    async (payload: SignupRequest): Promise<SafeUser> => {
      // Public signup never sends a role field; backend assigns FAN.
      const response = await apiPost<AuthResponse>('/api/auth/signup', {
        name: payload.name.trim(),
        email: payload.email.trim(),
        password: payload.password,
      });
      return persistSession(response);
    },
    [persistSession],
  );

  const logout = useCallback(() => {
    // Backend issues stateless JWTs without a logout/refresh endpoint;
    // clearing client state & storage ends the local session.
    setSession(null);
    window.localStorage.removeItem(STORAGE_KEY);
  }, []);

  const value = useMemo<AuthContextValue>(
    () => ({
      user: session?.user ?? null,
      token: session?.token ?? null,
      isAuthenticated: Boolean(session?.token && session?.user),
      isLoading: false,
      login,
      signup,
      logout,
    }),
    [session, login, signup, logout],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
