import { config } from "../config/env.js";
export function authOrigin(req, res, next) {
  const origin = req.headers.origin;
  if (
    (origin && origin !== new URL(config.origin).origin) ||
    (!origin && req.headers["sec-fetch-site"] === "cross-site")
  )
    return res
      .status(403)
      .json({ error: "Nguồn yêu cầu xác thực không được phép" });
  next();
}
