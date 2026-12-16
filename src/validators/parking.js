import { z } from "zod";
import { slotIds } from "../models/deviceState.js";
export const parkingActionSchema = z
  .object({
    slotId: z.enum(slotIds),
    requestId: z.string().uuid(),
    targetSoc: z.number().int().min(1).max(100).default(80),
  })
  .strict();
export const actions = [
  "reserve",
  "cancel-reservation",
  "start-session",
  "stop-charge",
  "finish-session",
];
