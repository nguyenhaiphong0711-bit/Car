import React, { useState } from "react";
import ControlTemplate from "../original/ControlTemplate";
import { useDeviceState } from "../hooks/useDeviceState";
import { api } from "../services/api";
export default function Control() {
  const device = useDeviceState(),
    p = device.payload,
    a = p?.actuators;
  const [message, setMessage] = useState(""),
    [busy, setBusy] = useState(false);
  async function send(body) {
    if (busy) return;
    setBusy(true);
    try {
      const result = await api("/control", body);
      setMessage(result.message + " Mã lệnh " + result.commandId);
    } catch (e) {
      setMessage(e.message);
    } finally {
      setBusy(false);
    }
  }
  const button = (body) => ({
    disabled: busy || !device.online,
    onClick: () => send(body),
  });
  const read = (v) => (device.online ? (v ?? "—") : "—");
  const bindings = {
    ...Object.fromEntries(
      [0, 25, 50, 75, 100].map((v) => [
        `fan-${v}`,
        {
          ...button({ fanLevel: v }),
          className: `btn btn-sm ${device.online && a?.fanLevel === v ? "btn-nv" : "btn-outline"}`,
          "aria-pressed": device.online && a?.fanLevel === v,
        },
      ]),
    ),
    "ctl-mode-pill": {
      children: device.online ? "Thiết bị trực tuyến" : "Chưa trực tuyến",
      className: "status-pill is-muted",
    },
    "ctl-prio-badge": { children: read(p?.priorityLevel) },
    "ctl-prio-title": { children: read(p?.priorityReason) },
    "ctl-prio-reason": { children: "Theo trạng thái thực tế từ thiết bị" },
    "ctl-gate-val": { children: read(a?.gate) },
    "ctl-relay-val": { children: read(a?.relay) },
    "ctl-fan-val": {
      children: device.online && a?.fanLevel != null ? `${a.fanLevel}%` : "—",
    },
    "ctl-buzzer-val": { children: read(a?.buzzer) },
    "btn-gate-open": button({ gate: "OPEN" }),
    "btn-gate-close": button({ gate: "CLOSED" }),
    "btn-relay-reset": button({ action: "reset" }),
    "btn-relay-arm": button({ action: "arm" }),
    "btn-relay-trip": button({ action: "emergency" }),
    "btn-buzzer-toggle": {
      ...button({ buzzer: a?.buzzer === "ON" ? "OFF" : "ON" }),
      children: a?.buzzer === "ON" ? "Tắt còi" : "Bật còi",
    },
    "ctl-pillars-summary": {
      children: device.online
        ? `${p?.slots?.filter((s) => s.status === "CHARGING").length ?? 0}/4 trụ đang sạc`
        : "Chờ dữ liệu thiết bị",
    },
    "ctl-pillars-grid": {
      children: ["A01", "A02", "A03", "A04"].map((id) => (
        <div className="nv-panel ctrl-card" key={id}>
          <div className="ctrl-head">
            <h3>{id}</h3>
            <span className="ctrl-state mono">
              {read(p?.slots?.find((s) => s.id === id)?.status)}
            </span>
          </div>
          <div className="ctrl-actions">
            <button
              className="btn btn-nv btn-sm"
              {...button({ slotId: id, pillarState: "CHARGING" })}
            >
              Yêu cầu sạc
            </button>
            <button
              className="btn btn-outline btn-sm"
              {...button({ slotId: id, pillarState: "STOP" })}
            >
              Dừng sạc
            </button>
          </div>
        </div>
      )),
    },
    "ctl-note": {
      children:
        "Lệnh được gửi qua MQTT. Chờ telemetry để xác nhận kết quả thực tế.",
    },
  };
  return (
    <>
      <ControlTemplate bindings={bindings} />
      <div className="wrap">
        <p role="status">{message}</p>
        {device.error && <p role="alert">{device.error}</p>}
      </div>
    </>
  );
}
