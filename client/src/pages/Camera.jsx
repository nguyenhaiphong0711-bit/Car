import React, { useEffect, useState } from "react";
import { api } from "../services/api";
export default function Camera() {
  const [data, setData] = useState(null),
    [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    const load = () =>
      Promise.all([api("/camera/health"), api("/camera/slots")])
        .then(([health, slots]) => {
          if (active) {
            setData({ health, slots });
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
  return (
    <>
      <h1>Camera AI</h1>
      <p>Trạng thái từ dịch vụ Python tại bãi đỗ.</p>
      {error && <p role="alert">{error}</p>}
      <div className="panel">
        <pre>
          {data ? JSON.stringify(data, null, 2) : "Đang chờ dữ liệu Camera AI…"}
        </pre>
      </div>
    </>
  );
}
