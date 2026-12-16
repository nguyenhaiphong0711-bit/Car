import { parkingActionSchema } from "../validators/parking.js";
export function parkingController(service) {
  return {
    bootstrap: async (req, res) => res.json(await service.bootstrap(req.token)),
    execute: (action) => async (req, res) => {
      const result = parkingActionSchema
        .required()
        .validate(req.body, { convert: false });
      if (result.error)
        return res
          .status(400)
          .json({ error: "Ô đỗ, mã yêu cầu hoặc mức pin không hợp lệ" });
      const data = await service.execute(action, result.value, req.token);
      res.status(data.commandId ? 202 : 200).json(data);
    },
  };
}
