import { database } from "../config/database.js";
const tables = {
  telemetry: ["telemetry_logs", "created_at"],
  sessions: ["charging_sessions", "started_at"],
  safety: ["safety_events", "created_at"],
};
export async function history(kind, token, limit = 50) {
  const [table, order] = tables[kind];
  const { data, error } = await database(token)
    .from(table)
    .select("*")
    .order(order, { ascending: false })
    .limit(limit);
  if (error)
    throw Object.assign(new Error("Không đọc được dữ liệu Supabase"), {
      status: 502,
    });
  return data;
}
