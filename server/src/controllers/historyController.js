import { history } from "../repositories/historyRepository.js";
export const list = (kind) => async (req, res) => {
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
  res.json({ data: await history(kind, req.token, limit) });
};
