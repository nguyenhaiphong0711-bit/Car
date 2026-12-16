import { z } from "zod";
export const slotIds = ["A01", "A02", "A03", "A04"];
const slot = z
  .object({
    id: z.enum(slotIds),
    status: z.enum(["EMPTY", "PARKED", "CHARGING"]),
    occupied: z.boolean(),
    chargePower: z.number().finite().min(0).max(100),
  })
  .passthrough();
const telemetry = z
  .object({ slots: z.array(slot).length(4) })
  .passthrough()
  .refine((value) => new Set(value.slots.map((s) => s.id)).size === 4);
export function createDeviceState(clock = Date.now) {
  let payload = null,
    receivedAt = null,
    lwt = "unknown",
    retained = false;
  return {
    ingest(value, metadata = {}) {
      const parsed = telemetry.safeParse(value);
      if (!parsed.success) return false;
      payload = parsed.data;
      receivedAt = clock();
      retained = metadata.retained === true;
      if (!retained) lwt = "online";
      return true;
    },
    setLwt(value) {
      lwt = value;
    },
    snapshot() {
      return {
        payload,
        receivedAt,
        retained,
        online:
          !retained &&
          lwt === "online" &&
          receivedAt !== null &&
          clock() - receivedAt < 15000,
      };
    },
  };
}
