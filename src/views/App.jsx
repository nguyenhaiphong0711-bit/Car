import Alerts from "./pages/Alerts";
import Commands from "./pages/Commands";
import Users from "./pages/Users";
import ParkingMap from "./pages/ParkingMap";
import { useAlerts } from "./hooks/useAlerts";
import Signup from "./pages/Signup";
import ForgotPassword from "./pages/ForgotPassword";
import AuthCallback from "./pages/AuthCallback";
import ChangePassword from "./pages/ChangePassword";
import { api, restoreSession, completeAuthCallback } from "./services/api";
import React, { useEffect, useState } from "react";
import { NavLink, Routes, Route, useLocation } from "react-router-dom";
import Dashboard from "./pages/Dashboard";
import History from "./pages/History";
import Login from "./pages/Login";
import Control from "./pages/Control";
import Parking from "./pages/Parking";
import Profile from "./pages/Profile";
import Camera from "./pages/Camera";
import RequireAuth from "./components/RequireAuth";
import { useSession } from "./hooks/useSession";
import { setSession } from "./services/api";
export default function App() {
  const session = useSession();
  const location = useLocation();
  const [logoutError, setLogoutError] = useState("");
  useEffect(() => {
    if (location.pathname === "/auth/callback") completeAuthCallback();
    else restoreSession();
  }, []);
  useAlerts();
  const admin = session?.profile?.role === "admin";
  const links = [
    ["/", "Tổng quan"],
    ["/parking", "Bãi đỗ của bạn"],
    ["/map", "Sơ đồ ô đỗ"],
    ...(session ? [["/alerts", "Thông báo"]] : []),
    ...(admin
      ? [
          ["/telemetry", "Cảm biến"],
          ["/sessions", "Phiên sạc toàn bãi"],
          ["/safety", "Cảnh báo"],
          ["/camera", "Camera AI"],
          ["/control", "Điều khiển"],
          ["/commands", "Đối chiếu lệnh"],
          ["/users", "Tài khoản"],
        ]
      : []),
    [session ? "/profile" : "/login", session ? "Hồ sơ" : "Đăng nhập"],
  ];
  return (
    <div className="layout">
      <aside>
        <div className="brand">
          SEPCS<span>Smart EV Parking</span>
        </div>
        <nav>
          {links.map(([path, name]) => (
            <NavLink key={path} to={path} end>
              {name}
            </NavLink>
          ))}
        </nav>
        {session && (
          <button
            onClick={async () => {
              try {
                await api("/auth/logout", {});
                setSession(null);
                setLogoutError("");
              } catch (error) {
                setLogoutError(error.message);
              }
            }}
          >
            Đăng xuất
          </button>
        )}
        {logoutError && <p role="alert">{logoutError}</p>}
        <small>Giám sát bãi đỗ và sạc điện</small>
      </aside>
      <main>
        <header>TRUNG TÂM QUẢN LÝ BÃI ĐỖ & SẠC ĐIỆN</header>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/map" element={<ParkingMap />} />
          <Route
            path="/alerts"
            element={
              <RequireAuth>
                <Alerts />
              </RequireAuth>
            }
          />
          <Route
            path="/commands"
            element={
              <RequireAuth admin>
                <Commands />
              </RequireAuth>
            }
          />
          <Route
            path="/users"
            element={
              <RequireAuth admin>
                <Users />
              </RequireAuth>
            }
          />
          <Route path="/login" element={<Login />} />
          <Route path="/signup" element={<Signup />} />
          <Route path="/forgot-password" element={<ForgotPassword />} />
          <Route path="/auth/callback" element={<AuthCallback />} />
          <Route
            path="/password"
            element={
              <RequireAuth>
                <ChangePassword />
              </RequireAuth>
            }
          />
          <Route
            path="/parking"
            element={
              <RequireAuth>
                <Parking />
              </RequireAuth>
            }
          />
          <Route
            path="/profile"
            element={
              <RequireAuth>
                <Profile />
              </RequireAuth>
            }
          />
          {["telemetry", "sessions", "safety"].map((kind, i) => (
            <Route
              key={kind}
              path={"/" + kind}
              element={
                <RequireAuth admin>
                  <History
                    kind={kind}
                    title={
                      [
                        "Dữ liệu cảm biến",
                        "Lịch sử phiên sạc toàn bãi",
                        "Cảnh báo an toàn",
                      ][i]
                    }
                  />
                </RequireAuth>
              }
            />
          ))}
          <Route
            path="/control"
            element={
              <RequireAuth admin>
                <Control />
              </RequireAuth>
            }
          />
          <Route
            path="/camera"
            element={
              <RequireAuth admin>
                <Camera />
              </RequireAuth>
            }
          />
          <Route path="*" element={<h1>Không tìm thấy trang</h1>} />
        </Routes>
      </main>
    </div>
  );
}
