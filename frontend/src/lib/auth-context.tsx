"use client";

import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { ApiError, authApi, type User } from "./api";

type AuthState = { user: User | null; logout: () => Promise<void> };

const AuthContext = createContext<AuthState | null>(null);

/**
 * Loads the current user for the protected area. If the session is invalid or expired,
 * clears the cookie (so the proxy stops redirecting to /dashboard) and sends the user to /login.
 *
 * Always renders {children}: the pages under /dashboard must stay in the render tree during
 * prerendering (Cache Components validates them). `user` is null until /api/auth/me answers,
 * so components that show user details handle that state themselves. Data is still protected:
 * every API call is authenticated by Express.
 */
export function AuthProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    authApi
      .me()
      .then(({ user }) => !cancelled && setUser(user))
      .catch(async (err) => {
        if (cancelled) return;
        if (err instanceof ApiError && err.status === 401) {
          await authApi.logout().catch(() => {});
          router.replace("/login");
        } else {
          setError(err instanceof Error ? err.message : "Could not load your account");
        }
      });
    return () => {
      cancelled = true;
    };
  }, [router]);

  const logout = useCallback(async () => {
    await authApi.logout().catch(() => {});
    setUser(null); // never show the previous account if this tree is shown again after the next login
    router.replace("/login");
    router.refresh();
  }, [router]);

  return (
    <AuthContext.Provider value={{ user, logout }}>
      {error && (
        <div className="bg-red-50 px-4 py-2 text-center text-sm text-red-700 dark:bg-red-950 dark:text-red-300" role="alert">
          {error}
        </div>
      )}
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}
