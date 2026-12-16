import { userModel } from "../models/userModel.js";
export async function login(req, res) {
  const { email, password } = req.body || {};
  if (typeof email !== "string" || typeof password !== "string")
    return res.status(400).json({ error: "Thiếu email hoặc mật khẩu" });
  const { data, error } = await userModel.signIn({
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
  const { data, error } = await userModel.refresh(refresh_token);
  if (error) return res.status(401).json({ error: "Phiên đăng nhập hết hạn" });
  res.json({
    access_token: data.session.access_token,
    refresh_token: data.session.refresh_token,
  });
}

function sessionResponse(data) {
  return {
    access_token: data.session.access_token,
    refresh_token: data.session.refresh_token,
    user: data.user,
  };
}
export async function signup(req, res) {
  const { data, error } = await userModel.signup(req.body);
  if (error)
    return res.status(400).json({
      error: "Không tạo được tài khoản. Kiểm tra thông tin hoặc thử lại sau.",
    });
  res.status(201).json(
    data.session
      ? sessionResponse(data)
      : {
          message:
            "Nếu thông tin hợp lệ, bạn sẽ nhận được email xác nhận tài khoản.",
        },
  );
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
  const { data, error } = await userModel.restore(req.body);
  if (error || !data?.session)
    return res
      .status(401)
      .json({ error: "Liên kết không hợp lệ hoặc đã hết hạn" });
  res.json(sessionResponse(data));
}
export async function changePassword(req, res) {
  const { error, session } = await userModel.changePassword(
    { access_token: req.token, refresh_token: req.body.refresh_token },
    req.body.password,
    req.user.id,
  );
  if (error)
    return res.status(400).json({
      error:
        "Không đổi được mật khẩu. Kiểm tra yêu cầu mật khẩu của tài khoản.",
    });
  res.json({
    access_token: session.access_token,
    refresh_token: session.refresh_token,
    message: "Đã đổi mật khẩu.",
  });
}
export async function logout(req, res) {
  const { error } = await userModel.logout(
    { access_token: req.token, refresh_token: req.body.refresh_token },
    req.user.id,
  );
  if (error)
    return res.status(400).json({
      error:
        "Không thu hồi được phiên. Phiên trên trình duyệt vẫn có thể đóng.",
    });
  res.json({ ok: true });
}
