import React, { useState } from "react";
import { Link, NavLink, Navigate, Outlet, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import {
  ArrowUpRight, Bot, ChevronRight, BookOpen, Drone, FileText, Library, Globe, Image,
  Kanban, LayoutDashboard, LogOut, Menu, PanelLeft, Radar, Route as RouteIcon, Search, Settings,
} from "lucide-react";
import { RequireAuth, useAuth } from "./auth";
import { LoginPage } from "./pages/LoginPage";
import { OverviewPage } from "./pages/OverviewPage";
import { ContentListPage } from "./pages/ContentListPage";
import { ChaptersPage } from "./pages/ChaptersPage";
import { MediaPage } from "./pages/MediaPage";
import { BoardsPage } from "./pages/BoardsPage";
import { ResourcesPage } from "./pages/ResourcesPage";
import { CollectorsPage } from "./pages/CollectorsPage";
import { SettingsPage } from "./pages/SettingsPage";
import { BoardInbox } from "./pages/BoardInbox";

const AssistantPage = React.lazy(() => import("./pages/AssistantPage").then(m => ({ default: m.AssistantPage })));
const ContentEditPage = React.lazy(() => import("./pages/ContentEditPage").then(m => ({ default: m.ContentEditPage })));
const BoardDetailPage = React.lazy(() => import("./pages/BoardDetailPage").then(m => ({ default: m.BoardDetailPage })));
const FlowPage = React.lazy(() => import("./pages/FlowPage").then(m => ({ default: m.FlowPage })));
const AssemblyPage = React.lazy(() => import("./pages/AssemblyPage"));

const sections = [
  { to: "/", label: "概览", icon: LayoutDashboard, page: OverviewPage },
  { to: "/content", label: "内容", icon: FileText, page: ContentListPage },
  { to: "/chapters", label: "书架", icon: Library, page: ChaptersPage },
  { to: "/flows", label: "流程", icon: RouteIcon, page: FlowPage },
  { to: "/assembly", label: "无人机组装", icon: Drone, page: AssemblyPage },
  { to: "/media", label: "媒体", icon: Image, page: MediaPage },
  { to: "/boards", label: "TB 看板", icon: Kanban, page: BoardsPage },
  { to: "/assistant", label: "无所不知得范爸爸", icon: Bot, page: AssistantPage },
  { to: "/resources", label: "资源", icon: Globe, page: ResourcesPage },
  { to: "/collectors", label: "采集", icon: Radar, page: CollectorsPage },
  { to: "/settings", label: "设置", icon: Settings, page: SettingsPage },
];
const workspaceCount = sections.findIndex(section => section.to === "/resources");

function AdminLayout() {
  const { mode, user, logout } = useAuth();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const [compact, setCompact] = useState(false);
  const [assemblyCompact, setAssemblyCompact] = useState(true);
  const inAssembly = pathname === "/assembly";
  const [drawer, setDrawer] = useState(false);
  const current = sections.find(s => pathname === s.to || pathname.startsWith(s.to + "/"));
  const toggle = () => (inAssembly ? setAssemblyCompact : setCompact)(prev => !prev);
  const publicUrl = import.meta.env.DEV ? "http://" + location.hostname + ":3000/" : "/";
  return (
    <div className={["deck", "workbench", (inAssembly ? assemblyCompact : compact) && "compact", drawer && "drawer-open"].filter(Boolean).join(" ")}
      onKeyDown={e => { if (e.key === "Escape") setDrawer(false); }}>
      <aside className="rail" aria-label="快捷导航">
        <div className="rail-dark">
          <Link className="rail-action rail-brand" aria-label="管理首页" to="/"><BookOpen size={24} /></Link>
          {sections.slice(0, workspaceCount).map(({ to, label, icon: Icon }) =>
            <NavLink key={to} to={to} end={to === "/"} className="rail-action" aria-label={"打开" + label}>
              <Icon size={18} strokeWidth={1.6} />
            </NavLink>)}
        </div>
        <div className="rail-spine" aria-hidden="true">LIBRARY</div>
        <button className="rail-action rail-foot" onClick={toggle} aria-label="切换侧栏"><PanelLeft size={18} /></button>
      </aside>
      {drawer && <button className="drawer-shade" aria-label="关闭导航" onClick={() => setDrawer(false)} />}
      <aside className="atlas">
        <Link className="atlas-brand" to="/" onClick={() => setDrawer(false)}>
          <span className="icon-tile"><BookOpen size={22} /></span><span>学习书架<small>管理工作台</small></span>
        </Link>
        <form className="atlas-search" onSubmit={e => {
          e.preventDefault();
          const query = new FormData(e.currentTarget).get("q");
          navigate("/content?q=" + encodeURIComponent(String(query || "")));
          setDrawer(false);
        }}>
          <Search size={15} /><input name="q" type="search" placeholder="搜索内容" aria-label="搜索内容" />
        </form>
        <nav aria-label="主导航" onClick={() => setDrawer(false)}>
          {sections.map(({ to, label, icon: Icon }, i) => (
            <React.Fragment key={to}>
              {i === 0 && <p className="atlas-label">工作空间</p>}
              {i === workspaceCount && <><div className="atlas-rule" /><p className="atlas-label">站点管理</p></>}
              <NavLink className="atlas-item" to={to} end={to === "/"}>
                <Icon size={16} strokeWidth={1.7} />{label}
              </NavLink>
            </React.Fragment>
          ))}
        </nav>
        <div className="atlas-bottom">
          <a className="atlas-item" href={publicUrl}>浏览展示端<small><ArrowUpRight size={16} /></small></a>
          {mode === "password" && <button className="atlas-item" onClick={async () => {
            await logout();
            navigate("/login", { replace: true });
          }}><LogOut size={15} />退出 {user?.username}</button>}
        </div>
      </aside>
      <div className="desk">
        <header className="desk-head">
          <div className="desk-path">
            <button className="desk-menu" onClick={() => setDrawer(true)} aria-label="打开导航"><Menu size={21} /></button>
            <button className="desktop-collapse" onClick={toggle} aria-label="折叠导航"><PanelLeft size={16} /></button>
            <Link className="desk-parent" to="/">管理工作台</Link><ChevronRight className="desk-parent" size={13} />
            <strong>{current?.label}</strong>
          </div>
          <div className="desk-commands"><BoardInbox /></div>
        </header>
        <main className="admin-main"><React.Suspense fallback={<p role="status">正在加载…</p>}><Outlet /></React.Suspense></main>
      </div>
    </div>
  );
}

export function App() {
  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route element={<RequireAuth><AdminLayout /></RequireAuth>}>
        {sections.map(({to, page: Page}) => <Route key={to} path={to} element={<Page />} />)}
        <Route path="/content/:id" element={<ContentEditPage />} />
        <Route path="/boards/:id" element={<BoardDetailPage />} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Route>
    </Routes>
  );
}

export default App;
