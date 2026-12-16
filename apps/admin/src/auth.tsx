import React, { createContext, useContext, useCallback } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Navigate, useLocation } from "react-router-dom";
import { apiJson, setCsrfToken } from "@drone/api-client";
import { clearUserLocalDrafts } from "./lib/draftDb";

export interface AuthUser {
  id: string;
  username: string;
}

interface AuthSessionData {
  user: AuthUser;
  csrf_token: string;
}

interface AdminSession {
  mode: "gateway" | "password";
  session: AuthSessionData | null;
}

interface AuthContextValue {
  mode: AdminSession["mode"] | undefined;
  user: AuthUser | null;
  loading: boolean;
  error: Error | null;
  login: (username: string, password: string) => Promise<AuthUser>;
  logout: () => Promise<void>;
  refreshAuth: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const authQueryKey = ["auth", "session"] as const;

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();

  const sessionQuery = useQuery({
    queryKey: authQueryKey,
    queryFn: async () => {
      const result = await apiJson<AdminSession>("/api/v1/auth/session", "POST");
      setCsrfToken(result.session?.csrf_token ?? "");
      return result;
    },
    staleTime: 60_000,
    refetchOnWindowFocus: true,
  });

  const login = useCallback(
    async (username: string, password: string): Promise<AuthUser> => {
      await queryClient.cancelQueries({ queryKey: authQueryKey });
      const session = await apiJson<AuthSessionData>("/api/v1/auth/login", "POST", {
        username: username.trim(),
        password,
      });
      setCsrfToken(session.csrf_token);
      queryClient.removeQueries({
        predicate: (query) => query.queryKey[0] !== "auth",
      });
      queryClient.setQueryData<AdminSession>(authQueryKey, { mode: "password", session });
      return session.user;
    },
    [queryClient],
  );

  const logout = useCallback(async () => {
    const currentUserId = sessionQuery.data?.session?.user.id;
    await queryClient.cancelQueries({ queryKey: authQueryKey });
    try {
      await apiJson("/api/v1/auth/logout", "POST");
    } catch {
      // 即便服务端会话已过期，前端仍继续清理本地状态
    } finally {
      setCsrfToken("");
      if (currentUserId) {
        await clearUserLocalDrafts(currentUserId);
      }
      queryClient.removeQueries({
        predicate: (query) => query.queryKey[0] !== "auth",
      });
      queryClient.setQueryData<AdminSession>(authQueryKey, { mode: "password", session: null });
    }
  }, [sessionQuery.data?.session?.user.id, queryClient]);

  const refreshAuth = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: authQueryKey });
  }, [queryClient]);

  return (
    <AuthContext.Provider
      value={{
        mode: sessionQuery.data?.mode,
        user: sessionQuery.data?.session?.user ?? null,
        loading: sessionQuery.isPending,
        error: sessionQuery.data ? null : sessionQuery.error,
        login,
        logout,
        refreshAuth,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}

export function RequireAuth({ children }: { children: React.ReactNode }) {
  const { user, loading, error, refreshAuth } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="login-wrap">
        <div className="card panel" style={{ textAlign: "center", minWidth: 260 }}>
          正在连接管理端…
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="login-wrap">
        <div className="card panel" style={{ maxWidth: 420, textAlign: "center" }}>
          <h3 style={{ marginTop: 0 }}>无法连接到管理端</h3>
          <p className="muted small">{error.message}</p>
          <button type="button" className="btn btn-primary" onClick={() => refreshAuth()}>
            重试
          </button>
        </div>
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  return <>{children}</>;
}
