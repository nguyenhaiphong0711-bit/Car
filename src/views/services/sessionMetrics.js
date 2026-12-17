export function commandAckLabel(command) {
  return (
    {
      PROCESSED: "ESP đã xử lý lệnh",
      BOOT_MISMATCH: "ESP từ chối: phiên khởi động đã đổi",
      BOOT_CHANGED: "ESP khởi động lại, chưa rõ kết quả cũ",
      STALE_COMMAND: "ESP từ chối lệnh cũ",
    }[command.ack_status] || "Chưa có ACK từ ESP"
  );
}
export function metric(value, unit, digits = 1) {
  if (value === null || value === undefined || !Number.isFinite(Number(value)))
    return "—";
  return `${Number(value).toFixed(digits)} ${unit}`;
}
