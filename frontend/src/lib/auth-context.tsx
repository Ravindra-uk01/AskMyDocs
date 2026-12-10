"use client";

import { useRouter } from "next/navigation";
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { ApiError, authApi, type User } from "./api";

type AuthState = { user: User; logout: () => Promise<void> };

const AuthContext = createContext<AuthState | null>(null);

/**
 * Loads the current user for the protected area. If the session is invalid or expired,
 * clears the cookie (so the proxy stops redirecting to /dashboard) and sends the user to /login.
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
    router.replace("/login");
    router.refresh();
  }, [router]);

  if (error) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-sm text-red-600" role="alert">
        {error}
      </div>
    );
  }
  if (!user) {
    return (
      <div className="flex flex-1 items-center justify-center p-8 text-sm text-zinc-500" aria-busy="true">
        Loading…
      </div>
    );
  }
  return <AuthContext.Provider value={{ user, logout }}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside <AuthProvider>");
  return ctx;
}
