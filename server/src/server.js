import { createServer } from "node:http";
import { Server } from "socket.io";
import { createApp } from "./app.js";
import { createMqttService } from "./services/mqttService.js";
import { config } from "./config/env.js";
const mqtt = createMqttService();
const server = createServer(createApp(mqtt));
const io = new Server(server, { cors: { origin: config.origin } });
io.on("connection", (socket) =>
  socket.emit("device:state", mqtt.state.snapshot()),
);
mqtt.start((state) => io.emit("device:state", state));
server.listen(config.port, () =>
  console.log(`SEPCS API http://localhost:${config.port}`),
);
for (const signal of ["SIGINT", "SIGTERM"])
  process.once(signal, async () => {
    await mqtt.stop();
    io.close();
    server.close();
  });
