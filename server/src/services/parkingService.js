import { parkingRepository } from "../repositories/parkingRepository.js";
function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}
export function assertDeviceAction(action, slotId, snapshot) {
  if (action === "cancel-reservation") return;
  if (!snapshot.online) fail(503, "Thiết bị chưa có dữ liệu trực tuyến đủ mới");
  const slot = snapshot.payload.slots.find((s) => s.id === slotId);
  if (!slot) fail(503, "Chưa có dữ liệu ô đỗ");
  if (action === "stop-charge") return;
  if (action === "finish-session") {
    if (slot.occupied || slot.status !== "EMPTY" || slot.chargePower !== 0)
      fail(409, "Chỉ kết thúc phiên khi xe đã rời ô và công suất sạc bằng 0");
    return;
  }
  if (action === "reserve") {
    if (slot.occupied || slot.status !== "EMPTY" || slot.chargePower !== 0)
      fail(409, "Ô đỗ đang có xe");
    return;
  }
  const p = snapshot.payload;
  if (
    p.latched !== false ||
    !["NORMAL", "WARNING", "FAULT"].includes(p.state) ||
    p.priorityLevel === "P0"
  )
    fail(409, "Thiết bị đang khóa an toàn hoặc chưa có đủ trạng thái an toàn");
  if (!slot.occupied || !["PARKED", "CHARGING"].includes(slot.status))
    fail(409, "Chưa xác nhận có xe tại ô");
  if (typeof p.camFusion !== "boolean")
    fail(409, "Chưa có trạng thái kết hợp camera từ thiết bị");
  if (p.camFusion) {
    if (p.camOccluded === true && slot.status !== "CHARGING")
      fail(409, "Camera bị che, thiết bị đang chặn yêu cầu sạc mới");
    if (
      p.camOccluded !== true &&
      (p.camOccluded !== false ||
        slot.alignment !== "ALIGNED" ||
        slot.cable !== "CONNECTED")
    )
      fail(409, "Xe cần đúng vạch và súng sạc đã kết nối");
  } else if (slot.ultraOk !== true) {
    fail(409, "Cảm biến xác nhận xe chưa sẵn sàng cho chế độ độc lập");
  }
  if (slot.tempOk !== true) fail(409, "Cảm biến nhiệt độ ô đỗ chưa sẵn sàng");
}
// Serialize operations for one slot within this backend. Database row locks protect claims across processes.
export function createParkingService(mqtt, makeRepository = parkingRepository) {
  const locks = new Map();
  async function exclusive(key, work) {
    const previous = locks.get(key) || Promise.resolve();
    let release;
    const next = new Promise((resolve) => {
      release = resolve;
    });
    locks.set(key, next);
    await previous;
    try {
      return await work();
    } finally {
      release();
      if (locks.get(key) === next) locks.delete(key);
    }
  }
  return {
    async bootstrap(token) {
      const repo = makeRepository(token);
      const [slots, sessions, commands] = await Promise.all([
        repo.summary(),
        repo.sessions(),
        repo.commands(),
      ]);
      return { slots, sessions, commands, device: mqtt.state.snapshot() };
    },
    async execute(action, body, token) {
      return exclusive(body.slotId, async () => {
        const repo = makeRepository(token);
        const previous = await repo.request(body.requestId);
        if (previous) {
          const f = previous.fingerprint;
          if (
            f.action !== action ||
            f.slotId !== body.slotId ||
            f.targetSoc !== body.targetSoc
          )
            fail(409, "Mã yêu cầu đã được dùng cho một thao tác khác");
          // Replays report the durable command state. They never publish again.
          return previous.result.commandId
            ? {
                ...previous.result,
                status: (await repo.command(previous.result.commandId))
                  .dispatch_state,
                replayed: true,
              }
            : { ...previous.result, replayed: true };
        }
        assertDeviceAction(action, body.slotId, mqtt.state.snapshot());
        if (
          ["start-session", "stop-charge"].includes(action) &&
          !mqtt.connected()
        )
          fail(503, "MQTT chưa kết nối");
        const result = await repo.action(action, body);
        if (!result.commandId) return result;
        const command = await repo.claim(result.commandId);
        if (!command)
          return {
            ...result,
            status: (await repo.command(result.commandId)).dispatch_state,
          };
        try {
          await mqtt.publish(command.payload, command.id);
        } catch {
          await repo.finish(command.id, "UNKNOWN");
          return {
            ...result,
            status: "UNKNOWN",
            message:
              "Chưa xác định kết quả gửi lệnh. Kiểm tra trạng thái thiết bị trước khi thao tác tiếp.",
          };
        }
        // If this write fails, SENDING remains visible. A replay still will not republish.
        await repo.finish(command.id, "PUBLISHED");
        return {
          ...result,
          status: "PUBLISHED",
          message: "Đã gửi lệnh. Trạng thái sạc thực tế được lấy từ thiết bị.",
        };
      });
    },
  };
}
