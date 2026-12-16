import { commandModel } from "../models/commandModel.js";
export function commandController(mqtt) {
  return {
    list: async (req, res) =>
      res.json({ data: await commandModel.list(req.token) }),
    review: async (req, res) => {
      const commands = await commandModel.list(req.token);
      const command = commands.find((c) => c.id === req.body.commandId);
      if (!command)
        return res
          .status(404)
          .json({ error: "Không tìm thấy lệnh trong danh sách gần nhất" });
      const device = mqtt.state.snapshot();
      const slot = device.payload?.slots.find(
        (s) => s.id === command.payload.slotId,
      );
      if (!device.online || !slot)
        return res
          .status(409)
          .json({ error: "Cần dữ liệu thiết bị trực tuyến để đối chiếu" });
      const matches =
        command.payload.pillarState === "STOP"
          ? slot.chargePower === 0
          : slot.status === "CHARGING" && slot.chargePower > 0;
      if (!matches)
        return res.status(409).json({
          error: "Trạng thái thiết bị chưa khớp yêu cầu. Không đóng lệnh này.",
        });
      res.json({ data: await commandModel.review(req.token, req.body) });
    },
  };
}
