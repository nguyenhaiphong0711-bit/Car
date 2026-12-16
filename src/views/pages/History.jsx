import React, { useEffect, useState } from "react";
import { api, downloadCsv } from "../services/api";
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
    ["measurement_source", "Nguồn số liệu"],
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
  if (key === "measurement_source")
    return value === "telemetry"
      ? "Theo telemetry, số đo thiếu để trống"
      : "Dữ liệu cũ, có thể ước tính";
  if (value === null || value === undefined) return "—";
  if (key.endsWith("_at")) return new Date(value).toLocaleString("vi-VN");
  return String(value);
}
export default function History({ kind, title }) {
  const [rows, setRows] = useState([]),
    [total, setTotal] = useState(0),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [slotId, setSlotId] = useState("A01");
  const [draft, setDraft] = useState({ q: "", slotId: "", from: "", to: "" }),
    [query, setQuery] = useState({ limit: 25, offset: 0 });
  const params = new URLSearchParams(
    Object.entries(query).filter(([, value]) => value !== ""),
  );
  const queryString = params.toString();
  useEffect(() => {
    let active = true;
    setBusy(true);
    setError("");
    api("/" + kind + "?" + queryString)
      .then((d) => {
        if (active) {
          setRows(d.data);
          setTotal(d.total);
        }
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
  }, [kind, queryString]);
  function search(e) {
    e.preventDefault();
    setQuery({
      ...draft,
      from: draft.from ? new Date(draft.from + "T00:00:00").toISOString() : "",
      to: draft.to ? new Date(draft.to + "T23:59:59.999").toISOString() : "",
      limit: 25,
      offset: 0,
    });
  }
  async function download() {
    try {
      await downloadCsv(
        "/" + kind + "/export?" + queryString,
        "sepcs-" + kind + ".csv",
      );
    } catch (e) {
      setError(e.message);
    }
  }
  const field = (name, value) => setDraft((d) => ({ ...d, [name]: value }));
  const fields = columns[kind];
  return (
    <>
      <h1>{title}</h1>
      <form className="search-form" onSubmit={search}>
        <label>
          Từ khóa
          <input
            value={draft.q}
            maxLength="100"
            onChange={(e) => field("q", e.target.value)}
          />
        </label>
        <label>
          Ô đỗ
          <select
            value={draft.slotId}
            onChange={(e) => field("slotId", e.target.value)}
          >
            <option value="">Tất cả</option>
            {["A01", "A02", "A03", "A04"].map((id) => (
              <option key={id}>{id}</option>
            ))}
          </select>
        </label>
        <label>
          Từ ngày
          <input
            type="date"
            value={draft.from}
            onChange={(e) => field("from", e.target.value)}
          />
        </label>
        <label>
          Đến ngày
          <input
            type="date"
            value={draft.to}
            onChange={(e) => field("to", e.target.value)}
          />
        </label>
        <button disabled={busy}>Tìm kiếm</button>
      </form>
      <button disabled={busy} onClick={download}>
        Xuất CSV (tối đa 1.000 dòng)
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
          Dữ liệu phiên sạc do Python Hub ghi nhận. Phiên yêu cầu cá nhân được
          hiển thị tại Bãi đỗ của bạn.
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
      <p>
        {total} bản ghi · Trang {Math.floor(query.offset / query.limit) + 1}
      </p>
      <button
        disabled={busy || query.offset === 0}
        onClick={() =>
          setQuery((q) => ({ ...q, offset: Math.max(0, q.offset - q.limit) }))
        }
      >
        Trang trước
      </button>
      <button
        disabled={busy || query.offset + query.limit >= total}
        onClick={() => setQuery((q) => ({ ...q, offset: q.offset + q.limit }))}
      >
        Trang sau
      </button>
    </>
  );
}
