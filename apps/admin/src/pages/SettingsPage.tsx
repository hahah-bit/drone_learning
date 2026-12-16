import React, { useEffect, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Save, KeyRound } from "lucide-react";
import { api, apiJson, setCsrfToken } from "@drone/api-client";
import { ExpandableField, PageHeader, AlertBanner, LoadingState, ErrorState } from "../components";
import { formatDateTime, getErrorMessage } from "../lib/utils";
import { useAuth } from "../auth";

export function SettingsPage() {
  const queryClient = useQueryClient();
  const { mode } = useAuth();
  const passwordMode = mode === "password";

  const [siteName, setSiteName] = useState("");
  const [siteDescription, setSiteDescription] = useState("");
  const [featuredTutorial, setTutorial] = useState("");
  const [featuredIssue, setIssue] = useState("");
  const [showUpdates, setShowUpdates] = useState(true);
  const [showIssues, setShowIssues] = useState(true);
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsMsg, setSettingsMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const [oldPassword, setOldPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [changingPwd, setChangingPwd] = useState(false);
  const [pwdMsg, setPwdMsg] = useState<{ kind: "success" | "error"; text: string } | null>(null);

  const settingsQuery = useQuery<any>({
    queryKey: ["admin", "settings"],
    queryFn: () => api("/api/v1/admin/settings"),
  });

  const selectable = useQuery({
    queryKey: ["admin", "homepage-options"],
    queryFn: async () => {
      type Chapter = { documents: {title: string; slug: string; type: string}[]; children: Chapter[] };
      const response = await api<{courses: {chapters: Chapter[]}[]}>("/api/v1/public/navigation");
      function collect(chapter: Chapter): Chapter["documents"] {
        return chapter.documents.concat(chapter.children.flatMap(collect));
      }
      return response.courses.flatMap(course => course.chapters.flatMap(collect));
    },
  });

  useEffect(() => {
    if (!settingsQuery.data) return;
    const display = settingsQuery.data.display_settings ?? {};
    setTutorial(display.featured_tutorial ?? "");
    setIssue(display.featured_issue ?? "");
    setShowIssues(display.show_issues !== false);
    setShowUpdates(display.show_updates !== false);
    setSiteName(settingsQuery.data.site_name ?? "");
    setSiteDescription(settingsQuery.data.site_description ?? "");
  }, [settingsQuery.data]);

  async function handleSaveSettings(e: React.FormEvent) {
    e.preventDefault();
    if (!siteName.trim()) {
      setSettingsMsg({ kind: "error", text: "站名不能为空" });
      return;
    }
    setSavingSettings(true);
    setSettingsMsg(null);
    try {
      await apiJson("/api/v1/admin/settings", "PATCH", {
        site_name: siteName.trim(),
        site_description: siteDescription,
        display_settings: {
          ...settingsQuery.data?.display_settings,
          featured_tutorial: featuredTutorial,
          featured_issue: featuredIssue,
          show_issues: showIssues,
          show_updates: showUpdates,
        },
      });
      await queryClient.invalidateQueries({ queryKey: ["admin", "settings"] });
      setSettingsMsg({ kind: "success", text: "站点设置已保存" });
    } catch (err) {
      setSettingsMsg({ kind: "error", text: getErrorMessage(err, "保存站点设置失败") });
    } finally {
      setSavingSettings(false);
    }
  }

  async function handleChangePassword(e: React.FormEvent) {
    e.preventDefault();
    setPwdMsg(null);
    if (!oldPassword || !newPassword) {
      setPwdMsg({ kind: "error", text: "请填写当前密码和新密码" });
      return;
    }
    if (newPassword.length < 8) {
      setPwdMsg({ kind: "error", text: "新密码长度不能少于 8 位" });
      return;
    }
    if (newPassword !== confirmPassword) {
      setPwdMsg({ kind: "error", text: "两次输入的新密码不一致" });
      return;
    }
    setChangingPwd(true);
    try {
      const res = await apiJson<any>("/api/v1/auth/password", "POST", {
        old_password: oldPassword,
        new_password: newPassword,
      });
      if (res?.csrf_token) {
        setCsrfToken(res.csrf_token);
      }
      setOldPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setPwdMsg({
        kind: "success",
        text: "密码修改成功，其他设备会话已撤销，当前会话已自动刷新。",
      });
    } catch (err) {
      setPwdMsg({ kind: "error", text: getErrorMessage(err, "修改密码失败") });
    } finally {
      setChangingPwd(false);
    }
  }

  return (
    <div>
      <PageHeader title="站点设置" subtitle="修改公开站点基本信息" />

      <div className={passwordMode ? "grid-2" : undefined}>
        {/* 站点设置 */}
        <div className="panel">
          <h2 style={{ margin: "0 0 12px", fontSize: 16 }}>站点基本信息</h2>

          {settingsMsg && (
            <AlertBanner
              kind={settingsMsg.kind}
              message={settingsMsg.text}
              onClose={() => setSettingsMsg(null)}
            />
          )}

          {settingsQuery.isLoading ? (
            <LoadingState />
          ) : settingsQuery.isError ? (
            <ErrorState
              message={getErrorMessage(settingsQuery.error, "加载站点设置失败")}
              onRetry={() => settingsQuery.refetch()}
            />
          ) : (
            <form onSubmit={handleSaveSettings}>
              <div className="form-group">
                <label className="form-label" htmlFor="site-name">
                  网站名称 *
                </label>
                <ExpandableField
                  id="site-name"
                  className="input"
                  maxLength={150}
                  value={siteName}
                  onChange={(e) => setSiteName(e.target.value)}
                  disabled={savingSettings}
                  placeholder="例如：无人机从 0 到 1"
                />
              </div>

              <div className="form-group">
                <label className="form-label" htmlFor="site-desc">
                  网站说明
                </label>
                <ExpandableField
                  id="site-desc"
                  className="input"
                  rows={4}
                  value={siteDescription}
                  onChange={(e) => setSiteDescription(e.target.value)}
                  disabled={savingSettings}
                  placeholder="简要说明本教程网站的学习路线与内容定位"
                />
              </div>

              <h3>首页展示</h3>
              {selectable.error && <ErrorState message="读取公开内容失败" onRetry={() => selectable.refetch()} />}
              <div className="form-group">
                <label className="form-label" htmlFor="featured-tutorial">开始阅读时打开</label>
                <select className="input" id="featured-tutorial" value={featuredTutorial} onChange={e => setTutorial(e.target.value)}>
                  <option value="">按章节顺序打开第一篇教程</option>
                  {selectable.data?.filter(doc => doc.type === "workflow").map(doc =>
                    <option key={doc.slug} value={doc.slug}>{doc.title}</option>)}
                </select>
              </div>
              <div className="form-group">
                <label className="form-label" htmlFor="featured-issue">置顶问题</label>
                <select className="input" id="featured-issue" value={featuredIssue} onChange={e => setIssue(e.target.value)}>
                  <option value="">按发布时间排序</option>
                  {selectable.data?.filter(doc => doc.type === "issue").map(doc =>
                    <option key={doc.slug} value={doc.slug}>{doc.title}</option>)}
                </select>
              </div>
              <div className="form-group">
                <label><input type="checkbox" checked={showUpdates} onChange={e => setShowUpdates(e.target.checked)} /> 显示最近更新</label>
                <label><input type="checkbox" checked={showIssues} onChange={e => setShowIssues(e.target.checked)} /> 显示近期问题</label>
              </div>
              {settingsQuery.data?.updated_at && (
                <div className="small muted" style={{ marginBottom: 12 }}>
                  上次更新：{formatDateTime(settingsQuery.data.updated_at)}
                </div>
              )}

              <button type="submit" className="btn btn-primary btn-sm" disabled={savingSettings}>
                <Save size={14} />
                {savingSettings ? "保存中..." : "保存设置"}
              </button>
            </form>
          )}
        </div>

        {passwordMode && (
          <div className="panel">
            <h2 style={{ margin: "0 0 12px", fontSize: 16 }}>修改个人密码</h2>
            <p className="small muted" style={{ marginTop: 0, marginBottom: 14 }}>
              修改密码后将自动撤销其他登录会话，并轮换当前会话及 CSRF 令牌。
            </p>

            {pwdMsg && (
              <AlertBanner
                kind={pwdMsg.kind}
                message={pwdMsg.text}
                onClose={() => setPwdMsg(null)}
              />
            )}

            <form onSubmit={handleChangePassword}>
              <div className="form-group">
                <label className="form-label" htmlFor="old-pwd">
                  当前密码 *
                </label>
                <input
                  id="old-pwd"
                  className="input"
                  type="password"
                  autoComplete="current-password"
                  value={oldPassword}
                  onChange={(e) => setOldPassword(e.target.value)}
                  disabled={changingPwd}
                />
              </div>

              <div className="form-group">
                <label className="form-label" htmlFor="new-pwd">
                  新密码 *（至少 8 位）
                </label>
                <input
                  id="new-pwd"
                  className="input"
                  type="password"
                  autoComplete="new-password"
                  minLength={8}
                  maxLength={128}
                  value={newPassword}
                  onChange={(e) => setNewPassword(e.target.value)}
                  disabled={changingPwd}
                />
              </div>

              <div className="form-group">
                <label className="form-label" htmlFor="confirm-pwd">
                  确认新密码 *
                </label>
                <input
                  id="confirm-pwd"
                  className="input"
                  type="password"
                  autoComplete="new-password"
                  value={confirmPassword}
                  onChange={(e) => setConfirmPassword(e.target.value)}
                  disabled={changingPwd}
                />
              </div>

              <button type="submit" className="btn btn-primary btn-sm" disabled={changingPwd}>
                <KeyRound size={14} />
                {changingPwd ? "提交中..." : "修改密码"}
              </button>
            </form>
          </div>
        )}
      </div>
    </div>
  );
}
