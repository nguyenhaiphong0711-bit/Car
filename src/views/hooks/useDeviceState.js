import { useEffect, useState } from "react";
import { io } from "socket.io-client";
import { api, base } from "../services/api";
export function useDeviceState() {
  const [state, setState] = useState({ online: false, payload: null });
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    const accept = (data) => {
      if (active) {
        setState(data);
        setError("");
      }
    };
    const load = () =>
      api("/state")
        .then(accept)
        .catch((e) => {
          if (active) setError(e.message);
        });
    load();
    const socket = io(base || undefined);
    socket.on("device:state", accept);
    const timer = setInterval(load, 5000);
    return () => {
      active = false;
      clearInterval(timer);
      socket.disconnect();
    };
  }, []);
  return { ...state, error };
}
