import { cameraPhotoModel } from "../models/cameraPhotoModel.js";
import mqtt from "mqtt";
import { randomUUID } from "node:crypto";
import { config } from "../config/env.js";
import { createDeviceState } from "../models/deviceState.js";
export function createMqttService() {
  const state = createDeviceState();
  let client = null;
  let notify = () => {};
  return {
    state,
    start(onState) {
      notify = onState;
      if (!config.mqttEnabled || !config.mqttHost) return;
      client = mqtt.connect(`mqtts://${config.mqttHost}:${config.mqttPort}`, {
        username: config.mqttUser,
        password: config.mqttPass,
        clientId: `sepcs-api-${randomUUID()}`,
      });
      client.on("connect", () =>
        client.subscribe([
          `${config.prefix}/status`,
          `${config.prefix}/lwt`,
          `${config.prefix}/alert_photo`,
        ]),
      );
      client.on("error", () => console.error("Kết nối MQTT gặp lỗi"));
      client.on("message", (topic, buffer, packet) => {
        if (buffer.length > 2 * 1024 * 1024) return;
        if (topic.endsWith("/alert_photo")) {
          try {
            cameraPhotoModel.ingest(JSON.parse(buffer.toString()));
          } catch {}
          return;
        }
        if (topic.endsWith("/lwt")) state.setLwt(buffer.toString());
        else {
          try {
            state.ingest(JSON.parse(buffer.toString()), {
              retained: packet.retain,
            });
          } catch {
            return;
          }
        }
        notify(state.snapshot());
      });
    },
    async publish(command, requestedId) {
      if (!client?.connected || !state.snapshot().online)
        throw Object.assign(new Error("Thiết bị hoặc MQTT chưa trực tuyến"), {
          status: 503,
        });
      const commandId = requestedId || randomUUID();
      await new Promise((resolve, reject) => {
        const timeout = setTimeout(
          () =>
            reject(
              Object.assign(new Error("Chưa xác định kết quả gửi MQTT"), {
                status: 504,
              }),
            ),
          5000,
        );
        client.publish(
          `${config.prefix}/control`,
          JSON.stringify({ ...command, commandId }),
          { qos: 1, retain: false },
          (e) => {
            clearTimeout(timeout);
            e ? reject(e) : resolve();
          },
        );
      });
      return {
        commandId,
        status: "PUBLISHED",
        message: "Đã gửi lệnh. Chờ trạng thái thực tế từ thiết bị.",
      };
    },
    connected() {
      return !!client?.connected;
    },
    stop() {
      return client?.endAsync();
    },
  };
}
