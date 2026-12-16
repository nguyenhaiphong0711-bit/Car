import { database } from "../config/database.js";
export async function authenticate(req, res, next) {
  try {
    const token = req.headers.authorization?.match(/^Bearer (.+)$/i)?.[1];
    if (!token) return res.status(401).json({ error: "Yêu cầu đăng nhập" });
    const db = database(token);
    const { data, error } = await db.auth.getUser(token);
    if (error || !data.user)
      return res.status(401).json({ error: "Phiên đăng nhập không hợp lệ" });
    req.user = data.user;
    req.token = token;
    next();
  } catch (e) {
    next(e);
  }
}
export async function admin(req, res, next) {
  try {
    const { data, error } = await database(req.token)
      .from("user_profiles")
      .select("role")
      .eq("id", req.user.id)
      .single();
    if (error || data?.role !== "admin")
      return res.status(403).json({ error: "Yêu cầu quyền quản trị" });
    next();
  } catch (e) {
    next(e);
  }
}
