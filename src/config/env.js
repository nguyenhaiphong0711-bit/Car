import { loadEnvironment } from "./loadEnv.js";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../../", import.meta.url));
loadEnvironment(root);
export const config = {
  jwtSecret: process.env.JWT_SECRET,
  jwtRefreshSecret: process.env.JWT_REFRESH_SECRET,
  authEncryptionKey: process.env.AUTH_ENCRYPTION_KEY,
  jwtIssuer: process.env.JWT_ISSUER || "sepcs",
  jwtAccessTtl: Number(process.env.JWT_ACCESS_TTL || 900),
  jwtRefreshTtl: Number(process.env.JWT_REFRESH_TTL || 604800),
  cookieSecure: process.env.AUTH_COOKIE_SECURE
    ? process.env.AUTH_COOKIE_SECURE === "true"
    : (process.env.CLIENT_ORIGIN || "").startsWith("https://"),
  cookieSameSite: process.env.AUTH_COOKIE_SAMESITE || "lax",
  port: Number(process.env.PORT || 3001),
  origin: process.env.CLIENT_ORIGIN || "http://127.0.0.1:3001",
  url: process.env.SUPABASE_URL,
  key: process.env.SUPABASE_KEY,
  serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
  reconcileEnabled: process.env.RECONCILE_ENABLED === "true" && !!process.env.SUPABASE_SERVICE_ROLE_KEY,
  mqttEnabled: process.env.MQTT_ENABLED === "true",
  mqttHost: process.env.MQTT_HOST || process.env.EMQX_HOST,
  mqttPort: Number(process.env.MQTT_PORT || process.env.EMQX_PORT || 8883),
  mqttUser: process.env.MQTT_USER || process.env.EMQX_USER,
  mqttPass: process.env.MQTT_PASS || process.env.EMQX_PASS,
  prefix:
    process.env.MQTT_PREFIX ||
    process.env.SEPCS_TOPIC_PREFIX ||
    "sepcs/v1/lot1",
  pythonHub: process.env.PYTHON_HUB_URL || "http://127.0.0.1:18891",
  deviceToken: process.env.EV_DEVICE_TOKEN,
};
