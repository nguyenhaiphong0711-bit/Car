import React, { useEffect, useState } from "react";
import { api } from "../services/api";
import TemperatureChart from "../components/TemperatureChart";
const columns = {
  telemetry: [
    ["created_at", "Thời gian"],
    ["slot_id", "Ô đỗ"],
    ["occupancy", "Trạng thái"],
    ["temp_c", "Nhiệt độ (°C)"],
    ["gas_pct", "Khí (%)"],
    ["fan_pct", "Quạt (%)"],
    ["alignment", "Vị trí xe"],
  ],
  sessions: [
    ["started_at", "Bắt đầu"],
    ["ended_at", "Kết thúc"],
    ["slot_id", "Ô đỗ"],
    ["target_soc", "Pin mục tiêu (%)"],
    ["energy_kwh", "Điện năng (kWh)"],
    ["stop_reason", "Lý do dừng"],
  ],
  safety: [
    ["created_at", "Thời gian"],
    ["slot_id", "Ô đỗ"],
    ["severity", "Mức độ"],
    ["event_type", "Loại cảnh báo"],
    ["message", "Nội dung"],
    ["resolved_at", "Đã xử lý"],
  ],
};
function format(key, value) {
  if (value === null || value === undefined) return "—";
  if (key.endsWith("_at")) return new Date(value).toLocaleString("vi-VN");
  return String(value);
}
export default function History({ kind, title }) {
  const [rows, setRows] = useState([]),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [slotId, setSlotId] = useState("A01");
  async function load() {
    setBusy(true);
    setError("");
    try {
      const result = await api("/" + kind + "?limit=100");
      setRows(result.data);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    let active = true;
    setRows([]);
    setBusy(true);
    setError("");
    api("/" + kind + "?limit=100")
      .then((d) => {
        if (active) setRows(d.data);
      })
      .catch((e) => {
        if (active) setError(e.message);
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [kind]);
  const fields = columns[kind];
  return (
    <>
      <h1>{title}</h1>
      <button disabled={busy} onClick={load}>
        {busy ? "Đang tải…" : "Làm mới"}
      </button>
      {error && <p role="alert">{error}</p>}
      {kind === "telemetry" && (
        <section className="panel">
          <label>
            Ô đỗ trên biểu đồ
            <select value={slotId} onChange={(e) => setSlotId(e.target.value)}>
              {["A01", "A02", "A03", "A04"].map((id) => (
                <option key={id}>{id}</option>
              ))}
            </select>
          </label>
          <TemperatureChart rows={rows} slotId={slotId} />
        </section>
      )}
      {kind === "sessions" && (
        <p className="muted">
          Lịch sử do hệ thống cũ ghi nhận. Phiên yêu cầu mới của bạn được hiển
          thị tại Bãi đỗ của bạn.
        </p>
      )}
      <div className="panel table">
        <table>
          <thead>
            <tr>
              {fields.map(([key, label]) => (
                <th key={key}>{label}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, i) => (
              <tr key={row.id ?? i}>
                {fields.map(([key]) => (
                  <td key={key}>{format(key, row[key])}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {!error && !rows.length && !busy && <p>Chưa có bản ghi.</p>}
      </div>
    </>
  );
}
