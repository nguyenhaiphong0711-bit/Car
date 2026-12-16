import React from "react";
import { Navigate, useLocation } from "react-router-dom";
import { useSession } from "../hooks/useSession";
export default function RequireAuth({ children, admin = false }) {
  const session = useSession();
  const location = useLocation();
  if (!session)
    return <Navigate to="/login" replace state={{ from: location.pathname }} />;
  if (admin && session.profile?.role !== "admin")
    return (
      <section className="panel">
        <h1>Quyền truy cập</h1>
        <p>Trang này yêu cầu tài khoản quản trị.</p>
      </section>
    );
  return children;
}
