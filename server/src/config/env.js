import dotenv from "dotenv";
import { fileURLToPath } from "node:url";
const root = fileURLToPath(new URL("../../../", import.meta.url));
dotenv.config({ path: root + "server/.env", quiet: true });
// Reuse the supplied configuration without copying credentials into source files.
dotenv.config({ path: root + "cloud_hub/.env.local", quiet: true });
export const config = {
  port: Number(process.env.PORT || 3001),
  origin: process.env.CLIENT_ORIGIN || "http://127.0.0.1:5173",
  url: process.env.SUPABASE_URL,
  key: process.env.SUPABASE_KEY,
  serviceKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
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
