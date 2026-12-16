# Camera_Vision: Ứng dụng Giám sát Camera & Nhận diện Đỗ Xe Thông Minh (CustomTkinter Edition)

Thư mục **`Camera_Vision`** (alias: `Camera_Vison`) chứa toàn bộ mã nguồn xử lý thị giác máy tính, giám sát Camera an ninh IP EZVIZ C1C qua luồng RTSP chất lượng cao **1080p Full HD**, tự động định vị và giám sát 4 ô đỗ xe chữ P, phân loại chính xác 4 trạng thái đỗ xe theo thời gian thực và cảnh báo an toàn PCCC.

Giao diện được xây dựng hiện đại trên nền tảng **CustomTkinter** (Dark Mode Dashboard, Rounded Cards, Real-time Telemetry, OSD cảnh báo viền nét đứt).

---

## 1. Cách khởi động ứng dụng

- **Cách 1 (Nhanh nhất):** Nhấp đúp chuột vào file [`run_app.bat`](run_app.bat) trong thư mục này.
- **Cách 2:** Mở Terminal / PowerShell tại thư mục này và chạy:
  ```powershell
  python app.py
  ```

---

## 2. Cấu trúc Thư mục `Camera_Vision` Tinh gọn & Chuẩn hóa

```text
d:\Iot_va_Ung_dung\Camera_Vision\
├── app.py                     # Giao diện chính (CustomTkinter GUI + OSD thời gian thực + Điều khiển PCCC)
├── car_detector.py            # Thuật toán nhận diện trạng thái đỗ xe tối ưu hóa cao (~13 FPS, 76ms/frame)
├── ai_detector.py             # Thuật toán quét và căn chỉnh 4 ô đỗ sa bàn tự động
├── config/camera_config.json  # Cấu hình RTSP & đồng bộ Web SEPCS (Mã bảo mật đặt riêng ở camera_config.local.json)
├── slots_config.json          # Tọa độ 4 ô đỗ xe đã được khóa chuẩn xác
├── requirements.txt           # Danh mục thư viện phụ thuộc (OpenCV, CustomTkinter, ONNXRuntime...)
├── run_app.bat                # Phím tắt 1-click khởi chạy nhanh trên Windows
├── README.md                  # Tài liệu hướng dẫn sử dụng và kiến trúc
│
├── models/                    # Thư mục chứa mô hình AI
│   └── ev_car_classifier.onnx # Mô hình ONNX phân loại xe điện & phân biệt vật thể
│
├── tools/                     # Bộ công cụ huấn luyện mô hình & tiện ích
│   ├── train_car_model.py     # Huấn luyện mô hình phân loại xe trên CPU
│   ├── train_car_model_gpu.py # Huấn luyện mô hình tăng tốc GPU PyTorch
│   ├── generate_synthetic_cars.py # Tạo dữ liệu mô phỏng tổng hợp
│   ├── clean_ezviz_config.bat # Tiện ích dọn dẹp cấu hình Ezviz
│   └── README.md
│
└── snapshots/                 # Bộ ảnh mẫu hiện trường và dữ liệu sa bàn thực tế
```

---

## 3. Các Tính Năng & Quy Chuẩn Kỹ Thuật Chính

### 🎯 1. Quét Ổn định và Tự động Khóa 4 Ô đỗ trong 15s (Auto-Calibrate & Lock)
- Hệ thống đếm ngược ổn định 15 giây, theo dõi vệt đứng yên liên tục $\ge 8$ frame.
- Tự động lấy trung bình tọa độ chuẩn xác và khóa cứng vào `slots_config.json`.
- Nút "Quét lại vị trí 4 ô (15s)" sẵn sàng để người dùng căn chỉnh lại khi di chuyển camera hoặc sa bàn.

### 🚗 2. Phân định Chuẩn xác 4 Trạng thái Đỗ xe (Thời gian thực)
1. **Trống (`[Trong]`):** Viền nét đứt màu Trắng, không phủ màu.
2. **Đỗ đúng vị trí (`[DO DUNG VI TRI]`):** Viền nét đứt màu Xanh lá, phủ màu xanh mờ.
   - Thân xe nằm thẳng trong ô.
   - Cho phép đầu xe nhô ra phía trước tối đa **$9.0\%$ chiều dài ô đỗ** (do góc nhìn camera).
   - Xe đỗ sát vạch sơn 2 bên sườn vẫn tính là **Đỗ đúng vị trí** miễn là chưa đè vạch lấn sang ô khác.
3. **Đỗ chéo (`[DO CHEO - CAN CHINH THANG]`):** Viền nét đứt màu Vàng cam, phủ màu vàng mờ.
   - Thân xe nằm trong ô nhưng bị xiên góc từ $20^\circ$ đến $48^\circ$ so với trục dọc ô để nhắc nhở căn chỉnh thẳng.
4. **Đỗ lệch vạch (`[DO LECH VACH!]`):** Viền nét đứt màu Đỏ, phủ màu đỏ mờ.
   - Thân xe đè vạch ra ngoài ô, lấn sang ô bên cạnh, hoặc đầu xe thò ra trước vượt quá $9.0\%$.

### ⚡ 3. Tối ưu hóa Hiệu năng Cao (High Performance)
- **Geometry & Mask Caching:** Lưu trữ trước mặt nạ hình học, loại bỏ phép giãn nở $241 \times 241$ nặng nề, giảm độ trễ từ $313\text{ ms}$ xuống **$76\text{ ms}$** (nhanh gấp **4.1 lần**).
- **Fast Sub-ROI Checking:** Rút ngắn thời gian kiểm tra tiếp xúc contour từ $151\text{ ms}$ xuống **$0.17\text{ ms}$** (nhanh gấp **900 lần**).
