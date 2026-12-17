import { commandAckLabel } from "../services/sessionMetrics";
import { useDeviceState } from "../hooks/useDeviceState";
import { useParkingData } from "../hooks/useParkingData";
import StationParking from "../components/StationParking";
import React, { useRef, useState } from "react";
import { api } from "../services/api";
import { useSession } from "../hooks/useSession";
const statusLabel = {
  ACK_RESOLVED: "Đã nhận phản hồi ESP",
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
  const device = useDeviceState();
  const { data, error: loadError, loading, ready, refresh } = useParkingData();
  const [error, setError] = useState(""),
    [notice, setNotice] = useState(""),
    [busy, setBusy] = useState(null),
    [targetSoc, setTargetSoc] = useState(80);
  const inflight = useRef(false);
  async function act(action, slotId) {
    if (inflight.current || !ready) return;
    inflight.current = true;
    setBusy(slotId);
    setError("");
    setNotice("");
    const context =
      data?.sessions?.find((s) => s.slot_id === slotId && !s.ended_at)?.id ||
      data?.sessions?.find((s) => s.slot_id === slotId)?.id ||
      "initial";
    const key = `sepcs-request:${session.user.id}:${context}:${action}:${slotId}`;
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
      if ([400, 403, 404, 409, 422].includes(e.status))
        sessionStorage.removeItem(key);
      setError(e.message);
    } finally {
      inflight.current = false;
      setBusy(null);
    }
  }
  return (
    <>
      <StationParking
        device={device}
        data={data}
        act={act}
        busy={busy}
        targetSoc={targetSoc}
        setTargetSoc={setTargetSoc}
        error={error || loadError || device.error}
        notice={notice}
        actionsReady={ready}
      />
      {loading && !data && !loadError && (
        <p className="wrap text-muted" role="status">
          Đang tải thông tin bãi đỗ…
        </p>
      )}
      {loadError && (
        <div className="wrap">
          <button
            type="button"
            className="btn btn-outline btn-sm"
            disabled={loading}
            onClick={() => refresh().catch(() => {})}
          >
            {loading ? "Đang kiểm tra…" : "Thử lại"}
          </button>
        </div>
      )}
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
              {ready && !data?.commands.length && (
                <tr>
                  <td colSpan="4">Bạn chưa gửi lệnh nào.</td>
                </tr>
              )}
              {data?.commands.map((c) => (
                <tr key={c.id}>
                  <td>{new Date(c.created_at).toLocaleString("vi-VN")}</td>
                  <td>{c.payload.slotId}</td>
                  <td>
                    {c.payload.pillarState === "CHARGING" ? "Sạc" : "Dừng"}
                  </td>
                  <td>
                    {statusLabel[c.dispatch_state]}
                    <br />
                    <small>{commandAckLabel(c)}</small>
                  </td>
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
              {ready && !data?.sessions.length && (
                <tr>
                  <td colSpan="4">Bạn chưa có phiên sạc nào.</td>
                </tr>
              )}
              {data?.sessions.map((s) => (
                <tr key={s.id}>
                  <td>{s.slot_id}</td>
                  <td>{new Date(s.requested_at).toLocaleString("vi-VN")}</td>
                  <td>
                    {s.ended_at
                      ? new Date(s.ended_at).toLocaleString("vi-VN")
                      : "Đang mở"}
                  </td>
                  <td>
                    {s.target_soc}%
                    {s.end_reason === "VEHICLE_DEPARTED" && (
                      <small> · Tự đóng khi xe rời ô</small>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
