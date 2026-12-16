# `launcher/` — SEPCS Local Control Center v2.0 (Đóng gói `.exe` + 1 Nút Khởi Động)

Trung tâm điều khiển hợp nhất để **khởi động, liên kết, giám sát và nạp phần cứng** toàn bộ hệ thống SEPCS chạy **LOCAL** ngay trên máy tính (chưa cần deploy Vercel):

- **File ứng dụng chính đã đóng gói:** `../SEPCS_Control_Center.exe` (có biểu tượng SEPCS xanh-sét nhúng sẵn, nhấp đúp mở thẳng & tự khởi động toàn bộ).
- **Lối tắt Desktop chính:** `SEPCS Control Center` ngay trên màn hình Desktop trỏ thẳng tới `SEPCS_Control_Center.exe`.

## Hệ thống được liên kết tự động trong 1 chạm

1. **Web App Local & Cloud Hub** (`cloud_hub/sepcs_cloud_hub.py` tại `http://127.0.0.1:18891/`):
   - Phục vụ trực tiếp thư mục `web_app/` (`no-cache` — sửa code bấm `F5` cập nhật ngay).
   - Tự cập nhật link LAN `http://<IP_MÁY>:18891/` mỗi khi đổi mạng Wi-Fi (Nhà / Trường / Hotspot ``).
   - Đồng bộ EMQX Cloud, Supabase và API nội bộ.
2. **Camera Vision AI** (`camera_vision/app.py --auto-connect`):
   - Tự kết nối EZVIZ 1080p, khóa 4 ô + barie, bắt tay trực tiếp ESP32 qua LAN UDP và đồng bộ Local Hub `:18891`.
3. **ESP32 Phần Cứng & Giám Sát 4 Ô Trực Tiếp**:
   - Thanh giám sát nhanh 4 ô `A01–A04` + `Nhiệt độ`, `Gas%`, `Quạt%`, `Barie`, `Relay`, `P0–P5`.
   - Tự dò cổng USB COM ESP32, nút **`📡 Wi-Fi`** chỉnh nhanh `board.ino` và nút **`⚡ Nạp ESP32`** biên dịch + nạp 1 chạm bằng `arduino-cli`.

## Các tệp chính

| Tệp | Chức năng |
| --- | --- |
| `../SEPCS_Control_Center.exe` | Ứng dụng Windows đóng gói hoàn chỉnh (nhấp đúp là bật toàn bộ hệ thống) |
| `Desktop\SEPCS Control Center.lnk` | Biểu tượng chính ngoài Desktop để bấm 1 lần bật lên ngay |
| `START_SEPCS.bat` | Tập lệnh bật nhanh (ưu tiên gọi `SEPCS_Control_Center.exe`) |
| `STOP_SEPCS.bat` | Dừng sạch toàn bộ Control Center, Local Hub và Camera Vision AI |
| `BUILD_EXE.bat` | Đóng gói lại `SEPCS_Control_Center.exe` và cập nhật lối tắt Desktop khi bạn sửa `sepcs_launcher.py` |
| `CREATE_DESKTOP_SHORTCUT.bat` | Tạo/cập nhật lại biểu tượng `SEPCS Control Center` ngoài Desktop |
| `sepcs_launcher.py` | Mã nguồn ứng dụng điều khiển v2.0 (GUI + CLI) |
| `sepcs_icon.ico` | Biểu tượng SEPCS độ phân giải cao (16–256px) |

## Lệnh CLI hỗ trợ

```powershell
# Mở ứng dụng bản .exe mà không tự bấm khởi động
.\SEPCS_Control_Center.exe --manual

# Kiểm tra toàn diện hệ thống (xuất JSON)
python launcher/sepcs_launcher.py --check

# Tạo lại lối tắt Desktop
python launcher/sepcs_launcher.py --create-shortcut

# Dừng sạch toàn bộ hệ thống từ dòng lệnh
python launcher/sepcs_launcher.py --stop-all
```
