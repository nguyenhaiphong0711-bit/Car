import { database } from "../config/database.js";
export async function login(req, res) {
  const { email, password } = req.body || {};
  if (typeof email !== "string" || typeof password !== "string")
    return res.status(400).json({ error: "Thiếu email hoặc mật khẩu" });
  const { data, error } = await database().auth.signInWithPassword({
    email,
    password,
  });
  if (error)
    return res.status(401).json({ error: "Thông tin đăng nhập không hợp lệ" });
  res.json({
    access_token: data.session.access_token,
    refresh_token: data.session.refresh_token,
    user: data.user,
  });
}
export async function refresh(req, res) {
  const { refresh_token } = req.body || {};
  if (typeof refresh_token !== "string")
    return res.status(400).json({ error: "Thiếu refresh token" });
  const { data, error } = await database().auth.refreshSession({
    refresh_token,
  });
  if (error) return res.status(401).json({ error: "Phiên đăng nhập hết hạn" });
  res.json({
    access_token: data.session.access_token,
    refresh_token: data.session.refresh_token,
  });
}
