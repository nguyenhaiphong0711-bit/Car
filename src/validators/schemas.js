import Joi from "joi";
import { slotIds } from "./parking.js";
const email = Joi.string()
  .trim()
  .email({ tlds: { allow: false } })
  .max(254);
const newPassword = Joi.string().min(6).max(128);
export const loginSchema = Joi.object({
  email: email.required(),
  password: Joi.string().min(1).max(128).required(),
});
export const signupSchema = Joi.object({
  email: email.required(),
  password: newPassword.required(),
  full_name: Joi.string().trim().min(1).max(120).required(),
  confirm_password: Joi.string()
    .valid(Joi.ref("password"))
    .messages({ "any.only": "Mật khẩu nhập lại chưa khớp" })
    .required(),
});
export const refreshSchema = Joi.object({});
export const recoverySchema = Joi.object({ email: email.required() });
export const callbackSchema = Joi.alternatives().try(
  Joi.object({
    access_token: Joi.string().max(8192).required(),
    refresh_token: Joi.string().max(8192).required(),
  }),
  Joi.object({
    token_hash: Joi.string().min(16).max(512).required(),
    type: Joi.string().valid("email", "signup", "recovery").required(),
  }),
);
export const passwordSchema = Joi.object({
  password: newPassword.required(),
  confirm_password: Joi.string()
    .valid(Joi.ref("password"))
    .messages({ "any.only": "Mật khẩu nhập lại chưa khớp" })
    .required(),
});
export const profileSchema = Joi.object({
  full_name: Joi.string().trim().max(120).allow("").required(),
  notify_email: Joi.boolean().required(),
  alert_email: email.allow("").required(),
  watched_slot: Joi.string()
    .valid("ALL", ...slotIds)
    .required(),
});
export const commandSchema = Joi.alternatives().try(
  Joi.object({ gate: Joi.string().valid("OPEN", "CLOSED").required() }),
  Joi.object({ fanLevel: Joi.number().valid(0, 25, 50, 75, 100).required() }),
  Joi.object({ buzzer: Joi.string().valid("ON", "OFF").required() }),
  Joi.object({
    action: Joi.string().valid("emergency", "reset", "arm").required(),
  }),
  Joi.object({
    slotId: Joi.string()
      .valid(...slotIds)
      .required(),
    pillarState: Joi.string().valid("CHARGING", "STOP").required(),
  }),
);
const telemetrySlot = Joi.object({
  id: Joi.string()
    .valid(...slotIds)
    .required(),
  status: Joi.string().valid("EMPTY", "PARKED", "CHARGING").required(),
  occupied: Joi.boolean().required(),
  chargePower: Joi.number().min(0).max(100).required(),
}).unknown(true);
export const telemetrySchema = Joi.object({
  slots: Joi.array().items(telemetrySlot).length(4).unique("id").required(),
}).unknown(true);
export const historyQuerySchema = Joi.object({
  q: Joi.string().trim().max(100).allow("").default(""),
  slotId: Joi.string()
    .valid(...slotIds)
    .allow("")
    .default(""),
  from: Joi.string().isoDate().allow("").default(""),
  to: Joi.string().isoDate().allow("").default(""),
  limit: Joi.number().integer().min(1).max(100).default(50),
  offset: Joi.number().integer().min(0).max(100000).default(0),
}).custom((value, helpers) =>
  value.from && value.to && Date.parse(value.from) > Date.parse(value.to)
    ? helpers.error("any.invalid")
    : value,
);

export const reviewCommandSchema = Joi.object({
  commandId: Joi.string().guid().required(),
  expected: Joi.string().valid("QUEUED", "SENDING", "UNKNOWN").required(),
  note: Joi.string().trim().min(1).max(500).required(),
});

export const readAlertSchema = Joi.object({
  eventId: Joi.string()
    .pattern(/^[1-9][0-9]{0,18}$/)
    .required(),
});

export const usersQuerySchema = Joi.object({
  q: Joi.string().trim().max(100).allow("").default(""),
});
export const roleSchema = Joi.object({
  userId: Joi.string().guid().required(),
  role: Joi.string().valid("user", "admin").required(),
});

export const photoSchema = Joi.object({
  slotId: Joi.string()
    .valid(...slotIds)
    .required(),
  cleared: Joi.boolean().default(false),
  imageDataUrl: Joi.string()
    .max(2 * 1024 * 1024)
    .pattern(/^data:image\/(?:jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$/)
    .allow(""),
  reason: Joi.string().max(1000),
  ts: Joi.number().integer().min(0),
}).unknown(true);

export const revokeSessionSchema = Joi.object({
  sessionId: Joi.string().guid().required(),
});
