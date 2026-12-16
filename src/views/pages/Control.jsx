import React, { useEffect, useState } from "react";
import { io } from "socket.io-client";
import { api, base, setSession } from "../services/api";
export default function Control() {
  const [message, setMessage] = useState("");
  async function send(body) {
    try {
      const result = await api("/control", body);
      setMessage(result.message + " Mã lệnh " + result.commandId);
    } catch (e) {
      setMessage(e.message);
    }
  }
  return (
    <>
      <h1>Điều khiển</h1>
      <p>
        Cần tài khoản quản trị. Kết quả thực hiện được theo dõi tại trang Tổng
        quan.
      </p>
      <section className="panel">
        <button
          className="danger"
          onClick={() => send({ action: "emergency" })}
        >
          Dừng khẩn cấp
        </button>
        <button onClick={() => send({ action: "reset" })}>Reset</button>
        <button onClick={() => send({ action: "arm" })}>Arm</button>
      </section>
      {["A01", "A02", "A03", "A04"].map((id) => (
        <section className="panel" key={id}>
          <strong>{id}</strong>
          <button onClick={() => send({ slotId: id, pillarState: "CHARGING" })}>
            Yêu cầu sạc
          </button>
          <button onClick={() => send({ slotId: id, pillarState: "STOP" })}>
            Dừng sạc
          </button>
        </section>
      ))}
      <p role="status">{message}</p>
    </>
  );
}
