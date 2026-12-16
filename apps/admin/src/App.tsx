import React, { useState } from "react";
import { NavLink, Navigate, Outlet, Route, Routes, useNavigate } from "react-router-dom";
import {
  LayoutDashboard,
  FileText,
  FolderTree,
  Image,
  Kanban,
  Globe,
  Radar,
  Settings,
  LogOut,
  User as UserIcon,
} from "lucide-react";
import { RequireAuth, useAuth } from "./auth";
import { LoginPage } from "./pages/LoginPage";
import { OverviewPage } from "./pages/OverviewPage";
import { ContentListPage } from "./pages/ContentListPage";
import { ContentEditPage } from "./pages/ContentEditPage";
import { ChaptersPage } from "./pages/ChaptersPage";
import { MediaPage } from "./pages/MediaPage";
import { BoardsPage } from "./pages/BoardsPage";
import { BoardDetailPage } from "./pages/BoardDetailPage";
import { ResourcesPage } from "./pages/ResourcesPage";
import { CollectorsPage } from "./pages/CollectorsPage";
import { SettingsPage } from "./pages/SettingsPage";

const NAV_ITEMS = [
  { to: "/", label: "概览", icon: LayoutDashboard, end: true },
  { to: "/content", label: "内容", icon: FileText, end: false },
  { to: "/chapters", label: "章节", icon: FolderTree, end: false },
  { to: "/media", label: "媒体", icon: Image, end: false },
  { to: "/boards", label: "看板", icon: Kanban, end: false },
  { to: "/resources", label: "资源", icon: Globe, end: false },
  { to: "/collectors", label: "采集", icon: Radar, end: false },
  { to: "/settings", label: "设置", icon: Settings, end: false },
];

function AdminLayout() {
  const { mode, user, logout } = useAuth();
  const navigate = useNavigate();
  const [loggingOut, setLoggingOut] = useState(false);

  async function handleLogout() {
    if (loggingOut) return;
    setLoggingOut(true);
    try {
      await logout();
      navigate("/login", { replace: true });
    } finally {
      setLoggingOut(false);
    }
  }

  return (
    <div className="admin-shell">
      <header className="glass admin-topbar">
        <div className="admin-topbar-inner">
          <NavLink to="/" className="admin-brand" end>
            无人机教程管理端
          </NavLink>

          <nav className="admin-nav" aria-label="主导航">
            {NAV_ITEMS.map((item) => {
              const Icon = item.icon;
              return (
                <NavLink
                  key={item.to}
                  to={item.to}
                  end={item.end}
                  className={({ isActive }) => `admin-nav-link ${isActive ? "active" : ""}`}
                >
                  <Icon size={15} />
                  <span>{item.label}</span>
                </NavLink>
              );
            })}
          </nav>

          {mode === "password" && (
            <div className="admin-user-bar">
              {user && (
                <span className="admin-username" title="当前登录管理员">
                  <UserIcon size={13} />
                  {user.username}
                </span>
              )}
              <button
                type="button"
                className="btn btn-sm"
                disabled={loggingOut}
                onClick={() => handleLogout()}
              >
                <LogOut size={14} />
                {loggingOut ? "退出中..." : "退出"}
              </button>
            </div>
          )}
        </div>
      </header>

      <main className="admin-main">
        <Outlet />
      </main>
    </div>
  );
}

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route
        element={
          <RequireAuth>
            <AdminLayout />
          </RequireAuth>
        }
      >
        <Route path="/" element={<OverviewPage />} />
        <Route path="/content" element={<ContentListPage />} />
        <Route path="/content/:id" element={<ContentEditPage />} />
        <Route path="/chapters" element={<ChaptersPage />} />
        <Route path="/media" element={<MediaPage />} />
        <Route path="/boards" element={<BoardsPage />} />
        <Route path="/boards/:id" element={<BoardDetailPage />} />
        <Route path="/resources" element={<ResourcesPage />} />
        <Route path="/collectors" element={<CollectorsPage />} />
        <Route path="/settings" element={<SettingsPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

export default App;
