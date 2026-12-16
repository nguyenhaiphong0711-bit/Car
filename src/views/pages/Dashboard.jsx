import React, { useEffect, useState } from "react";
import { io } from "socket.io-client";
import { api, base, setSession } from "../services/api";
export default function Dashboard() {
  const [state, setState] = useState({ payload: null, online: false }),
    [error, setError] = useState("");
  useEffect(() => {
    api("/state")
      .then(setState)
      .catch((e) => setError(e.message));
    const socket = io(base || undefined);
    socket.on("device:state", setState);
    const timer = setInterval(
      () =>
        api("/state")
          .then(setState)
          .catch(() => {}),
      5000,
    );
    return () => {
      socket.disconnect();
      clearInterval(timer);
    };
  }, []);
  const p = state.payload;
  return (
    <>
      <h1>Giám sát bãi đỗ</h1>
      <p className={state.online ? "good" : "muted"}>
        {state.online
          ? "Thiết bị trực tuyến"
          : "Chưa có kết nối thiết bị trực tuyến"}
      </p>
      {error && <p role="alert">{error}</p>}
      <section className="cards">
        {["A01", "A02", "A03", "A04"].map((id) => {
          const slot = p?.slots?.find((s) => s.id === id);
          return (
            <article key={id}>
              <span>Ô đỗ</span>
              <h2>{id}</h2>
              <strong>{slot?.status || "Chưa có dữ liệu"}</strong>
              <p>Nhiệt độ {slot?.tempC ?? slot?.temp_c ?? "—"} °C</p>
            </article>
          );
        })}
      </section>
      <section className="panel">
        <h2>Trạng thái thiết bị</h2>
        <p>
          Mức ưu tiên {p?.priorityLevel || "—"} ·{" "}
          {p?.priorityReason || "Chờ dữ liệu từ ESP"}
        </p>
        <pre>
          {p ? JSON.stringify(p, null, 2) : "Không có dữ liệu cảm biến."}
        </pre>
      </section>
    </>
  );
}
