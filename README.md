# SEPCS

Ứng dụng bãi đỗ và sạc xe điện sử dụng Node.js, Express MVC, React và Supabase. Toàn bộ web dùng một package.json, một lệnh chạy và một cổng HTTP.

Hướng dẫn cài đặt tập trung: [CAI-DAT.md](docs/CAI-DAT.md). Chạy `yarn setup`, `yarn doctor` và áp dụng `database/INSTALL.sql` để tránh thiếu từng phần schema.
Giao diện React giữ bố cục đen/xanh, menu ngang và các template từ bản ZIP gốc. Xem [Giao diện gốc](docs/GIAO-DIEN-GOC.md) về cách nối giao diện với API MVC.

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

Cài Node.js 22 trở lên và Yarn 1.22.22, chép `.env.example` thành `.env`, điền cấu hình Supabase của dự án hiện có, rồi chạy tại thư mục gốc.

```bash
yarn install
yarn dev
```

Mở http://127.0.0.1:3001. Express xử lý API, Vite được gắn vào cùng tiến trình để phục vụ React và cập nhật giao diện khi sửa code. Không cần mở terminal riêng cho frontend và backend. Windows có thể chạy `START_SEPCS.bat`.

Để chạy bản build.

```bash
yarn build
yarn start
```

Express phục vụ React trong `dist/`, API và Socket.IO trên cùng cổng. Cấu hình kết nối chỉ nằm trong `.env`. Nếu còn file `cloud_hub/.env.local` từ gói gốc, Node và Python vẫn đọc nó làm cấu hình dự phòng.

Trước khi dùng đầy đủ nghiệp vụ, chạy các file `database/migrations/001_parking.sql`, `002_history_and_review.sql`, `003_user_alerts.sql`, `004_admin_users.sql`, `005_measured_sessions.sql`, `006_node_jwt_sessions.sql`, `007_private_history_reads.sql` theo thứ tự trong Supabase SQL Editor. Các migration đã được thử trên PostgreSQL cục bộ, chưa áp dụng vào database trực tuyến. Các bảng lịch sử cũ được giữ nguyên. Nếu tạo Supabase mới, cần tạo schema lịch sử và hồ sơ bằng hai file SQL trong cloud_hub trước, như hướng dẫn chi tiết.

Các phần web đã có trong bản hiện tại.

- Đăng nhập, đăng ký, xác nhận email, khôi phục và đổi mật khẩu, đăng xuất phiên.
- Dashboard bốn ô, sơ đồ ô đỗ, đặt/hủy chỗ, mở/kết thúc phiên và yêu cầu sạc/dừng sạc.
- Hồ sơ cá nhân, lịch sử yêu cầu, thông báo theo ô theo dõi và đánh dấu đã đọc.
- Lịch sử cảm biến/phiên sạc/cảnh báo với từ khóa, ô đỗ, ngày, phân trang và CSV.
- Trang Camera AI và ảnh từ chối sạc P2, điều khiển quản trị, đối chiếu lệnh treo.
- Quản lý vai trò người dùng với nhật ký và bảo vệ quản trị viên cuối cùng.
- PWA và thông báo trình duyệt khi ứng dụng đang mở.

Validation sử dụng Joi. Tìm kiếm lịch sử và tài khoản dùng regex PostgreSQL `~*`, có escape ký tự đặc biệt và bind tham số. Không nhận đoạn SQL từ trình duyệt. Dự án dùng `yarn.lock`, không dùng package-lock hoặc Zod.

Trong Supabase Authentication, đặt Site URL theo CLIENT_ORIGIN và thêm URL `CLIENT_ORIGIN/auth/callback` vào Redirect URLs để email xác nhận/khôi phục quay lại đúng ứng dụng. Các trang callback xử lý phiên và xóa token khỏi URL. Access JWT do Node.js ký được giữ trong RAM. Refresh JWT ở cookie HttpOnly, ứng dụng tự khôi phục phiên sau khi tải lại trang. Đăng xuất thu hồi phiên trong database.

Mức pin mục tiêu chỉ lưu trong hồ sơ vì thiết bị chưa đo SOC. PUBLISHED chỉ thể hiện broker đã nhận bản tin. REVIEWED ghi nhận admin đã đối chiếu trạng thái, không thay thế ACK của firmware. Thông báo trình duyệt chưa hỗ trợ push sau khi đóng ứng dụng. Sơ đồ bãi là minh họa bốn ô, không phải tọa độ camera.

AI Camera và Python Hub tiếp tục dùng Python để xử lý ảnh và kết nối phần cứng. Các phần này thuộc cùng repository và dùng chung `.env`, nhưng chạy bằng Python.

```bash
yarn start:hub
yarn start:camera
```

Dataset, model AI (.onnx, .pt), tài liệu Office/PDF và EXE vẫn được giữ trong gói dự án gốc. Chép model vào `camera_vision/models` để chạy AI. Mật khẩu và cấu hình riêng không có trong Git.

Các lệnh kiểm tra gồm `yarn test`, `yarn test:e2e`, `yarn test:python`, `yarn check:syntax` và `yarn check:hub`. Kiểm thử trình duyệt cần cài Chromium bằng `yarn playwright install chromium --only-shell` hoặc đặt biến `PLAYWRIGHT_CHROMIUM_EXECUTABLE` trỏ tới Chromium có sẵn.

Chi tiết nghiệp vụ và giới hạn phần cứng nằm trong [hướng dẫn tái cấu trúc](docs/TAI-CAU-TRUC-MVC.md).

Migration 005 cho phép để trống các số đo còn thiếu trong lịch sử sạc. Hub mới không tự gán SOC hoặc quy đổi phần trăm PWM thành kWh. Chỉ tính chênh lệch điện năng khi thiết bị cung cấp cả hai số đo bộ đếm energy_kwh_total hợp lệ. Bản ghi cũ giữ nguyên và có nhãn legacy vì có thể chứa số ước tính từ phiên bản trước.

Khi kiểm tra cả hệ thống, dùng [hướng dẫn kiểm thử tổng thể](docs/KIEM-THU-TONG-THE.md) để chuẩn bị cấu hình một lần và kiểm tra các luồng theo vai trò.

Đăng nhập và đăng ký sử dụng JWT riêng của Node.js. Chạy `yarn auth:keys` để tạo khóa cho `.env` và đọc [hướng dẫn JWT](docs/XAC-THUC-JWT.md) trước khi chạy với database thật.

ACK và tự đối soát phiên: [Hướng dẫn protocol v3](docs/DOI-SOAT-THIET-BI.md).
