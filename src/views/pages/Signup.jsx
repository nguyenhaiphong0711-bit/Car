import { signupSchema } from "../../validators/auth";
import { notify } from "../services/notifications";
import AuthFrame from "../components/AuthFrame";
import React, { useRef, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { api, setSession } from "../services/api";
export default function Signup() {
  const [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  const navigate = useNavigate();
  const inFlight = useRef(false);
  const [failed, setFailed] = useState(false);
  function reportError(message) {
    setFailed(true);
    setMessage(message);
    notify.error(message);
  }
  async function submit(e) {
    e.preventDefault();
    if (inFlight.current) return;
    const form = e.currentTarget;
    const { value: values, error } = signupSchema.validate(
      Object.fromEntries(new FormData(form)),
    );
    if (error) {
      reportError(error.details[0].message);
      form.elements.namedItem(error.details[0].path[0])?.focus();
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setFailed(false);
    setMessage("");
    try {
      const result = await api("/auth/signup", values);
      if (result.access_token) {
        setSession(result);
        let profile;
        try {
          ({ profile } = await api("/profile"));
        } catch {
          setSession(null);
          reportError(
            "Tài khoản đã được tạo nhưng chưa tải được hồ sơ. Vui lòng thử đăng nhập lại.",
          );
          return;
        }
        setSession({ ...result, profile });
        notify.success(
          result.message || "Đăng ký thành công. Bạn đã được đăng nhập.",
        );
        navigate("/parking");
      } else {
        const message =
          result.message ||
          "Yêu cầu đăng ký đã được gửi. Vui lòng kiểm tra email xác nhận tài khoản.";
        setMessage(message);
        notify.success(message);
      }
    } catch (e) {
      reportError(e.message || "Không thể đăng ký. Vui lòng thử lại.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  return (
    <AuthFrame title="Tạo tài khoản" signup>
      <form
        className="panel"
        onSubmit={submit}
        aria-busy={busy}
        onInvalid={(event) => {
          if (event.target === event.currentTarget.querySelector(":invalid"))
            reportError(
              event.target.validationMessage ||
                "Vui lòng kiểm tra thông tin đăng ký.",
            );
        }}
      >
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
          Tên đăng nhập hoặc Email
          <input
            name="email"
            type="text"
            required
            autoComplete="username"
            maxLength="254"
          />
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
        <button type="submit" disabled={busy}>
          {busy ? "Đang đăng ký…" : "Đăng ký"}
        </button>
        <p role={failed ? "alert" : "status"} aria-live="polite">
          {message}
        </p>
        <Link to="/login">Đã có tài khoản? Đăng nhập</Link>
      </form>
    </AuthFrame>
  );
}
