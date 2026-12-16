import { database } from "../config/database.js";
export const userModel = {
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
