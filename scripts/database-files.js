export const databaseFiles = [
  "cloud_hub/supabase_schema.sql",
  "cloud_hub/supabase_auth_roles.sql",
  "001_parking.sql",
  "002_history_and_review.sql",
  "003_user_alerts.sql",
  "004_admin_users.sql",
  "005_measured_sessions.sql",
  "006_node_jwt_sessions.sql",
  "007_private_history_reads.sql",
  "008_device_reconciliation.sql",
].map((name) => (name.includes("/") ? name : "database/migrations/" + name));
