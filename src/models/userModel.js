import { config } from "../config/env.js";
import { database } from "../config/database.js";
export const userModel = {
  signup: ({ email, password, full_name }) =>
    database().auth.signUp({
      email,
      password,
      options: {
        data: { full_name },
        emailRedirectTo: config.origin + "/auth/callback",
      },
    }),
  recover: (email) =>
    database().auth.resetPasswordForEmail(email, {
      redirectTo: config.origin + "/auth/callback",
    }),
  async restore(tokens) {
    const db = database();
    const { data, error } = await (tokens.token_hash
      ? db.auth.verifyOtp(tokens)
      : db.auth.setSession(tokens));
    if (error) return { data: null, error };
    const verified = await db.auth.getUser();
    return verified.error
      ? { data: null, error: verified.error }
      : {
          data: { session: data.session, user: verified.data.user },
          error: null,
        };
  },
  async changePassword(tokens, password, userId) {
    const db = database();
    const current = await db.auth.setSession(tokens);
    if (current.error || current.data.user?.id !== userId)
      return { error: new Error("Invalid session") };
    const { error } = await db.auth.updateUser({ password });
    return { error, session: current.data.session };
  },
  async logout(tokens, userId) {
    const db = database();
    const current = await db.auth.setSession(tokens);
    if (current.error || current.data.user?.id !== userId)
      return { error: new Error("Invalid session") };
    return db.auth.signOut({ scope: "local" });
  },
  signIn: (credentials) => database().auth.signInWithPassword(credentials),
  refresh: (refresh_token) => database().auth.refreshSession({ refresh_token }),
  verify: (token) => database(token).auth.getUser(token),
  findRole: (token, id) =>
    database(token).from("user_profiles").select("role").eq("id", id).single(),
  findProfile: (token, id) =>
    database(token)
      .from("user_profiles")
      .select(
        "id,email,username,full_name,role,notify_email,alert_email,watched_slot",
      )
      .eq("id", id)
      .single(),
  updateProfile: (token, id, profile) =>
    database(token).from("user_profiles").update(profile).eq("id", id),
};
