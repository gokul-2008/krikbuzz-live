import { createContext } from 'react';
import type { LoginRequest, SafeUser, SignupRequest } from '../types/api';

export interface AuthContextValue {
  user: SafeUser | null;
  token: string | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  login: (credentials: LoginRequest) => Promise<SafeUser>;
  signup: (payload: SignupRequest) => Promise<SafeUser>;
  logout: () => void;
}

export const AuthContext = createContext<AuthContextValue | null>(null);
