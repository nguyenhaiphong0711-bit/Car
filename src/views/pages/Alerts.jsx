import React, { useEffect, useState } from "react";
import { api } from "../services/api";
export default function Alerts() {
  const [rows, setRows] = useState([]),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const load = () =>
    api("/alerts")
      .then((d) => {
        setRows(d.data);
        setError("");
      })
      .catch((e) => setError(e.message));
  useEffect(() => {
    load();
  }, []);
  async function read(id) {
    try {
      await api("/alerts/read", { eventId: String(id) });
      await load();
    } catch (e) {
      setError(e.message);
    }
  }
  async function allow() {
    if (!("Notification" in window))
      return setNotice("Trình duyệt này chưa hỗ trợ thông báo hệ thống.");
    const permission = await Notification.requestPermission();
    setNotice(
      permission === "granted"
        ? "Đã bật thông báo khi ứng dụng đang mở."
        : "Chưa được cấp quyền thông báo.",
    );
  }
  return (
    <>
      <h1>Thông báo của bạn</h1>
      <p>
        Cảnh báo theo ô đỗ đã chọn trong hồ sơ. Thông báo hệ thống được cập nhật
        khi ứng dụng đang mở.
      </p>
      <button onClick={load}>Làm mới</button>
      <button onClick={allow}>Bật thông báo trình duyệt</button>
      <p role="status">{notice}</p>
      {error && <p role="alert">{error}</p>}
      {rows.map((a) => (
        <article className="panel" key={a.id}>
          <strong>
            {a.severity} · {a.slot_id || "Toàn bãi"}
          </strong>
          <p>{a.message}</p>
          <small>{new Date(a.created_at).toLocaleString("vi-VN")}</small>
          {!a.read_at && (
            <button onClick={() => read(a.id)}>Đánh dấu đã đọc</button>
          )}
        </article>
      ))}
      {!error && !rows.length && <p>Chưa có thông báo.</p>}
    </>
  );
}
