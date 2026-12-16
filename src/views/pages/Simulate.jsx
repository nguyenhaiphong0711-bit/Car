import React, { useState } from "react";
import { useNavigate } from "react-router-dom";
import SimulateTemplate from "../original/SimulateTemplate";
import { buildEvCarSvg } from "../original/car";
const ids = ["A01", "A02", "A03", "A04"];
export default function Simulate() {
  const navigate = useNavigate(),
    [target, setTarget] = useState("1"),
    [slots, setSlots] = useState(
      ids.map((id) => ({
        id,
        alignment: "EMPTY",
        cable: "NONE",
        temp: 25,
        ultra: "ok",
        sensor: "ok",
      })),
    ),
    [gas, setGas] = useState(12),
    [alarm, setAlarm] = useState(false),
    [lot, setLot] = useState({ cam: "ok", esp: "ok", gas: "ok" }),
    [log, setLog] = useState(
      "Mô phỏng trên trình duyệt · Không gửi lệnh tới thiết bị thật.",
    ),
    [popup, setPopup] = useState("");
  const danger = alarm || gas >= 95 || slots.some((s) => s.temp >= 60),
    fault =
      lot.gas === "fault" ||
      slots.every((s) => s.ultra === "fault" || s.sensor === "fault"),
    blocked = lot.cam !== "ok" || lot.esp !== "ok";
  const mode = (s) =>
    danger || fault || s.ultra === "fault" || s.sensor === "fault"
      ? "FAULT"
      : s.alignment === "EMPTY"
        ? "EMPTY"
        : s.alignment === "ALIGNED" && s.cable === "CONNECTED" && !blocked
          ? "CHARGING"
          : "PARKED";
  function patch(change) {
    setSlots((all) =>
      all.map((s, i) =>
        target === "all" || String(i + 1) === target ? { ...s, ...change } : s,
      ),
    );
  }
  function handle(e) {
    const btn = e.target.closest("button");
    if (!btn) return;
    const d = btn.dataset;
    if (d.simSlot) {
      setTarget(d.simSlot);
      return;
    }
    if (d.simAlign)
      patch({
        alignment: d.simAlign,
        ...(d.simAlign === "EMPTY" ? { cable: "NONE" } : {}),
      });
    if (d.simCable) patch({ cable: d.simCable });
    if (d.simThermal)
      patch({ temp: { NORMAL: 25, WARN: 45, DANGER: 65 }[d.simThermal] });
    if (d.simGas) setGas({ NORMAL: 12, WARN: 45, DANGER: 96 }[d.simGas]);
    if (d.simUnit) {
      const [key, value] = d.simUnit.split(":");
      patch({ [key === "temp" ? "sensor" : key]: value });
    }
    if (d.simLot) {
      const [key, value] = d.simLot.split(":");
      setLot((s) => ({ ...s, [key]: value }));
    }
    if (d.simNotif) setPopup(`Thông báo mô phỏng · ${btn.textContent}`);
    if (Object.keys(d).some((k) => k.startsWith("sim")))
      setLog(
        `${target === "all" ? "Toàn bãi" : ids[Number(target) - 1]} · ${btn.textContent} · Mô phỏng cục bộ`,
      );
  }
  const b = {
    ...Object.fromEntries(
      ["all", "1", "2", "3", "4"].map((value) => [
        `sim-slot-${value}`,
        {
          className: "seg-btn" + (target === value ? " is-active" : ""),
          "aria-pressed": target === value,
        },
      ]),
    ),
    "btn-sim-exit": { onClick: () => navigate("/") },
    "btn-sim-pccc": {
      onClick: () => {
        setAlarm(!alarm);
        setLog(!alarm ? "Mô phỏng báo động PCCC" : "Đã tắt báo động mô phỏng");
      },
    },
    "sim-target-pill": {
      children:
        target === "all"
          ? "Mục tiêu: Tất cả"
          : `Mục tiêu: Ô ${target} (${ids[Number(target) - 1]})`,
    },
    "sim-status-tag": {
      children: danger
        ? "PCCC mô phỏng"
        : fault
          ? "Lỗi cảm biến"
          : blocked
            ? "Chờ kết nối mô phỏng"
            : "Bình thường",
    },
    "sim-pccc-banner": { hidden: !danger },
    "sim-log-line": { children: log },
    "sim-preview-grid": {
      children: slots.map((s, i) => (
        <button
          key={s.id}
          type="button"
          className={`bay-card is-${mode(s).toLowerCase()}${String(i + 1) === target ? " is-selected" : ""}`}
          onClick={() => setTarget(String(i + 1))}
        >
          <div className="bay-head">
            <span className="bay-id">{s.id}</span>
          </div>
          <div className="bay-mid">
            <div
              className="bay-car"
              dangerouslySetInnerHTML={{
                __html: buildEvCarSvg(mode(s), s.alignment),
              }}
            />
          </div>
          <div className="bay-foot">
            <span>
              {mode(s)} · {s.temp} °C
            </span>
          </div>
        </button>
      )),
    },
    "sim-io-prio": {
      children: danger
        ? "P0"
        : fault
          ? "P1"
          : blocked
            ? "P2"
            : gas >= 40 || slots.some((s) => s.temp >= 40)
              ? "P3"
              : "P5",
    },
    "sim-io-relay": { children: danger || fault ? "NGẮT" : "ĐÓNG" },
    "sim-io-fan": {
      children: danger
        ? "100%"
        : gas >= 40 || slots.some((s) => s.temp >= 40)
          ? "50%"
          : "25%",
    },
    "sim-io-gas": { children: `${gas}%` },
  };
  return (
    <div onClick={handle}>
      <SimulateTemplate bindings={b} />
      {popup && (
        <div className="toast" role="status" onClick={() => setPopup("")}>
          {popup}
        </div>
      )}
    </div>
  );
}
