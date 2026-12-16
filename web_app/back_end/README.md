# SEPCS Web App — Thư mục Back-End (`web_app/back_end`)

Thư mục này tập trung toàn bộ tầng **xử lý dữ liệu, cấu hình, kết nối mạng/Cloud, phân quyền và logic an toàn** của Web SEPCS để dễ kiểm tra và bảo trì tách biệt với giao diện (`../front_end/`).

## Danh sách file và chức năng

| File | Vai trò chính |
|---|---|
| `config_state.js` | Cấu hình phần cứng (`ESP32`/`ESP8266`), lưu/đọc `localStorage` (Hardware, Cloud EMQX/Supabase, Camera, Theme), kho trạng thái `appState`, dữ liệu baseline 4 ô sạc và toán học công suất / quạt tự động |
| `telemetry_camera.js` | Chuẩn hóa telemetry cảm biến (nhiệt độ DS18B20, khí gas MQ-135, RoR, kết nối), parser Camera AI & barie, hệ thống ưu tiên sự cố `P0 → P5`, danh sách trạng thái cảm biến |
| `network_mqtt_supabase.js` | Cầu nối HTTP tới Cloud Hub & mạch ESP32/ESP8266 LAN, client MQTT 3.1.1 thuần JavaScript qua WebSocket (EMQX Cloud TLS), đồng bộ & ghi lịch sử Supabase PostgREST |
| `auth_notify_safety.js` | Phân quyền 3 cấp (`Guest < User < Admin`), động cơ thông báo hệ điều hành thực (Windows / Android / macOS / iOS PWA — chỉ gửi khi có sự cố thực hoặc cấp quyền, đã loại bỏ mục gửi thử thông báo), lịch sử sạc cá nhân, ảnh từ chối đỗ lệch, và điều khiển an toàn 2 bước (`Trip` / `Reset` / `Arm`) |
| `hub_server.py` | Điểm khởi chạy nhanh máy chủ Python Back-End (trỏ tới `Project/cloud_hub/sepcs_cloud_hub.py`, mở HTTP cổng `18891` + EMQX TLS + Supabase + API `/api/camera-slots`, `/api/hub/health`, `/api/camera-snapshot`) |

## Khởi chạy máy chủ Back-End cục bộ

```powershell
# Từ Project/
npm run start:hub

# Hoặc trực tiếp từ web_app/back_end/
python hub_server.py
```
