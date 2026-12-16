import { useEffect } from "react";
import { api } from "../services/api";
import { useSession } from "./useSession";
export function useAlerts() {
  const session = useSession();
  const id = session?.user?.id;
  useEffect(() => {
    if (!id) return;
    let active = true,
      initialized = false,
      seen = new Set();
    try {
      seen = new Set(
        JSON.parse(localStorage.getItem("sepcs-seen-alerts:" + id) || "[]"),
      );
    } catch {}
    async function poll() {
      try {
        const { data } = await api("/alerts");
        if (!active) return;
        for (const alert of data) {
          const key = String(alert.id);
          if (
            initialized &&
            !seen.has(key) &&
            !alert.read_at &&
            "Notification" in window &&
            Notification.permission === "granted"
          ) {
            const title =
              alert.severity === "CRITICAL"
                ? "SEPCS · Cảnh báo khẩn cấp"
                : "SEPCS · Thông báo";
            const registration =
              await navigator.serviceWorker?.getRegistration();
            if (registration)
              await registration.showNotification(title, {
                body: alert.message,
                tag: key,
                data: { url: "/alerts" },
                icon: "/icon-192.png",
              });
            else new Notification(title, { body: alert.message, tag: key });
          }
          seen.add(key);
        }
        initialized = true;
        try {
          localStorage.setItem(
            "sepcs-seen-alerts:" + id,
            JSON.stringify([...seen].slice(-200)),
          );
        } catch {}
      } catch {}
    }
    poll();
    const timer = setInterval(poll, 15000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, [id]);
}
