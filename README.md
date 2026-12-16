# SEPCS — React, Express MVC và Python AI

Bản chuyển đổi đầu tiên từ dự án SEPCS hiện có sang React + Vite và Node.js + Express MVC.

## Khởi chạy

Yêu cầu Node.js 20 trở lên. Chạy `npm install` rồi `npm run dev` ở thư mục gốc. Mở http://127.0.0.1:5173. Backend chạy cổng 3001.

Sao chép `server/.env.example` thành `server/.env`, điền cấu hình Supabase từ dự án gốc. Backend cũng có thể đọc `cloud_hub/.env.local` nếu bạn tự chép lại file riêng đó. Không commit thông tin đăng nhập. MQTT mặc định tắt. Python Camera và firmware tiếp tục chạy theo hướng dẫn gốc.

## Phạm vi

Đã có dashboard bốn ô đỗ, đăng nhập, lịch sử cảm biến, phiên sạc, cảnh báo, kiểm tra quyền quản trị phía server, MQTT và Socket.IO. Python Hub tiếp tục xử lý AI, ảnh và email. Các nghiệp vụ đặt chỗ, biểu đồ, hồ sơ và quản lý phiên sạc đầy đủ còn đang chuyển đổi.

Xem `docs/TAI-CAU-TRUC-MVC.md` để biết API và phần việc còn lại. Thư mục `web_app` lưu web cũ, `cloud_hub`, `camera_vision` và `firmware` lưu các phần tích hợp hiện có. Cấu hình Vercel và launcher cũ vẫn trỏ vào web cũ.

## Kiểm tra

`npm test`, `npm run build`, `npm run check`, `npm run check:hub`.

## Dữ liệu ngoài Git

Dataset, trọng số AI (.onnx, .pt), tài liệu Office/PDF và file EXE được giữ trong gói dự án gốc. Chép model vào `camera_vision/models` để chạy AI. Các giá trị đăng nhập nhúng trong mã cũ đã được thay bằng giá trị cấu hình trống hoặc mẫu trước khi đưa lên repository công khai.

## Bãi đỗ và phiên cá nhân

Đã bổ sung đặt/hủy chỗ, yêu cầu sạc và dừng, kết thúc phiên, lịch sử lệnh cá nhân, sửa hồ sơ và biểu đồ nhiệt độ. Chạy migration `server/database/migrations/001_parking.sql` trên Supabase trước khi dùng nghiệp vụ mới. Migration đã được thử trên PostgreSQL cục bộ, chưa áp dụng vào database trực tuyến.

Sau `npm run build`, lệnh `npm start` phục vụ cả React và API trên cổng 3001. Xem hướng dẫn tái cấu trúc để biết giới hạn ACK thiết bị, SOC, lệnh chưa rõ kết quả và kế hoạch chuyển tiếp.
