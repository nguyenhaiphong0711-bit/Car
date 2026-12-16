import { z } from "zod";
import { database } from "../config/database.js";
const profileSchema = z
  .object({
    full_name: z.string().trim().max(120),
    notify_email: z.boolean(),
    alert_email: z.union([z.string().email().max(254), z.literal("")]),
    watched_slot: z.enum(["ALL", "A01", "A02", "A03", "A04"]),
  })
  .strict();
export async function getProfile(req, res) {
  const { data, error } = await database(req.token)
    .from("user_profiles")
    .select(
      "id,email,username,full_name,role,notify_email,alert_email,watched_slot",
    )
    .eq("id", req.user.id)
    .single();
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
  const { error } = await database(req.token)
    .from("user_profiles")
    .update(parsed.data)
    .eq("id", req.user.id);
  if (error)
    throw Object.assign(new Error("Không cập nhật được hồ sơ"), {
      status: 502,
    });
  await getProfile(req, res);
}
