# Tái cấu trúc SEPCS sang React và Express

Bản triển khai đầu tiên bổ sung client/ và server/. Mã cũ vẫn có trong web_app/, cloud_hub/ và camera_vision/ để tiếp tục vận hành và đối chiếu.

## Chạy phát triển

Từ thư mục gốc chạy npm install rồi npm run dev. React chạy cổng 5173, Express chạy cổng 3001. Node tự đọc cloud_hub/.env.local hiện có. Có thể ghi đè bằng server/.env theo mẫu. Không đưa key vào biến VITE_.

Node kết nối Supabase qua SDK, sử dụng token người đăng nhập và chính sách RLS hiện có. Các trang lịch sử và lệnh điều khiển yêu cầu admin, xác minh role trong user_profiles phía server. Token giữ trong RAM trình duyệt, tải lại trang cần đăng nhập lại. Có refresh token khi phiên đang mở.

## MQTT và thiết bị

Mặc định MQTT_ENABLED=false để chạy thử giao diện mà chưa gửi lệnh hoặc mở kết nối thiết bị. Để kết nối thật đặt MQTT_ENABLED=true cùng MQTT_HOST, MQTT_PORT, MQTT_USER, MQTT_PASS, MQTT_PREFIX trong server/.env. Không vô hiệu hóa TLS. Node chỉ subscribe status và lwt, không ghi telemetry để tránh trùng với Python Hub. Dữ liệu quá 15 giây được đánh dấu offline. Lệnh trả HTTP 202 PUBLISHED chỉ thể hiện broker nhận lệnh. Firmware hiện chưa có ACK theo commandId nên chưa xác nhận được từng lệnh. Kiểm tra kết quả qua telemetry.

## Python

Tiếp tục chạy Python Camera và Cloud Hub bằng lệnh cũ. Camera giữ UDP với ESP32. Node cung cấp GET /api/camera/health và /api/camera/slots chuyển tiếp tới Python Hub. Ảnh vẫn đi tới Python Hub theo cấu hình cũ. Không đổi endpoint của Camera sang Node ở giai đoạn này. Các nghiệp vụ crop, inference, snapshot và email trong Hub tiếp tục do Python xử lý.

## API mới

GET /api/health và /api/state công khai. POST /api/auth/login, /api/auth/refresh dùng Supabase Auth. GET /api/auth/me yêu cầu Bearer token. GET /api/telemetry, /api/sessions, /api/safety yêu cầu admin. POST /api/control yêu cầu admin và chỉ nhận emergency/reset/arm hoặc slotId + pillarState CHARGING/STOP. Socket.IO phát device:state công khai cùng dữ liệu thiết bị công khai tại /api/state. Không phát lịch sử hoặc dữ liệu tài khoản qua socket.

## Chưa chuyển trong bản này

Đăng ký và khôi phục mật khẩu; đặt/hủy chỗ; quản lý hồ sơ; lịch sử cá nhân; bản đồ; biểu đồ; cấu hình camera; thông báo PWA và email; lưu ảnh; tự tạo và kết thúc phiên sạc theo telemetry; quản lý đa bãi; rate limit đăng nhập. Dashboard mới có 4 ô, trạng thái thực, lịch sử cảm biến/phiên sạc/cảnh báo, đăng nhập và gửi lệnh admin. Giao diện cũ còn nguyên để đối chiếu chức năng.

Chưa thay vercel.json và launcher vì chúng đang chạy ứng dụng cũ. Triển khai React mới bằng root client, build npm run build, output dist. Cấu hình rewrite SPA và reverse proxy cho /api và /socket.io hoặc đặt VITE_API_URL tới Node. Node cần tiến trình chạy liên tục và CLIENT_ORIGIN tương ứng. Tập tin docker-compose chưa được thêm vì chưa đóng gói đầy đủ các dịch vụ.

## Kiểm tra

npm test kiểm tra endpoint, yêu cầu xác thực, trạng thái chưa có dữ liệu và dữ liệu quá hạn. npm run build biên dịch React. npm run check và npm run check:hub kiểm tra cú pháp ứng dụng cũ. Chưa thử đăng nhập Supabase thật, gửi lệnh thiết bị hoặc camera thật.
