import React, { useState } from "react";
import { Navigate, useLocation, useNavigate } from "react-router-dom";
import { Lock, LogIn } from "lucide-react";
import { RequireAuth, useAuth } from "../auth";
import { AlertBanner } from "../components";
import { getErrorMessage } from "../lib/utils";

export function LoginPage() {
  const { user, loading, error, login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  if (loading || error) {
    return <RequireAuth><Navigate to="/" replace /></RequireAuth>;
  }
  if (user) {
    return <Navigate to="/" replace />;
  }

  const fromPath = (location.state as any)?.from?.pathname || "/";

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!username.trim() || !password) {
      setErrorMsg("请输入用户名和密码");
      return;
    }
    setSubmitting(true);
    setErrorMsg(null);
    try {
      await login(username, password);
      setPassword("");
      navigate(fromPath === "/login" ? "/" : fromPath, { replace: true });
    } catch (err) {
      setErrorMsg(getErrorMessage(err, "登录失败，请检查用户名和密码"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="login-wrap">
      <div className="card login-card">
        <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
          <div
            style={{
              width: 38,
              height: 38,
              borderRadius: 10,
              background: "var(--accent-soft)",
              color: "var(--accent)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <Lock size={20} />
          </div>
          <div>
            <h1 style={{ margin: 0, fontSize: 19 }}>无人机教程管理端</h1>
            <div className="small muted">管理员登录</div>
          </div>
        </div>

        <p className="small muted" style={{ marginTop: 8, marginBottom: 18 }}>
          使用管理员账号登录后可编辑内容、管理资源和看板。
        </p>

        {errorMsg && (
          <AlertBanner kind="error" message={errorMsg} onClose={() => setErrorMsg(null)} />
        )}

        <form onSubmit={handleSubmit}>
          <div className="form-group">
            <label className="form-label" htmlFor="login-username">
              用户名
            </label>
            <input
              id="login-username"
              className="input"
              type="text"
              autoComplete="username"
              autoFocus
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              disabled={submitting}
              placeholder="请输入管理员用户名"
            />
          </div>

          <div className="form-group">
            <label className="form-label" htmlFor="login-password">
              密码
            </label>
            <input
              id="login-password"
              className="input"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={submitting}
              placeholder="请输入密码"
            />
          </div>

          <button
            type="submit"
            className="btn btn-primary"
            disabled={submitting}
            style={{ width: "100%", justifyContent: "center", marginTop: 6 }}
          >
            <LogIn size={16} />
            {submitting ? "正在登录..." : "登录"}
          </button>
        </form>
      </div>
    </div>
  );
}
