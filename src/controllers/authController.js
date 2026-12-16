import { jwtSessionModel } from "../models/jwtSessionModel.js";
import { userModel } from "../models/userModel.js";
import { authService } from "../services/authService.js";
import {
  setRefreshCookie,
  clearRefreshCookie,
  refreshCookieName,
  assertCookieConfigured,
} from "../services/authCookieService.js";
function sendSession(res, result, status = 200) {
  setRefreshCookie(res, result.refreshToken, result.sessionExpires);
  return res.status(status).json(result.body);
}
export async function login(req, res) {
  authService.ensureConfigured();
  assertCookieConfigured();
  const { data, error } = await userModel.signIn(req.body);
  if (error || !data?.session)
    return res.status(401).json({ error: "Thông tin đăng nhập không hợp lệ" });
  return sendSession(res, await authService.issue(data));
}
export async function signup(req, res) {
  authService.ensureConfigured();
  assertCookieConfigured();
  const { data, error } = await userModel.signup(req.body);
  if (error)
    return res.status(400).json({
      error: "Không tạo được tài khoản. Kiểm tra thông tin hoặc thử lại sau.",
    });
  if (data.session) return sendSession(res, await authService.issue(data), 201);
  res.status(201).json({
    message: "Nếu thông tin hợp lệ, bạn sẽ nhận được email xác nhận tài khoản.",
  });
}
export async function refresh(req, res) {
  if (!req.cookies?.[refreshCookieName]) {
    return res.status(401).json({ error: "Chưa có phiên đăng nhập" });
  }
  try {
    assertCookieConfigured();
    return sendSession(
      res,
      await authService.refresh(req.cookies?.[refreshCookieName]),
    );
  } catch (error) {
    if (error.status === 401) clearRefreshCookie(res);
    throw error;
  }
}
export async function forgotPassword(req, res) {
  const { error } = await userModel.recover(req.body.email);
  if (error)
    return res.status(502).json({
      error: "Chưa gửi được yêu cầu khôi phục. Vui lòng thử lại sau.",
    });
  res.json({
    message: "Nếu email đã đăng ký, bạn sẽ nhận được hướng dẫn đổi mật khẩu.",
  });
}
export async function restoreSession(req, res) {
  authService.ensureConfigured();
  assertCookieConfigured();
  const { data, error } = await userModel.restore(req.body);
  if (error || !data?.session)
    return res
      .status(401)
      .json({ error: "Liên kết không hợp lệ hoặc đã hết hạn" });
  return sendSession(res, await authService.issue(data));
}
export async function changePassword(req, res) {
  assertCookieConfigured();
  const cookie = req.cookies?.[refreshCookieName];
  // Bind the refresh cookie to the authenticated Node session before rotating it.
  authService.refreshProviderToken(cookie, req.sessionId, req.user.id);
  const result = await authService.refresh(cookie);
  setRefreshCookie(res, result.refreshToken, result.sessionExpires);
  const providerAccess = authService.accessProviderToken(
    result.body.access_token,
    req.sessionId,
    req.user.id,
  );
  const providerRefresh = authService.refreshProviderToken(
    result.refreshToken,
    req.sessionId,
    req.user.id,
  );
  const { error } = await userModel.changePassword(
    { access_token: providerAccess, refresh_token: providerRefresh },
    req.body.password,
    req.user.id,
  );
  if (error)
    return res.status(400).json({
      error:
        "Không đổi được mật khẩu. Kiểm tra yêu cầu mật khẩu của tài khoản.",
    });
  res.json({ ...result.body, message: "Đã đổi mật khẩu." });
}
export async function logout(req, res) {
  await authService.logout(
    req.token,
    req.sessionId,
    req.cookies?.[refreshCookieName],
    req.user.id,
  );
  clearRefreshCookie(res);
  res.json({ ok: true });
}

export async function sessions(req, res) {
  const data = await jwtSessionModel.list(req.token);
  res.json({
    data: data.map((row) => ({ ...row, current: row.id === req.sessionId })),
  });
}
export async function revokeSession(req, res) {
  const found = await authService.revokeSession(
    req.token,
    req.body.sessionId,
    req.user.id,
  );
  if (!found)
    return res.status(404).json({ error: "Không tìm thấy phiên đăng nhập" });
  const current = req.body.sessionId === req.sessionId;
  if (current) clearRefreshCookie(res);
  res.json({ ok: true, current });
}
