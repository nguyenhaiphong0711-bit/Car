import React, { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import { api } from "../services/api";
const colors = { EMPTY: "#e0f2eb", PARKED: "#fff0c2", CHARGING: "#8fe4cc" };
export default function ParkingMap() {
  const [state, setState] = useState(null),
    [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    const load = () =>
      api("/state")
        .then((d) => {
          if (active) setState(d);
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
  return (
    <>
      <h1>Sơ đồ ô đỗ</h1>
      <p>
        Sơ đồ minh họa bốn ô của mô hình. Trạng thái lấy từ thiết bị, vị trí
        trên sơ đồ không thay thế tọa độ hiệu chuẩn camera.
      </p>
      {error && <p role="alert">{error}</p>}
      <div className="panel">
        <svg
          viewBox="0 0 640 360"
          className="parking-map"
          role="img"
          aria-label="Sơ đồ bốn ô đỗ"
        >
          <rect x="20" y="20" width="600" height="320" rx="20" fill="#edf2f7" />
          {["A01", "A02", "A03", "A04"].map((id, i) => {
            const slot = state?.payload?.slots.find((s) => s.id === id);
            const x = 55 + (i % 2) * 300,
              y = 45 + Math.floor(i / 2) * 150;
            return (
              <g key={id}>
                <rect
                  x={x}
                  y={y}
                  width="230"
                  height="120"
                  rx="12"
                  fill={
                    state?.online
                      ? colors[slot?.status] || "#dbe3eb"
                      : "#dbe3eb"
                  }
                  stroke="#8ca5b3"
                />
                <text x={x + 20} y={y + 40} fontSize="26" fill="#102b3b">
                  {id}
                </text>
                <text x={x + 20} y={y + 80} fontSize="16" fill="#102b3b">
                  {state?.online
                    ? slot?.status || "Chưa có dữ liệu"
                    : "Chưa trực tuyến"}
                </text>
              </g>
            );
          })}
        </svg>
      </div>
      <Link to="/parking">Đăng ký ô đỗ và theo dõi phiên</Link>
    </>
  );
}
