import StationParking from "../components/StationParking";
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
      <StationParking device={device} data={data} act={act} busy={busy} targetSoc={targetSoc} setTargetSoc={setTargetSoc} error={error} notice={notice}/>
      <div className="wrap mvc-content">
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
      </div>
    </>
  );
}
