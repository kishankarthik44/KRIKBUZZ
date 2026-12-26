import { useCallback, useEffect, useState } from 'react';
import type { AuthResponse, AuthUser } from '@shared/types';

const TOKEN_STORAGE_KEY = 'krikbuzz_auth_token';

export interface AuthActionError {
  message: string;
  status: number;
  code?: string;
}

export interface UseAuthResult {
  user: AuthUser | null;
  token: string | null;
  isLoading: boolean;
  login: (email: string, password: string) => Promise<void>;
  signup: (name: string, email: string, password: string) => Promise<void>;
  logout: () => void;
}

export function useAuth(): UseAuthResult {
  const [token, setToken] = useState<string | null>(() => {
    try {
      return window.localStorage.getItem(TOKEN_STORAGE_KEY);
    } catch {
      return null;
    }
  });
  const [user, setUser] = useState<AuthUser | null>(null);
  const [isLoading, setIsLoading] = useState<boolean>(() => Boolean(token));

  const persistSession = useCallback((nextToken: string, nextUser: AuthUser) => {
    setToken(nextToken);
    setUser(nextUser);
    try {
      window.localStorage.setItem(TOKEN_STORAGE_KEY, nextToken);
    } catch {
      // Ignore storage quota errors in restricted browsers.
    }
  }, []);

  const logout = useCallback(() => {
    setToken(null);
    setUser(null);
    try {
      window.localStorage.removeItem(TOKEN_STORAGE_KEY);
    } catch {
      // Ignore storage errors.
    }
  }, []);

  useEffect(() => {
    if (!token) {
      setUser(null);
      setIsLoading(false);
      return;
    }

    let cancelled = false;
    setIsLoading(true);

    async function verifySession(): Promise<void> {
      try {
        const res = await fetch('/api/auth/me', {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (cancelled) return;
        if (!res.ok) {
          logout();
          return;
        }
        const data = (await res.json()) as { user: AuthUser };
        setUser(data.user);
      } catch {
        // Keep token on transient network failure; user can retry when server returns.
      } finally {
        if (!cancelled) {
          setIsLoading(false);
        }
      }
    }

    void verifySession();
    return () => {
      cancelled = true;
    };
  }, [logout, token]);

  const login = useCallback(
    async (email: string, password: string) => {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password }),
      });

      const body = (await res.json().catch(() => ({}))) as Partial<AuthResponse> & {
        message?: string;
        error?: string;
      };

      if (!res.ok || !body.token || !body.user) {
        const err: AuthActionError = {
          status: res.status,
          code: body.error,
          message: body.message ?? 'Unable to sign in. Please check your credentials.',
        };
        throw err;
      }

      persistSession(body.token, body.user);
    },
    [persistSession],
  );

  const signup = useCallback(
    async (name: string, email: string, password: string) => {
      const res = await fetch('/api/auth/signup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, email, password }),
      });

      const body = (await res.json().catch(() => ({}))) as Partial<AuthResponse> & {
        message?: string;
        error?: string;
      };

      if (!res.ok || !body.token || !body.user) {
        const err: AuthActionError = {
          status: res.status,
          code: body.error,
          message: body.message ?? 'Unable to create account.',
        };
        throw err;
      }

      persistSession(body.token, body.user);
    },
    [persistSession],
  );

  return {
    user,
    token,
    isLoading,
    login,
    signup,
    logout,
  };
}
