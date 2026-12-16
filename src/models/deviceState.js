import { telemetrySchema } from "../validators/schemas.js";
export { slotIds } from "../validators/parking.js";
export function createDeviceState(clock = Date.now) {
  let payload = null,
    receivedAt = null,
    lwt = "unknown",
    retained = false;
  return {
    ingest(value, metadata = {}) {
      const parsed = telemetrySchema
        .required()
        .validate(value, { convert: false });
      if (parsed.error) return false;
      payload = parsed.value;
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
