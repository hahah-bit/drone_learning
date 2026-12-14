import React, { createContext, useContext, useCallback, useEffect } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Navigate, useLocation } from "react-router-dom";
import { api, apiJson, ApiError, setCsrfToken } from "@drone/api-client";
import { clearUserLocalDrafts } from "./lib/draftDb";

export interface AuthUser {
  id: string;
  username: string;
}

interface AuthSessionData {
  user: AuthUser;
  csrf_token?: string;
}

interface AuthContextValue {
  user: AuthUser | null;
  loading: boolean;
  error: Error | null;
  login: (username: string, password: string) => Promise<AuthUser>;
  logout: () => Promise<void>;
  refreshAuth: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function normalizeSession(res: any): AuthSessionData | null {
  if (!res) return null;
  if (res.user && res.user.id) {
    return { user: { id: String(res.user.id), username: String(res.user.username) }, csrf_token: res.csrf_token };
  }
  if (res.id && res.username) {
    return { user: { id: String(res.id), username: String(res.username) }, csrf_token: res.csrf_token };
  }
  return null;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();

  const meQuery = useQuery<AuthSessionData | null, Error>({
    queryKey: ["auth", "me"],
    queryFn: async () => {
      try {
        const res = await api<any>("/api/v1/auth/me");
        const parsed = normalizeSession(res);
        if (parsed?.csrf_token) {
          setCsrfToken(parsed.csrf_token);
        }
        return parsed;
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          setCsrfToken("");
          return null;
        }
        throw err;
      }
    },
    retry: false,
    staleTime: 60_000,
  });

  useEffect(() => {
    if (meQuery.data?.csrf_token) {
      setCsrfToken(meQuery.data.csrf_token);
    }
  }, [meQuery.data?.csrf_token]);

  const login = useCallback(
    async (username: string, password: string): Promise<AuthUser> => {
      const res = await apiJson<any>("/api/v1/auth/login", "POST", {
        username: username.trim(),
        password,
      });
      const parsed = normalizeSession(res);
      if (!parsed) {
        throw new Error("登录响应格式无效");
      }
      if (parsed.csrf_token) {
        setCsrfToken(parsed.csrf_token);
      }
      // 注意：不能用 queryClient.clear()，它会移除 auth 查询对象，
      // 之后 setQueryData 建的是新查询，AuthProvider 的旧观察者收不到
      // 用户状态，登录成功也会被守卫弹回登录页（刷新才恢复）。
      queryClient.removeQueries({
        predicate: (query) => query.queryKey[0] !== "auth",
      });
      queryClient.setQueryData(["auth", "me"], parsed);
      return parsed.user;
    },
    [queryClient],
  );

  const logout = useCallback(async () => {
    const currentUserId = meQuery.data?.user?.id;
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
      queryClient.setQueryData(["auth", "me"], null);
    }
  }, [meQuery.data?.user?.id, queryClient]);

  const refreshAuth = useCallback(async () => {
    await queryClient.invalidateQueries({ queryKey: ["auth", "me"] });
  }, [queryClient]);

  return (
    <AuthContext.Provider
      value={{
        user: meQuery.data?.user ?? null,
        loading: meQuery.isLoading,
        error: meQuery.error ?? null,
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
          正在验证登录状态...
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="login-wrap">
        <div className="card panel" style={{ maxWidth: 420, textAlign: "center" }}>
          <h3 style={{ marginTop: 0 }}>无法连接到认证服务</h3>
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
