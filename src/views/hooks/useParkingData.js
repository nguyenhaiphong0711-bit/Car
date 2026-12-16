import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../services/api";
export function useParkingData() {
  const [data, setData] = useState(null),
    [error, setError] = useState(""),
    [loading, setLoading] = useState(true),
    [ready, setReady] = useState(false);
  const mounted = useRef(true),
    version = useRef(0);
  const refresh = useCallback(async () => {
    const current = ++version.current;
    if (mounted.current) setLoading(true);
    try {
      const value = await api("/parking/bootstrap");
      if (mounted.current && current === version.current) {
        setData(value);
        setError("");
        setReady(true);
      }
      return value;
    } catch (e) {
      if (mounted.current && current === version.current) {
        setError(e.message);
        setReady(false);
      }
      throw e;
    } finally {
      if (mounted.current && current === version.current) setLoading(false);
    }
  }, []);
  useEffect(() => {
    mounted.current = true;
    let active = true,
      timer;
    const poll = async () => {
      await refresh().catch(() => {});
      if (active) timer = setTimeout(poll, 5000);
    };
    poll();
    return () => {
      active = false;
      mounted.current = false;
      version.current++;
      clearTimeout(timer);
    };
  }, [refresh]);
  return { data, error, loading, ready, refresh };
}
