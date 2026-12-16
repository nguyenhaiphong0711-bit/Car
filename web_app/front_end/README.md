# SEPCS Web App — Thư mục Front-End (`web_app/front_end`)

Thư mục này tập trung toàn bộ tầng **giao diện người dùng (UI), kiểu dáng, PWA và kết xuất 8 trang SPA** của Web SEPCS, tách biệt rõ với tầng xử lý dữ liệu/API ở `../back_end/`.

## Danh sách file và chức năng

| File | Vai trò chính |
|---|---|
| `index.html` | Cấu trúc HTML 8 trang SPA (Giới thiệu, Bãi đỗ, Cảm biến, Điều khiển, An toàn, Bản đồ, Lịch sử, Mô phỏng). Đã loại bỏ nút `Thử gửi OS` và `Thử gửi` thông báo. |
| `styles.css` | Toàn bộ CSS giao diện GeForce Dark/Light, responsive Desktop/Mobile/Tablet |
| `js/charts_nav.js` | Vẽ biểu đồ Sparkline & Canvas nhiệt độ/công suất từng ô, hình minh họa xe điện (EV SVG), điều hướng tab sạch (không `#hash`), mobile drawer & khóa ô đơn |
| `js/pages_render.js` | Kết xuất toàn bộ nội dung giao diện (`renderGlobal`, `renderParkingPage`, `renderSensorsPage`, `renderControlPage`, `renderSafetyPage`, `renderSimulatePage`, `render`) |
| `js/events_boot.js` | Xử lý mô phỏng trang 6, gán sự kiện DOM (đã loại bỏ `runTestPopup`), vòng lặp cập nhật live & khởi chạy `BOOT` |
| `manifest.json`, `sw.js`, `icon-192.png` | Tài nguyên PWA & Service Worker phục vụ thông báo gốc hệ điều hành |
| `sepcs.html` | Bản đóng gói 1 file duy nhất để mở offline trực tiếp bằng trình duyệt (đồng bộ từ `front_end` + `back_end`) |

## Thứ tự nạp script trong `index.html`

1. Tầng Back-End (`../back_end/`): `config_state.js` → `telemetry_camera.js` → `network_mqtt_supabase.js` → `auth_notify_safety.js`
2. Tầng Front-End (`./js/`): `charts_nav.js` → `pages_render.js` → `events_boot.js`
