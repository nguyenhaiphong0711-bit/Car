import React from "react";
import { NavLink, Routes, Route } from "react-router-dom";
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
  const admin = session?.profile?.role === "admin";
  const links = [
    ["/", "Tổng quan"],
    ["/parking", "Bãi đỗ của bạn"],
    ...(admin
      ? [
          ["/telemetry", "Cảm biến"],
          ["/sessions", "Phiên sạc toàn bãi"],
          ["/safety", "Cảnh báo"],
          ["/camera", "Camera AI"],
          ["/control", "Điều khiển"],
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
        {session && <button onClick={() => setSession(null)}>Đăng xuất</button>}
        <small>Giám sát bãi đỗ và sạc điện</small>
      </aside>
      <main>
        <header>TRUNG TÂM QUẢN LÝ BÃI ĐỖ & SẠC ĐIỆN</header>
        <Routes>
          <Route path="/" element={<Dashboard />} />
          <Route path="/login" element={<Login />} />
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
