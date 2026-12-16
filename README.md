# SEPCS

Ứng dụng bãi đỗ và sạc xe điện sử dụng Node.js, Express MVC, React và Supabase. Toàn bộ web dùng một package.json, một lệnh chạy và một cổng HTTP.

```text
Car/
├── src/
│   ├── config/           # Cấu hình Supabase, môi trường
│   ├── models/           # Truy cập dữ liệu và trạng thái thiết bị
│   ├── controllers/      # Nhận request và trả response
│   ├── routes/           # Định nghĩa API
│   ├── middlewares/      # Xác thực và phân quyền
│   ├── services/         # Nghiệp vụ bãi đỗ, MQTT và Camera
│   ├── validators/       # Kiểm tra dữ liệu đầu vào
│   ├── views/            # Giao diện React
│   │   ├── pages/
│   │   ├── components/
│   │   ├── hooks/
│   │   ├── services/
│   │   ├── App.jsx
│   │   └── main.jsx
│   └── app.js            # Cấu hình Express
├── public/               # Ảnh và tài nguyên tĩnh
├── database/migrations/  # SQL bổ sung nghiệp vụ bãi đỗ
├── tests/                # Backend, trình duyệt và Python
├── camera_vision/        # AI Camera Python
├── cloud_hub/            # Python xử lý ảnh và tích hợp thiết bị
├── firmware/             # ESP32, ESP8266
├── launcher/             # Công cụ phần cứng Windows
├── server.js             # Khởi chạy ứng dụng Node.js
├── index.html            # Điểm vào React qua Vite
├── vite.config.js
├── .env.example
└── package.json
```

Luồng MVC là `React View → Route → Middleware → Controller → Service/Model → Supabase`. Controller xử lý HTTP. Model chứa truy vấn database. Service xử lý nghiệp vụ và giao tiếp thiết bị. React nằm ở `src/views` và gọi API cùng origin.

Không còn thư mục client, server hoặc web_app. Mã web cũ vẫn có trong lịch sử Git.

Cài Node.js 20 trở lên, chép `.env.example` thành `.env`, điền cấu hình Supabase của dự án hiện có, rồi chạy tại thư mục gốc.

```bash
npm install
npm run dev
```

Mở http://127.0.0.1:3001. Express xử lý API, Vite được gắn vào cùng tiến trình để phục vụ React và cập nhật giao diện khi sửa code. Không cần mở terminal riêng cho frontend và backend. Windows có thể chạy `START_SEPCS.bat`.

Để chạy bản build.

```bash
npm run build
npm start
```

Express phục vụ React trong `dist/`, API và Socket.IO trên cùng cổng. Cấu hình kết nối chỉ nằm trong `.env`. Nếu còn file `cloud_hub/.env.local` từ gói gốc, Node và Python vẫn đọc nó làm cấu hình dự phòng.

Trước khi dùng đặt chỗ và phiên cá nhân, chạy `database/migrations/001_parking.sql` trong Supabase SQL Editor. Migration đã được thử trên PostgreSQL cục bộ, chưa áp dụng vào database trực tuyến. Các bảng lịch sử cũ được giữ nguyên.

Đã có dashboard bốn ô, đăng nhập, phân quyền admin, đặt/hủy chỗ, yêu cầu sạc và dừng, kết thúc phiên, hồ sơ cá nhân, lịch sử lệnh, biểu đồ nhiệt độ, trạng thái Camera AI và điều khiển quản trị. Đăng ký, khôi phục mật khẩu, bản đồ, thông báo PWA và khôi phục lệnh treo còn đang chuyển đổi. Mức pin mục tiêu hiện chỉ lưu trong hồ sơ vì thiết bị chưa đo SOC.

AI Camera và Python Hub tiếp tục dùng Python để xử lý ảnh và kết nối phần cứng. Các phần này thuộc cùng repository và dùng chung `.env`, nhưng chạy bằng Python.

```bash
npm run start:hub
npm run start:camera
```

Dataset, model AI (.onnx, .pt), tài liệu Office/PDF và EXE vẫn được giữ trong gói dự án gốc. Chép model vào `camera_vision/models` để chạy AI. Mật khẩu và cấu hình riêng không có trong Git.

Các lệnh kiểm tra gồm `npm test`, `npm run test:e2e`, `npm run test:python`, `npm run check` và `npm run check:hub`. Kiểm thử trình duyệt cần cài Chromium bằng `npx playwright install chromium --only-shell` hoặc đặt biến `PLAYWRIGHT_CHROMIUM_EXECUTABLE` trỏ tới Chromium có sẵn.

Chi tiết nghiệp vụ và giới hạn phần cứng nằm trong [hướng dẫn tái cấu trúc](docs/TAI-CAU-TRUC-MVC.md).
