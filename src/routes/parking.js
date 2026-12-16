import { Router } from "express";
import { authenticate } from "../middlewares/auth.js";
import { parkingController } from "../controllers/parkingController.js";
import { createParkingService } from "../services/parkingService.js";
import { actions } from "../validators/parking.js";
export function parkingRoutes(mqtt) {
  const r = Router();
  const c = parkingController(createParkingService(mqtt));
  r.use(authenticate);
  r.get("/bootstrap", c.bootstrap);
  for (const action of actions) r.post("/" + action, c.execute(action));
  return r;
}
