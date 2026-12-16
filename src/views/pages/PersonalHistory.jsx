import React, { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import HistoryTemplate from "../original/HistoryTemplate";
import { useSession } from "../hooks/useSession";
import { api } from "../services/api";
export default function PersonalHistory() {
  const session = useSession(),
    navigate = useNavigate();
  const [data, setData] = useState([]),
    [filter, setFilter] = useState("ALL"),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  async function load() {
    setBusy(true);
    try {
      const r = await api("/parking/bootstrap");
      setData(r.sessions || []);
      setError("");
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    load();
  }, []);
  const rows = data.filter((s) => filter === "ALL" || s.slot_id === filter);
  const durations = rows
    .filter(
      (s) =>
        s.ended_at &&
        Number.isFinite(Date.parse(s.requested_at)) &&
        Number.isFinite(Date.parse(s.ended_at)),
    )
    .map((s) =>
      Math.max(
        0,
        (Date.parse(s.ended_at) - Date.parse(s.requested_at)) / 60000,
      ),
    );
  const b = {
    "uh-col-soc": { children: "Pin mục tiêu" },
    "uh-col-dur": { children: "Thời lượng phiên" },
    "uh-account-sub": { children: session.user.email },
    "uh-slot-filter": {
      value: filter,
      onChange: (e) => setFilter(e.target.value),
    },
    "btn-uh-refresh": { disabled: busy, onClick: load },
    "uh-total": { children: rows.length },
    "uh-active": { children: rows.filter((s) => !s.ended_at).length },
    "uh-energy": { children: "—" },
    "uh-avg-dur": {
      children: durations.length
        ? `${Math.round(durations.reduce((a, b) => a + b, 0) / durations.length)}p`
        : "—",
    },
    "uh-sync-pill": {
      children: busy ? "Đang tải" : error ? "Chưa tải được" : "Đã tải",
      className: "status-pill is-muted",
    },
    "uh-empty-box": { hidden: rows.length > 0 || busy || !!error },
    "btn-uh-go-parking": { onClick: () => navigate("/") },
    "uh-table-wrap": { hidden: rows.length === 0 },
    "uh-table-body": {
      children: rows.map((s) => (
        <tr key={s.id}>
          <td>{new Date(s.requested_at).toLocaleString("vi-VN")}</td>
          <td>{s.slot_id}</td>
          <td>{s.target_soc}%</td>
          <td>
            {s.ended_at
              ? `${Math.max(0, Math.round((Date.parse(s.ended_at) - Date.parse(s.requested_at)) / 60000))}p`
              : "—"}
          </td>
          <td>—</td>
          <td>—</td>
          <td>{s.ended_at ? "Đã đóng" : "Đang mở"}</td>
        </tr>
      )),
    },
    "uh-slot-stats-sub": { children: `${rows.length} lượt` },
    "uh-slot-stats-grid": {
      children: ["A01", "A02", "A03", "A04"].map((id) => (
        <div className="kpi-chip" key={id}>
          <span className="kpi-label">{id}</span>
          <strong className="kpi-val">
            {rows.filter((s) => s.slot_id === id).length}
          </strong>
        </div>
      )),
    },
  };
  return (
    <>
      <HistoryTemplate bindings={b} />
      <p className="wrap text-muted">
        Thống kê tối đa 50 phiên gần nhất. Thời lượng tính từ lúc yêu cầu mở
        phiên, không phải thời gian thực sạc. Số đo điện năng và pin thực tế
        chưa có sẽ để trống.
      </p>
      {error && (
        <div className="wrap">
          <p role="alert">{error}</p>
        </div>
      )}
    </>
  );
}
