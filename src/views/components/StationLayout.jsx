import React, { useEffect, useState } from "react";
import { NavLink, Link, useLocation } from "react-router-dom";
import { api, setSession } from "../services/api";
import { useSession } from "../hooks/useSession";
import { useDeviceState } from "../hooks/useDeviceState";
const Bolt = () => (
  <span className="brand-mark" aria-hidden="true">
    <svg viewBox="0 0 24 24" width="14" height="14">
      <path
        d="M13.8 2L4.5 13.2h6.3L9.6 22l9.9-11.4h-6.4L13.8 2z"
        fill="currentColor"
      />
    </svg>
  </span>
);
export default function StationLayout({ children }) {
  const session = useSession(),
    location = useLocation(),
    device = useDeviceState();
  const [open, setOpen] = useState(false),
    [error, setError] = useState("");
  const [theme, setTheme] = useState(() =>
    localStorage.getItem("sepcs_theme") === "light" ? "light" : "dark",
  );
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem("sepcs_theme", theme);
  }, [theme]);
  useEffect(() => {
    setOpen(false);
  }, [location.pathname]);
  useEffect(() => {
    if (!open) return;
    const close = (e) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("keydown", close);
    return () => document.removeEventListener("keydown", close);
  }, [open]);
  const admin = session?.profile?.role === "admin";
  const links = [
    ["/about", "Giới thiệu"],
    ["/", "Bãi đỗ"],
    ...(admin
      ? [
          ["/telemetry", "Cảm biến"],
          ["/control", "Điều khiển"],
          ["/safety", "An toàn"],
        ]
      : []),
    ...(session ? [["/history", "Lịch sử"]] : []),
    ...(admin ? [["/simulate", "Mô phỏng"]] : []),
  ];
  const extras = admin
    ? [
        ["/sessions", "Phiên sạc toàn bãi"],
        ["/camera", "Camera AI"],
        ["/commands", "Đối chiếu lệnh"],
        ["/users", "Tài khoản"],
      ]
    : [];
  const free = device.online
    ? device.payload?.slots?.filter((s) => s.status === "EMPTY").length
    : null;
  const label = links.find(([p]) => p === location.pathname)?.[1] || "SEPCS";
  async function logout() {
    try {
      await api("/auth/logout", {});
      setSession(null);
      setError("");
    } catch (e) {
      setError(e.message);
    }
  }
  const nav = (drawer = false) =>
    links.map(([to, text]) => (
      <NavLink
        key={to}
        to={to}
        end
        className={({ isActive }) =>
          (drawer ? "drawer-item" : "nav-tab") + (isActive ? " is-active" : "")
        }
      >
        {text}
      </NavLink>
    ));
  return (
    <>
      <a href="#main-content" className="skip-link">
        Bỏ qua tới nội dung
      </a>
      <header className="topbar">
        <div className="wrap topbar-row">
          <button
            className="mobile-menu-btn"
            aria-label="Mở menu điều hướng"
            aria-expanded={open}
            aria-controls="mobile-drawer"
            onClick={() => setOpen(!open)}
          >
            ☰
          </button>
          <Link to="/" className="brand" translate="no">
            <Bolt />
            <span className="brand-name">SEPCS</span>
          </Link>
          <span className="mobile-cur-page">{label}</span>
          <nav className="nav-tabs" aria-label="Điều hướng chính">
            {nav()}
          </nav>
          <div className="topbar-actions">
            <div className="live-status" aria-live="polite">
              <span className="live-dot" aria-hidden="true" />
              <span>
                {device.online
                  ? `${device.payload?.priorityLevel || "Trực tuyến"} · ${free ?? "—"}/4 trống`
                  : "Chờ kết nối"}
              </span>
            </div>
            <Link
              to={session ? "/alerts" : "/login"}
              className="notif-bell-btn"
              aria-label="Thông báo sự cố"
            >
              <svg
                viewBox="0 0 24 24"
                width="18"
                height="18"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
              >
                <path d="M18 8a6 6 0 0 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M14 21h-4" />
              </svg>
            </Link>
            <Link
              to={session ? "/profile" : "/login"}
              className="auth-btn"
              aria-label={session ? "Hồ sơ" : "Sign In · Đăng nhập"}
            >
              <svg
                viewBox="0 0 24 24"
                width="20"
                height="20"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.6"
              >
                <circle cx="12" cy="12" r="10" />
                <circle cx="12" cy="9.2" r="2.7" />
                <path d="M6.3 20L8.4 14.6H15.6L17.7 20" />
              </svg>
              <span>
                {session ? session.profile?.full_name || "Hồ sơ" : "Sign In"}
              </span>
            </Link>
            <button
              className="theme-btn"
              aria-label="Chuyển giao diện Sáng / Tối"
              aria-pressed={theme === "light"}
              onClick={() => setTheme(theme === "dark" ? "light" : "dark")}
            >
              <span className="theme-icon" aria-hidden="true" />
              <span>{theme === "dark" ? "Sáng" : "Tối"}</span>
            </button>
          </div>
        </div>
      </header>
      <div
        className={"mobile-drawer-backdrop" + (open ? " is-open" : "")}
        onClick={() => setOpen(false)}
        aria-hidden="true"
      />
      <aside
        id="mobile-drawer"
        className={"mobile-drawer" + (open ? " is-open" : "")}
        aria-label="Menu điều hướng di động"
        aria-hidden={!open}
        inert={!open}
      >
        <div className="drawer-head">
          <span className="drawer-brand">
            <Bolt />
            SEPCS
          </span>
          <button
            className="drawer-close-btn"
            aria-label="Đóng menu"
            onClick={() => setOpen(false)}
          >
            ×
          </button>
        </div>
        <nav className="drawer-nav" aria-label="Danh mục trang">
          {nav(true)}
          {extras.map(([p, t]) => (
            <Link className="drawer-item" to={p} key={p}>
              {t}
            </Link>
          ))}
        </nav>
        <div className="drawer-foot">
          <div className="drawer-role-pill">
            Chế độ: {admin ? "Admin" : session ? "User" : "Khách (Guest)"}
          </div>
          <Link
            className="btn btn-nv btn-sm"
            to={session ? "/profile" : "/login"}
          >
            {session ? "Hồ sơ" : "Sign In / Đăng ký"}
          </Link>
        </div>
      </aside>
      {device.online &&
        (device.payload?.emergency ||
          device.payload?.latched ||
          device.payload?.priorityLevel === "P0") && (
          <div className="alert-bar" role="alert">
            <div className="wrap alert-row">
              <div className="alert-copy">
                <span className="alert-tag">CẢNH BÁO AN TOÀN</span>
                <span>
                  {device.payload?.priorityReason ||
                    "Thiết bị đang khóa an toàn"}
                </span>
              </div>
              {admin && (
                <Link to="/safety" className="btn btn-nv btn-sm">
                  Mở An toàn
                </Link>
              )}
            </div>
          </div>
        )}
      <main id="main-content">
        {[
          "/",
          "/parking",
          "/map",
          "/about",
          "/control",
          "/safety",
          "/telemetry",
          "/history",
          "/simulate",
        ].includes(location.pathname) ? (
          children
        ) : (
          <section className="page-view">
            <div className="wrap mvc-content">{children}</div>
          </section>
        )}
      </main>
      <footer className="site-footer">
        <div className="wrap footer-row">
          <div className="footer-brand">
            <Bolt />
            <span>SEPCS</span>
          </div>
          <div className="mvc-footer">
            {extras.map(([p, t]) => (
              <Link to={p} key={p}>
                {t}
              </Link>
            ))}
            {session && (
              <button className="btn btn-outline btn-sm" onClick={logout}>
                Đăng xuất
              </button>
            )}
            {error && <p role="alert">{error}</p>}
          </div>
        </div>
      </footer>
    </>
  );
}
