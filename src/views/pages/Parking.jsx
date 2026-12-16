import React, { useEffect, useRef, useState } from "react";
import { api } from "../services/api";
import { useSession } from "../hooks/useSession";
const statusLabel = {
  QUEUED: "Đang chờ gửi",
  SENDING: "Chưa xác định kết quả gửi",
  PUBLISHED: "Đã gửi tới broker",
  REVIEWED: "Đã đối chiếu thủ công",
  UNKNOWN: "Chưa xác định kết quả",
  RESERVED: "Đã đặt chỗ",
  CANCELLED: "Đã hủy đặt chỗ",
  CLOSED: "Đã đóng phiên",
};
export default function Parking() {
  const session = useSession();
  const [data, setData] = useState(null),
    [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(null),
    [targetSoc, setTargetSoc] = useState(80);
  const inflight = useRef(false);
  const refresh = () => api("/parking/bootstrap").then(setData);
  useEffect(() => {
    let active = true;
    const load = () =>
      api("/parking/bootstrap")
        .then((d) => {
          if (active) {
            setData(d);
            setError("");
          }
        })
        .catch((e) => {
          if (active) setError(e.message);
        });
    load();
    const timer = setInterval(load, 5000);
    return () => {
      active = false;
      clearInterval(timer);
    };
  }, []);
  async function act(action, slotId) {
    if (inflight.current) return;
    inflight.current = true;
    setBusy(slotId);
    setError("");
    setNotice("");
    const key = `sepcs-request:${session.user.id}:${action}:${slotId}`;
    try {
      let body;
      try {
        body = JSON.parse(sessionStorage.getItem(key));
      } catch {}
      if (!body) {
        body = {
          slotId,
          requestId: crypto.randomUUID(),
          targetSoc: action === "start-session" ? Number(targetSoc) : 80,
        };
        sessionStorage.setItem(key, JSON.stringify(body));
      }
      const result = await api("/parking/" + action, body);
      // Unknown outcomes retain the same request key so a retry cannot send twice.
      if (!["UNKNOWN", "SENDING"].includes(result.status))
        sessionStorage.removeItem(key);
      setNotice(
        `${slotId} · ${statusLabel[result.status] || result.status}. ${result.message || ""}`,
      );
      await refresh();
    } catch (e) {
      setError(e.message);
    } finally {
      inflight.current = false;
      setBusy(null);
    }
  }
  const device = data?.device;
  return (
    <>
      <h1>Bãi đỗ của bạn</h1>
      <p>
        Đặt chỗ giữ ô trong 5 phút. Yêu cầu sạc chỉ được chấp nhận khi thiết bị
        trực tuyến và đủ điều kiện.
      </p>
      <p className={device?.online ? "good" : "muted"}>
        {device?.online ? "Thiết bị trực tuyến" : "Thiết bị chưa trực tuyến"}
      </p>
      <label>
        Mức pin mục tiêu để ghi nhận phiên (%)
        <input
          type="number"
          min="1"
          max="100"
          value={targetSoc}
          onChange={(e) => setTargetSoc(e.target.value)}
        />
      </label>
      <p className="muted">
        Model hiện chưa đo SOC thực tế. Mức pin mục tiêu chỉ lưu trong hồ sơ,
        chưa tự ngắt sạc theo phần trăm pin.
      </p>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <section className="cards">
        {data?.slots.map((slot) => {
          const physical = device?.payload?.slots.find((s) => s.id === slot.id);
          const unavailable = slot.hasSession || slot.reserved;
          const disabled = busy !== null;
          return (
            <article key={slot.id}>
              <h2>{slot.id}</h2>
              <p>Thiết bị ghi nhận · {physical?.status || "Chưa có dữ liệu"}</p>
              <p>
                {slot.sessionByMe
                  ? "Bạn đang giữ phiên"
                  : slot.hasSession
                    ? "Đang có phiên"
                    : slot.reservedByMe
                      ? "Bạn đã đặt chỗ"
                      : slot.reserved
                        ? "Đã có người đặt"
                        : "Có thể đăng ký"}
              </p>
              {slot.reservedUntil && (
                <p>
                  Hạn giữ chỗ{" "}
                  {new Date(slot.reservedUntil).toLocaleTimeString("vi-VN")}
                </p>
              )}
              {!unavailable && (
                <button
                  disabled={disabled || !device?.online}
                  onClick={() => act("reserve", slot.id)}
                >
                  Đặt chỗ
                </button>
              )}
              {slot.reservedByMe && (
                <button
                  disabled={disabled}
                  onClick={() => act("cancel-reservation", slot.id)}
                >
                  Hủy đặt chỗ
                </button>
              )}
              {!slot.hasSession && (!slot.reserved || slot.reservedByMe) && (
                <button
                  disabled={disabled || !device?.online}
                  onClick={() => act("start-session", slot.id)}
                >
                  Bắt đầu phiên và yêu cầu sạc
                </button>
              )}
              {slot.sessionByMe && (
                <>
                  <button
                    disabled={disabled || !device?.online}
                    onClick={() => act("stop-charge", slot.id)}
                  >
                    Yêu cầu dừng sạc
                  </button>
                  <button
                    disabled={disabled || !device?.online}
                    onClick={() => act("finish-session", slot.id)}
                  >
                    Kết thúc sau khi xe rời ô
                  </button>
                </>
              )}
            </article>
          );
        })}
      </section>
      <h2>Lệnh của bạn</h2>
      <div className="panel table">
        <table>
          <thead>
            <tr>
              <th>Thời gian</th>
              <th>Ô đỗ</th>
              <th>Yêu cầu</th>
              <th>Kết quả gửi</th>
            </tr>
          </thead>
          <tbody>
            {data?.commands.map((c) => (
              <tr key={c.id}>
                <td>{new Date(c.created_at).toLocaleString("vi-VN")}</td>
                <td>{c.payload.slotId}</td>
                <td>{c.payload.pillarState === "CHARGING" ? "Sạc" : "Dừng"}</td>
                <td>{statusLabel[c.dispatch_state]}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <h2>Phiên của bạn</h2>
      <div className="panel table">
        <table>
          <thead>
            <tr>
              <th>Ô đỗ</th>
              <th>Yêu cầu lúc</th>
              <th>Kết thúc</th>
              <th>Pin mục tiêu</th>
            </tr>
          </thead>
          <tbody>
            {data?.sessions.map((s) => (
              <tr key={s.id}>
                <td>{s.slot_id}</td>
                <td>{new Date(s.requested_at).toLocaleString("vi-VN")}</td>
                <td>
                  {s.ended_at
                    ? new Date(s.ended_at).toLocaleString("vi-VN")
                    : "Đang mở"}
                </td>
                <td>{s.target_soc}%</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
