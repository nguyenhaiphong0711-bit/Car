# Thư mục Công cụ Bổ trợ & Debug (`tools/`)

Thư mục này chứa các tiện ích trích xuất ROI, soi màu sắc HSV, vẽ đường bao contour, và dọn dẹp cấu hình hệ thống.

## Danh mục công cụ:
- `inspect_*.py`: Các script soi màu sắc, phân tích vùng nghi ngờ (đèn bàn, bóng đổ, vân gỗ, mặt chữ P).
- `crop_*.py`: Các script cắt trích xuất ROI của 4 ô đỗ xe và chữ P để quan sát.
- `trace_*.py`: Truy vết đường viền đa giác và thuật toán khớp 4 cạnh.
- `find_*.py`: Định vị các điểm đặc trưng hình học.
- `clean_ezviz_config.bat`: Dọn dẹp cấu hình Ezviz Studio cho phép xem RTSP cục bộ mượt mà.
