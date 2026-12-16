import Joi from "joi";
import { email, loginIdentity } from "./identity.js";
export { email } from "./identity.js";
const newPassword = Joi.string().min(6).max(128);
export const loginSchema = Joi.object({
  email: loginIdentity.required(),
  password: Joi.string().min(1).max(128).required(),
});
export const signupSchema = Joi.object({
  email: loginIdentity.required(),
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
