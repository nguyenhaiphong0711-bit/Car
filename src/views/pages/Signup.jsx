import AuthFrame from "../components/AuthFrame";
import React, { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, setSession } from "../services/api";
export default function Signup() {
  const [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    try {
      const result = await api(
        "/auth/signup",
        Object.fromEntries(new FormData(e.currentTarget)),
      );
      if (result.access_token) {
        setSession(result);
        const { profile } = await api("/profile");
        setSession({ ...result, profile });
        navigate("/parking");
      } else setMessage(result.message);
    } catch (e) {
      setMessage(e.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <AuthFrame title="Tạo tài khoản" signup>
      <form className="panel" onSubmit={submit}>
        <label>
          Họ và tên
          <input
            name="full_name"
            maxLength="120"
            required
            autoComplete="name"
          />
        </label>
        <label>
          Email
          <input name="email" type="email" required autoComplete="email" />
        </label>
        <label>
          Mật khẩu
          <input
            name="password"
            type="password"
            minLength="6"
            maxLength="128"
            required
            autoComplete="new-password"
          />
        </label>
        <label>
          Nhập lại mật khẩu
          <input
            name="confirm_password"
            type="password"
            required
            autoComplete="new-password"
          />
        </label>
        <button disabled={busy}>Đăng ký</button>
        <p role="status">{message}</p>
        <Link to="/login">Đã có tài khoản? Đăng nhập</Link>
      </form>
    </AuthFrame>
  );
}
