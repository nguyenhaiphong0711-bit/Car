import { useSyncExternalStore } from "react";
import { getSession, subscribeSession } from "../services/api";
export function useSession() {
  return useSyncExternalStore(subscribeSession, getSession);
}
