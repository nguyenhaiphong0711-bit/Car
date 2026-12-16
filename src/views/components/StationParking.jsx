import React, { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import ParkingTemplate from "../original/ParkingTemplate";
import { buildEvCarSvg } from "../original/car";
const labels = {
  EMPTY: "Trống",
  PARKED: "Đang đỗ · Chưa sạc",
  CHARGING: "Đang sạc",
  RESERVED: "Đã đặt chỗ",
  CONFIRMING: "Chờ xác nhận",
  FAULT: "Khóa PCCC",
};
const ids = ["A01", "A02", "A03", "A04"];
function Spark({ samples, field, label }) {
  const values = samples.map((s) => s[field]).filter(Number.isFinite);
  if (values.length < 2)
    return (
      <div className="mini-sparkline spark-empty" role="img" aria-label={label}>
        Chờ dữ liệu biểu đồ
      </div>
    );
  const min = Math.min(...values) - 1,
    max = Math.max(...values) + 1;
  return (
    <svg
      className="mini-sparkline"
      viewBox="0 0 440 84"
      role="img"
      aria-label={label}
    >
      <polyline
        fill="none"
        stroke="var(--nv-green)"
        strokeWidth="2"
        points={values
          .map(
            (v, i) =>
              `${(i / (values.length - 1)) * 440},${80 - ((v - min) / (max - min)) * 76}`,
          )
          .join(" ")}
      />
    </svg>
  );
}
export default function StationParking({
  device = { online: false, payload: null },
  data,
  act,
  actionsReady = true,
  busy = null,
  targetSoc = 80,
  setTargetSoc,
  error = "",
  notice = "",
}) {
  const [selected, setSelected] = useState(null),
    [samples, setSamples] = useState([]);
  const previous = useRef(null);
  const p = device.payload,
    slots = p?.slots || [];
  const live = device.online;
  const slot = slots.find((s) => s.id === selected),
    own = data?.slots?.find((s) => s.id === selected);
  const temp = slot?.tempC ?? slot?.temp_c ?? slot?.temperature;
  const power = slot?.chargePower;
  useEffect(() => {
    if (!live || !slot) return;
    if (
      previous.current?.payload === p &&
      previous.current?.selected === selected
    )
      return;
    previous.current = { payload: p, selected };
    setSamples((v) =>
      [
        ...v.filter((s) => s.id === selected),
        { id: selected, temp, power },
      ].slice(-60),
    );
  }, [selected, temp, power, p, live]);
  useEffect(() => {
    if (selected)
      document
        .querySelector(`#bays-grid [aria-label^="Ô ${selected}"]`)
        ?.scrollIntoView({
          block: "nearest",
          inline: "center",
          behavior: "smooth",
        });
  }, [selected]);
  const move = (step) => {
    const i = ids.indexOf(selected);
    setSelected(ids[(Math.max(0, i) + step + 4) % 4]);
  };
  const free = live ? slots.filter((s) => s.status === "EMPTY").length : "—";
  const unavailable = own?.hasSession || own?.reserved;
  function actions() {
    if (!act)
      return (
        <Link to="/login" className="btn btn-nv">
          Đăng nhập để đặt chỗ và sạc
        </Link>
      );
    const disabled = busy !== null || !actionsReady;
    return (
      <>
        {!unavailable && (
          <button
            className="btn btn-outline"
            disabled={disabled || !live}
            onClick={() => act("reserve", selected)}
          >
            Đặt chỗ
          </button>
        )}
        {own?.reservedByMe && (
          <button
            className="btn btn-outline"
            disabled={disabled}
            onClick={() => act("cancel-reservation", selected)}
          >
            Hủy đặt chỗ
          </button>
        )}
        {!own?.hasSession && (!own?.reserved || own?.reservedByMe) && (
          <button
            className="btn btn-nv"
            disabled={disabled || !live}
            onClick={() => act("start-session", selected)}
          >
            Bắt đầu sạc
          </button>
        )}
        {own?.sessionByMe && (
          <>
            <button
              className="btn btn-outline"
              disabled={disabled || !live}
              onClick={() => act("stop-charge", selected)}
            >
              Yêu cầu dừng sạc
            </button>
            <button
              className="btn btn-outline"
              disabled={disabled || !live}
              onClick={() => act("finish-session", selected)}
            >
              Kết thúc sau khi xe rời ô
            </button>
          </>
        )}
      </>
    );
  }
  const b = {
    "pk-free": { children: `${free}/4` },
    "pk-chg": {
      children: live
        ? slots.filter((s) => s.status === "CHARGING").length
        : "—",
    },
    "pk-fan": {
      children:
        live && (p?.actuators?.fanLevel ?? p?.fanPct) != null
          ? `${p.actuators?.fanLevel ?? p.fanPct}%`
          : live && p?.fanLevel != null
            ? `${p.fanLevel}%`
            : "—",
    },
    "pk-gas": {
      children:
        live && (p?.gas_pct ?? p?.gasPct ?? p?.gas) != null
          ? `${p.gas_pct ?? p.gasPct ?? p.gas}%`
          : "—",
    },
    "pk-status": {
      children: live ? p?.priorityReason || "Trực tuyến" : "Chờ kết nối",
    },
    "pk-gate-tag": {
      children: `Barie: ${live ? (p?.actuators?.gate ?? p?.gateState ?? p?.gate ?? "Chưa có dữ liệu") : "—"}`,
    },
    "btn-bay-prev": { onClick: () => move(-1) },
    "btn-bay-next": { onClick: () => move(1) },
    "mobile-bay-nums": {
      children: ids.map((id, i) => (
        <button
          type="button"
          key={id}
          className={"bay-num-btn" + (selected === id ? " is-active" : "")}
          role="tab"
          aria-selected={selected === id}
          onClick={() => setSelected(id)}
        >
          <span className="bay-num-dot" />
          <span>{i + 1}</span>
        </button>
      )),
    },
    "bays-grid": {
      children: ids.map((id) => {
        const s = slots.find((x) => x.id === id),
          meta = data?.slots?.find((x) => x.id === id);
        const status = live
          ? meta?.reserved
            ? "RESERVED"
            : s?.status || "UNKNOWN"
          : "UNKNOWN";
        const mode = status === "UNKNOWN" ? "EMPTY" : status;
        return (
          <button
            key={id}
            type="button"
            className={`bay-card is-${mode.toLowerCase()}${selected === id ? " is-selected" : ""}`}
            role="option"
            aria-selected={selected === id}
            aria-label={`Ô ${id} · ${labels[status] || "Chưa có dữ liệu"}`}
            onClick={() => setSelected(selected === id ? null : id)}
          >
            <div className="bay-head">
              <div className="bay-id-group">
                <span className="bay-id">{id}</span>
                <span
                  className="bay-hw-tag"
                  hidden={!meta?.reservedByMe && !meta?.sessionByMe}
                >
                  {meta?.reservedByMe ? "Bạn đã đặt chỗ" : "Phiên của bạn"}
                </span>
              </div>
            </div>
            <div className="bay-mid">
              <div
                className="bay-car"
                aria-hidden="true"
                dangerouslySetInnerHTML={{
                  __html: buildEvCarSvg(mode, s?.alignment),
                }}
              />
              <div className="bay-meta">
                <div className="bay-env mono">
                  {live
                    ? (s?.tempC ?? s?.temp_c ?? s?.temperature ?? "—")
                    : "—"}{" "}
                  °C
                </div>
              </div>
            </div>
            <div className="bay-foot">
              <div className="bay-foot-row">
                <span className="bay-stage">
                  {labels[status] || "Chưa có dữ liệu"}
                </span>
                <span className="bay-soc mono">
                  {live && s?.soc != null ? `${s.soc}%` : "—"}
                </span>
              </div>
              <div className="charge-bar" aria-hidden="true">
                <div
                  className="charge-bar-fill"
                  style={{
                    width:
                      live && Number.isFinite(s?.soc)
                        ? `${Math.max(0, Math.min(100, s.soc))}%`
                        : "0%",
                  }}
                />
              </div>
            </div>
          </button>
        );
      }),
    },
    "bay-pick-prompt": {
      hidden: !!selected,
      children: (
        <>
          <div className="bay-pick-title">
            Chọn một ô để xem trạng thái và điều khiển
          </div>
          <p className="bay-pick-sub">
            Chọn ô chỉ mở phần theo dõi, chưa giữ chỗ. Dùng nút Đặt chỗ để giữ ô
            trong 5 phút. Phiên đang mở chỉ kết thúc khi thiết bị xác nhận xe đã
            rời ô.
          </p>
        </>
      ),
    },
    "bay-detail-panel": { hidden: !selected },
    "sel-title": { children: `Ô ${selected || "A01"}` },
    "sel-tag": {
      children: own?.reservedByMe
        ? "Bạn đã đặt chỗ"
        : own?.sessionByMe
          ? "Phiên của bạn"
          : "—",
    },
    "sel-temp-val": { children: live && temp != null ? `${temp} °C` : "— °C" },
    "sel-temp-sub": { children: live ? "Theo cảm biến" : "Chưa có dữ liệu" },
    "sel-power-val": {
      children: live && power != null ? `${power}% PWM` : "—",
    },
    "sel-power-sub": { children: "Mức điều khiển PWM, không phải số đo W" },
    "pk-temp-chart": {
      element: (
        <Spark
          samples={samples}
          field="temp"
          label="Biểu đồ nhiệt độ ô đang chọn"
        />
      ),
    },
    "pk-power-chart": {
      element: (
        <Spark
          samples={samples}
          field="power"
          label="Biểu đồ công suất sạc ô đang chọn"
        />
      ),
    },
    "sel-state": {
      children: live
        ? labels[slot?.status] || "Chưa có dữ liệu"
        : "Chưa trực tuyến",
    },
    "sel-cam": {
      children: live
        ? [slot?.alignment, slot?.cable ?? slot?.cableState]
            .filter(Boolean)
            .join(" · ") || "Chưa có dữ liệu"
        : "Chưa có dữ liệu",
    },
    "sel-relay": {
      children:
        live && slot?.status === "CHARGING"
          ? "Đang cấp điện"
          : "Chưa xác nhận cấp điện",
    },
    "sel-actions": { children: actions() },
    "sel-meter-wrap": { hidden: true },
    "sel-soc-wrap": {
      children: (
        <>
          <span className="field-label">Mức pin sạc</span>
          <div
            className="soc-selector"
            role="group"
            aria-label="Chọn mức pin sạc"
          >
            {[80, 90, 100].map((v) => (
              <button
                className={"soc-btn" + (targetSoc === v ? " is-active" : "")}
                key={v}
                type="button"
                aria-pressed={targetSoc === v}
                onClick={() => setTargetSoc?.(v)}
              >
                {v}%
              </button>
            ))}
          </div>
          <p className="text-muted">
            Mức pin mục tiêu lưu trong hồ sơ. Model chưa đo SOC thực tế.
          </p>
        </>
      ),
    },
  };
  return (
    <>
      <ParkingTemplate bindings={b} />
      <div className="wrap">
        <p className="text-muted" role="status">
          {live ? "Thiết bị trực tuyến" : "Chưa có kết nối thiết bị trực tuyến"}
        </p>
        {error && <p role="alert">{error}</p>}
        {notice && <p role="status">{notice}</p>}
      </div>
    </>
  );
}
