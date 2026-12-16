import { rateLimit } from "express-rate-limit";
import { parkingRoutes } from "./parking.js";
import { getProfile, updateProfile } from "../controllers/profileController.js";
import { Router } from "express";
import { z } from "zod";
import { authenticate, admin } from "../middlewares/auth.js";
import { login, refresh } from "../controllers/authController.js";
import { list } from "../controllers/historyController.js";
import { cameraRequest } from "../services/cameraService.js";
import { config } from "../config/env.js";
const commandSchema = z.union([
  z.object({ action: z.enum(["emergency", "reset", "arm"]) }).strict(),
  z
    .object({
      slotId: z.enum(["A01", "A02", "A03", "A04"]),
      pillarState: z.enum(["CHARGING", "STOP"]),
    })
    .strict(),
]);
export function routes(mqtt) {
  const r = Router();
  r.get("/health", (_, res) =>
    res.json({
      ok: true,
      databaseConfigured: !!(config.url && config.key),
      mqttConnected: mqtt.connected(),
    }),
  );
  r.get("/state", (_, res) => res.json(mqtt.state.snapshot()));
  const authLimit = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 30,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    message: { error: "Bạn đã thử đăng nhập nhiều lần. Vui lòng thử lại sau." },
  });
  r.post("/auth/login", authLimit, login);
  r.post("/auth/refresh", authLimit, refresh);
  r.use("/parking", parkingRoutes(mqtt));
  r.get("/profile", authenticate, getProfile);
  r.patch("/profile", authenticate, updateProfile);
  r.get("/auth/me", authenticate, async (req, res) =>
    res.json({ user: req.user }),
  );
  for (const kind of ["telemetry", "sessions", "safety"])
    r.get("/" + kind, authenticate, admin, list(kind));
  r.post("/control", authenticate, admin, async (req, res) => {
    const parsed = commandSchema.safeParse(req.body);
    if (!parsed.success)
      return res.status(400).json({ error: "Lệnh không hợp lệ" });
    res.status(202).json(await mqtt.publish(parsed.data));
  });
  r.get("/camera/health", authenticate, admin, async (_, res) =>
    res.json(await cameraRequest("/api/hub/health")),
  );
  r.get("/camera/slots", authenticate, admin, async (_, res) =>
    res.json(await cameraRequest("/api/camera-slots")),
  );
  return r;
}
