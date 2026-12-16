import Joi from "joi";
export const slotIds = ["A01", "A02", "A03", "A04"];
export const parkingActionSchema = Joi.object({
  slotId: Joi.string()
    .valid(...slotIds)
    .required(),
  requestId: Joi.string().guid().required(),
  targetSoc: Joi.number().integer().min(1).max(100).default(80),
}).unknown(false);
export const actions = [
  "reserve",
  "cancel-reservation",
  "start-session",
  "stop-charge",
  "finish-session",
];
