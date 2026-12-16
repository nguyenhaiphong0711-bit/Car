import { z } from "zod";
import { userModel } from "../models/userModel.js";
const profileSchema = z
  .object({
    full_name: z.string().trim().max(120),
    notify_email: z.boolean(),
    alert_email: z.union([z.string().email().max(254), z.literal("")]),
    watched_slot: z.enum(["ALL", "A01", "A02", "A03", "A04"]),
  })
  .strict();
export async function getProfile(req, res) {
  const { data, error } = await userModel.findProfile(req.token, req.user.id);
  if (error)
    throw Object.assign(new Error("Không đọc được hồ sơ người dùng"), {
      status: 502,
    });
  res.json({ profile: data });
}
export async function updateProfile(req, res) {
  const parsed = profileSchema.safeParse(req.body);
  if (!parsed.success)
    return res.status(400).json({ error: "Hồ sơ không hợp lệ" });
  const { error } = await userModel.updateProfile(
    req.token,
    req.user.id,
    parsed.data,
  );
  if (error)
    throw Object.assign(new Error("Không cập nhật được hồ sơ"), {
      status: 502,
    });
  await getProfile(req, res);
}
