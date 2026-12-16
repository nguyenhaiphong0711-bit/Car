#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
SEPCS Local Control Center v2.0 — Launcher
======================================================================
Ứng dụng điều khiển hợp nhất cho toàn bộ hệ thống SEPCS chạy LOCAL ngay trên máy
(KHÔNG cần deploy lên Vercel):
  1. Web App Local & Hub  (cloud_hub/sepcs_cloud_hub.py — API Python tại
     http://127.0.0.1:18891/ và LAN http://<IP>:18891/, đồng bộ EMQX & Supabase)
  2. Camera Vision AI     (camera_vision/app.py --auto-connect — EZVIZ 1080p, ONNX,
     bắt tay trực tiếp ESP32 qua LAN UDP & liên kết Local Hub :18891)
  3. ESP32 Phần Cứng      (Tự nhận cổng USB COM, cấu hình nhanh Wi-Fi trong board.ino,
     nạp firmware 1 nút qua Arduino CLI, theo dõi 4 ô A01–A04 & cảm biến trực tiếp)

Chạy nhanh:
  - Nhấp đúp       : launcher/START_SEPCS.bat (hoặc lối tắt Desktop SEPCS Control Center)
  - Dừng khẩn cấp  : launcher/STOP_SEPCS.bat
  - Tạo lối tắt    : python launcher/sepcs_launcher.py --create-shortcut
  - Kiểm tra nhanh : python launcher/sepcs_launcher.py --check
  - Dừng qua CLI   : python launcher/sepcs_launcher.py --stop-all
"""

from __future__ import annotations

import argparse
from collections import deque
import datetime
import importlib.util
import json
import os
import pathlib
import queue
import re
import shutil
import socket
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
import webbrowser
from typing import Any, Callable, Deque, Dict, List, Optional, Tuple


# ==================== 1. ĐƯỜNG DẪN & HẰNG SỐ HỆ THỐNG ====================
LAUNCHER_VERSION = "2.0"
IS_FROZEN = bool(getattr(sys, "frozen", False))
EXE_NAME = "SEPCS_Control_Center.exe"
_FALLBACK_PROJECT_ROOT = pathlib.Path(r"D:\Iot_va_Ung_dung\Project")


def _resolve_roots() -> Tuple[pathlib.Path, pathlib.Path]:
    """Tự xác định thư mục launcher/ và thư mục gốc dự án cho cả bản .py lẫn bản .exe đóng gói."""
    if IS_FROZEN:
        exe_dir = pathlib.Path(sys.executable).resolve().parent
        if (exe_dir / "cloud_hub").is_dir() and (exe_dir / "camera_vision").is_dir():
            return exe_dir / "launcher", exe_dir
        if (exe_dir.parent / "cloud_hub").is_dir() and (exe_dir.parent / "camera_vision").is_dir():
            return exe_dir, exe_dir.parent
        env_root = os.environ.get("SEPCS_PROJECT_ROOT", "").strip()
        if env_root:
            p = pathlib.Path(env_root)
            if (p / "cloud_hub").is_dir():
                return p / "launcher", p
        if (_FALLBACK_PROJECT_ROOT / "cloud_hub").is_dir():
            return _FALLBACK_PROJECT_ROOT / "launcher", _FALLBACK_PROJECT_ROOT
        return exe_dir, exe_dir
    launcher_dir = pathlib.Path(__file__).resolve().parent
    return launcher_dir, launcher_dir.parent


def _resolve_icon_file(launcher_dir: pathlib.Path) -> pathlib.Path:
    direct = launcher_dir / "sepcs_icon.ico"
    if direct.is_file():
        return direct
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        bundled = pathlib.Path(meipass) / "sepcs_icon.ico"
        if bundled.is_file():
            return bundled
    return direct


LAUNCHER_DIR, PROJECT_ROOT = _resolve_roots()
CLOUD_HUB_DIR = PROJECT_ROOT / "cloud_hub"
CLOUD_HUB_SCRIPT = CLOUD_HUB_DIR / "sepcs_cloud_hub.py"
CLOUD_HUB_ENV = CLOUD_HUB_DIR / ".env.local"
CAMERA_DIR = PROJECT_ROOT / "camera_vision"
CAMERA_SCRIPT = CAMERA_DIR / "app.py"
CAMERA_CONFIG_FILE = CAMERA_DIR / "config" / "camera_config.json"
WEB_APP_INDEX = PROJECT_ROOT / "index.html"
FIRMWARE_DIR = PROJECT_ROOT / "firmware" / "board"
BOARD_INO = FIRMWARE_DIR / "board.ino"
ESP8266_DIR = PROJECT_ROOT / "firmware" / "esp8266_display"
ESP8266_INO = ESP8266_DIR / "esp8266_display.ino"
ARDUINO_CLI_CONFIG = pathlib.Path.home() / ".arduinoIDE" / "arduino-cli.yaml"
ICON_FILE = _resolve_icon_file(LAUNCHER_DIR)
PREFS_FILE = LAUNCHER_DIR / "launcher_config.json"
LOG_DIR = LAUNCHER_DIR / "logs"
LOG_FILE = LOG_DIR / "sepcs_latest.log"
LOG_PREV_FILE = LOG_DIR / "sepcs_prev.log"

SINGLE_INSTANCE_HOST = "127.0.0.1"
SINGLE_INSTANCE_PORT = 18899
ESP32_FQBN = "esp32:esp32:esp32"
ESP8266_FQBN = "esp8266:esp8266:nodemcuv2"
ESP8266_UPLOAD_FQBN = "esp8266:esp8266:nodemcuv2:baud=115200"

DEFAULT_PREFS: Dict[str, Any] = {
    "open_web": True,
    "auto_cam": True,
    "stop_on_close": True,
    "watchdog_enabled": True,
    "log_filter": "Tất cả",
}

LOG_FILTERS = ("Tất cả", "HUB", "CAM", "ESP32", "LỖI")


# ==================== 2. TIỆN ÍCH CẤU HÌNH, MẠNG & PHẦN CỨNG ====================
def _no_window_flags() -> int:
    return getattr(subprocess, "CREATE_NO_WINDOW", 0) if sys.platform == "win32" else 0


def load_launcher_prefs() -> Dict[str, Any]:
    prefs = dict(DEFAULT_PREFS)
    if PREFS_FILE.is_file():
        try:
            raw = json.loads(PREFS_FILE.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                for k, v in DEFAULT_PREFS.items():
                    if k in raw and isinstance(raw[k], type(v)):
                        prefs[k] = raw[k]
                if prefs.get("log_filter") not in LOG_FILTERS:
                    prefs["log_filter"] = "Tất cả"
        except Exception:
            pass
    return prefs


def save_launcher_prefs(prefs: Dict[str, Any]) -> None:
    try:
        clean = {k: prefs.get(k, v) for k, v in DEFAULT_PREFS.items()}
        PREFS_FILE.write_text(json.dumps(clean, ensure_ascii=False, indent=2), encoding="utf-8")
    except Exception:
        pass


def detect_lan_ip() -> str:
    """Lấy IPv4 LAN hiện tại của máy tính (hỗ trợ tự cập nhật khi đổi Wi-Fi)."""
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.settimeout(0.6)
            s.connect(("8.8.8.8", 80))
            ip = s.getsockname()[0]
            if ip and not ip.startswith("127."):
                return ip
    except Exception:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ip = info[4][0]
            if ip and not ip.startswith("127.") and not ip.startswith("169.254."):
                return ip
    except Exception:
        pass
    return "127.0.0.1"


def load_hub_settings() -> Dict[str, Any]:
    """Đọc cổng HTTP cục bộ từ cloud_hub/.env.local (mặc định phục vụ Web App Local ở :18891)."""
    port = 18891
    cloud_url = "https://sepcs.vercel.app/"
    if CLOUD_HUB_ENV.is_file():
        try:
            for raw in CLOUD_HUB_ENV.read_text(encoding="utf-8", errors="ignore").splitlines():
                line = raw.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                k = k.strip()
                v = v.strip().strip('"').strip("'")
                if k == "SEPCS_HTTP_PORT" and v.isdigit():
                    port = int(v)
                elif k == "SEPCS_WEB_URL" and v:
                    cloud_url = v
        except Exception:
            pass
    lan_ip = detect_lan_ip()
    local_url = f"http://127.0.0.1:{port}/"
    lan_url = f"http://{lan_ip}:{port}/"
    return {
        "http_port": port,
        "lan_ip": lan_ip,
        "local_web_url": local_url,
        "lan_web_url": lan_url,
        "cloud_web_url": cloud_url,
        "health_url": f"http://127.0.0.1:{port}/api/hub/health",
        "fused_url": f"http://127.0.0.1:{port}/api/fused-state",
    }


def load_camera_config_summary() -> Dict[str, Any]:
    """Đọc cấu hình camera không chứa thông tin nhạy cảm (chỉ lấy profile, IP, cổng RTSP)."""
    summary: Dict[str, Any] = {
        "profile": "Mặc định",
        "camera_ip": "",
        "rtsp_port": 554,
        "source_mode": "rtsp",
    }
    if not CAMERA_CONFIG_FILE.is_file():
        return summary
    try:
        raw = json.loads(CAMERA_CONFIG_FILE.read_text(encoding="utf-8"))
        if isinstance(raw, dict):
            profile = str(raw.get("active_ip_profile") or "Mặc định")
            floor = str(raw.get("school_floor") or "")
            if profile == "Trường" and floor:
                profile = f"Trường • {floor}"
            summary["profile"] = profile
            summary["camera_ip"] = str(raw.get("camera_ip") or "").strip()
            port_raw = str(raw.get("rtsp_port") or "554").strip()
            summary["rtsp_port"] = int(port_raw) if port_raw.isdigit() else 554
            summary["source_mode"] = str(raw.get("source_mode") or "rtsp")
    except Exception:
        pass
    return summary


def resolve_python_exe() -> str:
    """Ưu tiên Python 3.11 đã cài đầy đủ cv2/customtkinter/onnxruntime; luôn trả python.exe thật kể cả khi chạy từ .exe."""
    local_app = os.environ.get("LOCALAPPDATA", "")
    candidates: List[str] = []
    if not IS_FROZEN and sys.executable:
        exe_path = pathlib.Path(sys.executable)
        if exe_path.name.lower() == "pythonw.exe":
            py_console = exe_path.with_name("python.exe")
            if py_console.is_file():
                candidates.append(str(py_console))
        candidates.append(str(exe_path))
    if local_app:
        for ver in ("Python311", "Python312", "Python310", "Python313"):
            p = pathlib.Path(local_app) / "Programs" / "Python" / ver / "python.exe"
            if p.is_file():
                candidates.append(str(p))
    found_path = shutil.which("python")
    if found_path and "windowsapps" not in found_path.lower():
        candidates.append(found_path)
    for fallback in (r"C:\Python311\python.exe", r"C:\Python312\python.exe", found_path or ""):
        if fallback:
            candidates.append(fallback)
    for c in candidates:
        if c and pathlib.Path(c).is_file():
            return c
    return "python"


def find_packaged_exe() -> Optional[pathlib.Path]:
    """Tìm file SEPCS_Control_Center.exe đã đóng gói (ưu tiên ở thư mục gốc dự án)."""
    for cand in (PROJECT_ROOT / EXE_NAME, LAUNCHER_DIR / EXE_NAME):
        if cand.is_file():
            return cand
    if IS_FROZEN and sys.executable and pathlib.Path(sys.executable).is_file():
        return pathlib.Path(sys.executable).resolve()
    return None


def resolve_pythonw_exe() -> str:
    py = pathlib.Path(resolve_python_exe())
    pyw = py.with_name("pythonw.exe")
    return str(pyw) if pyw.is_file() else str(py)


def find_arduino_cli() -> Optional[str]:
    """Tìm arduino-cli.exe đi kèm Arduino IDE hoặc trong PATH."""
    local_app = os.environ.get("LOCALAPPDATA", "")
    prog_files = os.environ.get("ProgramFiles", "")
    candidates = [
        pathlib.Path(local_app) / "Programs" / "Arduino IDE" / "resources" / "app" / "lib" / "backend" / "resources" / "arduino-cli.exe"
        if local_app
        else None,
        pathlib.Path(prog_files) / "Arduino IDE" / "resources" / "app" / "lib" / "backend" / "resources" / "arduino-cli.exe"
        if prog_files
        else None,
    ]
    for p in candidates:
        if p and p.is_file():
            return str(p)
    found = shutil.which("arduino-cli")
    return found if found else None


def detect_esp_com_ports() -> List[Dict[str, Any]]:
    """Tự động phát hiện các cổng COM USB trên Windows (ưu tiên chip UART ESP32: CP210x/CH340/FTDI/JTAG)."""
    ports: List[Dict[str, Any]] = []
    if sys.platform != "win32":
        return ports
    try:
        ps_cmd = (
            "Get-CimInstance Win32_PnPEntity -Filter \"Name like '%(COM%'\" | "
            "Select-Object Name, Status | ConvertTo-Json -Compress"
        )
        out = subprocess.check_output(
            ["powershell", "-NoProfile", "-Command", ps_cmd],
            text=True,
            errors="replace",
            timeout=5,
            creationflags=_no_window_flags(),
        ).strip()
        if not out:
            return ports
        data = json.loads(out)
        if isinstance(data, dict):
            data = [data]
        esp_hints = ("cp210", "ch340", "ch910", "silicon labs", "usb-serial", "uart", "ftdi", "esp32", "jtag")
        seen = set()
        for item in data:
            name = str(item.get("Name") or "")
            m = re.search(r"\((COM\d+)\)", name, flags=re.IGNORECASE)
            if not m:
                continue
            port = m.group(1).upper()
            if port in seen:
                continue
            seen.add(port)
            low = name.lower()
            likely_esp = any(h in low for h in esp_hints)
            ports.append({"port": port, "name": name, "likely_esp": likely_esp})
        ports.sort(key=lambda x: (not x["likely_esp"], int(x["port"][3:])))
    except Exception:
        pass
    return ports


def read_board_wifi_config() -> Dict[str, str]:
    """Đọc 4 biến cấu hình Wi-Fi chính/dự phòng trong firmware/board/board.ino."""
    result = {
        "WIFI_SSID": "",
        "WIFI_PASS": "",
        "WIFI_ALT_SSID": "",
        "WIFI_ALT_PASS": "",
    }
    if not BOARD_INO.is_file():
        return result
    try:
        text = BOARD_INO.read_text(encoding="utf-8", errors="ignore")
        for key in result:
            m = re.search(
                rf'^\s*const\s+char\*\s+{key}\s*=\s*"((?:\\.|[^"\\])*)"\s*;',
                text,
                flags=re.MULTILINE,
            )
            if m:
                val = m.group(1).replace(r'\"', '"').replace(r"\\", "\\")
                result[key] = val
    except Exception:
        pass
    return result


def _escape_c_string(value: str) -> str:
    clean = value.replace("\r", "").replace("\n", "")
    return clean.replace("\\", r"\\").replace('"', r'\"')


def _arduino_cli_cmd(cli: str, *args: str) -> List[str]:
    """Tự gắn --config-file của Arduino IDE nếu có để nhận đủ thư viện (PubSubClient, U8g2, ESP32Servo)."""
    cmd = [cli]
    if ARDUINO_CLI_CONFIG.is_file():
        cmd.extend(["--config-file", str(ARDUINO_CLI_CONFIG)])
    cmd.extend(args)
    return cmd


def _pick_default_com_port(ports: List[Dict[str, Any]], target: str) -> Optional[Dict[str, Any]]:
    """Chọn cổng COM mặc định thông minh khi cắm cùng lúc ESP8266 Master & ESP32 Slave."""
    if not ports:
        return None
    if len(ports) == 1:
        return ports[0]
    ch340_ports = [p for p in ports if any(k in str(p.get("name", "")).lower() for k in ("ch340", "ch910"))]
    cp210_ports = [p for p in ports if any(k in str(p.get("name", "")).lower() for k in ("cp210", "silicon labs"))]
    if target == "esp8266":
        if ch340_ports:
            return ch340_ports[0]
        return ports[0]
    # target == "esp32": nếu có 1 CH340 + 1 CP210x thì lấy CP210x; nếu cả 2 cùng CP210x thì lấy cổng còn lại (ports[-1])
    if ch340_ports and cp210_ports:
        return cp210_ports[0]
    return ports[-1]


def _update_wifi_in_sketch(ino_path: pathlib.Path, updates: Dict[str, str]) -> Tuple[bool, str]:
    orig_bytes = ino_path.read_bytes()
    text = orig_bytes.decode("utf-8")
    updated_text = text
    for key, escaped_val in updates.items():
        pattern = re.compile(
            rf'^(\s*const\s+char\*\s+{key}\s*=\s*")((?:\\.|[^"\\])*)("\s*;.*)$',
            flags=re.MULTILINE,
        )
        updated_text, count = pattern.subn(
            lambda m, v=escaped_val: f"{m.group(1)}{v}{m.group(3)}", updated_text, count=1
        )
        if count == 0:
            return False, f"Không tìm thấy khai báo {key} trong {ino_path.name}."
    ino_path.write_bytes(updated_text.encode("utf-8"))
    return True, f"OK ({ino_path.name})"


def update_board_wifi_config(
    ssid: str,
    password: str,
    alt_ssid: str,
    alt_pass: str,
) -> Tuple[bool, str]:
    """Cập nhật đồng bộ 4 biến WIFI_* cho CẢ ESP32 Slave (board.ino) VÀ ESP8266 Master (esp8266_display.ino)."""
    if not BOARD_INO.is_file():
        return False, f"Không tìm thấy file {BOARD_INO}"
    if not ssid.strip():
        return False, "Tên Wi-Fi ưu tiên #1 (WIFI_SSID) không được để trống."
    try:
        updates = {
            "WIFI_SSID": _escape_c_string(ssid.strip()),
            "WIFI_PASS": _escape_c_string(password),
            "WIFI_ALT_SSID": _escape_c_string(alt_ssid.strip()),
            "WIFI_ALT_PASS": _escape_c_string(alt_pass),
        }
        ok32, msg32 = _update_wifi_in_sketch(BOARD_INO, updates)
        if not ok32:
            return False, msg32
        synced = ["board.ino (ESP32 Slave)"]
        if ESP8266_INO.is_file():
            ok8266, msg8266 = _update_wifi_in_sketch(ESP8266_INO, updates)
            if not ok8266:
                return False, f"Đã lưu board.ino nhưng lỗi esp8266_display.ino: {msg8266}"
            synced.append("esp8266_display.ino (ESP8266 Master)")
        return True, f"Đã đồng bộ Wi-Fi cho {' & '.join(synced)}."
    except Exception as exc:
        return False, f"Lỗi ghi firmware: {exc}"


def check_tcp_reachable(host: str, port: int, timeout: float = 0.9) -> Tuple[bool, Optional[float]]:
    if not host or not port:
        return False, None
    t0 = time.perf_counter()
    try:
        with socket.create_connection((host, int(port)), timeout=timeout):
            return True, round((time.perf_counter() - t0) * 1000.0, 1)
    except Exception:
        return False, None


def query_json_url(url: str, timeout: float = 1.1) -> Optional[Dict[str, Any]]:
    try:
        req = urllib.request.Request(url, method="GET")
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            if resp.status == 200:
                data = json.loads(resp.read().decode("utf-8", errors="ignore"))
                return data if isinstance(data, dict) else None
    except Exception:
        return None
    return None


def verify_local_web_ready(local_url: str, timeout: float = 1.1) -> bool:
    try:
        req = urllib.request.Request(local_url, method="GET")
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.status == 200
    except Exception:
        return False


def find_running_python_pids(match_substr: str, include_launcher: bool = False) -> List[int]:
    """Tìm PID các tiến trình python đang chạy script khớp tên (Windows PowerShell CIM)."""
    pids: List[int] = []
    if sys.platform != "win32":
        return pids
    my_pid = os.getpid()
    try:
        ps_cmd = (
            "Get-CimInstance Win32_Process -Filter \"Name like 'python%'\" | "
            "Select-Object ProcessId, CommandLine | ConvertTo-Json -Compress"
        )
        out = subprocess.check_output(
            ["powershell", "-NoProfile", "-Command", ps_cmd],
            text=True,
            errors="replace",
            timeout=5,
            creationflags=_no_window_flags(),
        ).strip()
        if not out:
            return pids
        data = json.loads(out)
        if isinstance(data, dict):
            data = [data]
        needle = match_substr.lower()
        for item in data:
            pid = item.get("ProcessId")
            cmdline = str(item.get("CommandLine") or "").lower()
            if not pid or int(pid) == my_pid:
                continue
            if needle not in cmdline or "jedi" in cmdline:
                continue
            if not include_launcher and "sepcs_launcher" in cmdline:
                continue
            pids.append(int(pid))
    except Exception:
        pass
    return pids


def terminate_pid_tree(pid: int) -> None:
    if not pid:
        return
    try:
        if sys.platform == "win32":
            subprocess.run(
                ["taskkill", "/F", "/T", "/PID", str(pid)],
                capture_output=True,
                check=False,
                timeout=6,
                creationflags=_no_window_flags(),
            )
        else:
            os.kill(pid, 15)
    except Exception:
        pass


def create_desktop_shortcut() -> Tuple[bool, str]:
    """Tạo lối tắt SEPCS Control Center.lnk trên Desktop Windows (ưu tiên trỏ thẳng tới SEPCS_Control_Center.exe)."""
    if sys.platform != "win32":
        return False, "Tính năng tạo lối tắt Desktop hiện chỉ hỗ trợ Windows."
    packaged_exe = find_packaged_exe()
    if packaged_exe is not None:
        target_path = str(packaged_exe.resolve())
        args_str = "--auto-start"
        work_dir = str(packaged_exe.resolve().parent)
        icon_path = f"{target_path},0"
    else:
        target_path = resolve_pythonw_exe()
        script_path = str((LAUNCHER_DIR / "sepcs_launcher.py").resolve())
        args_str = f'"{script_path}" --auto-start'
        work_dir = str(LAUNCHER_DIR)
        icon_path = f"{ICON_FILE.resolve()},0" if ICON_FILE.is_file() else ""

    def _ps_quote(s: str) -> str:
        return "'" + s.replace("'", "''") + "'"

    icon_stmt = f"$sc.IconLocation = {_ps_quote(icon_path)}; " if icon_path else ""
    ps_script = (
        "$desktop = [Environment]::GetFolderPath('Desktop'); "
        "$lnkPath = Join-Path $desktop 'SEPCS Control Center.lnk'; "
        "$ws = New-Object -ComObject WScript.Shell; "
        "$sc = $ws.CreateShortcut($lnkPath); "
        f"$sc.TargetPath = {_ps_quote(target_path)}; "
        f"$sc.Arguments = {_ps_quote(args_str)}; "
        f"$sc.WorkingDirectory = {_ps_quote(work_dir)}; "
        "$sc.Description = 'SEPCS Local Control Center - Launcher'; "
        + icon_stmt
        + "$sc.Save(); Write-Output $lnkPath"
    )
    try:
        out = subprocess.check_output(
            ["powershell", "-NoProfile", "-Command", ps_script],
            text=True,
            errors="replace",
            timeout=10,
            creationflags=_no_window_flags(),
        ).strip()
        return True, out or "SEPCS Control Center.lnk"
    except Exception as exc:
        return False, str(exc)


def run_preflight_check() -> Dict[str, Any]:
    """Tự kiểm tra toàn diện hệ thống SEPCS Local (Python, thư viện, Hub, Web, Camera, ESP32, Arduino CLI)."""
    cfg = load_hub_settings()
    cam_cfg = load_camera_config_summary()
    wifi_cfg = read_board_wifi_config()

    libs_required = ("customtkinter", "PIL", "cv2", "onnxruntime", "numpy")
    py_exe = resolve_python_exe()
    if IS_FROZEN:
        libs_status = {name: False for name in libs_required}
        try:
            probe = (
                "import importlib.util, json; "
                "libs=('customtkinter','PIL','cv2','onnxruntime','numpy'); "
                "print(json.dumps({k: importlib.util.find_spec(k) is not None for k in libs}))"
            )
            out = subprocess.check_output(
                [py_exe, "-c", probe],
                text=True,
                errors="replace",
                timeout=5,
                creationflags=_no_window_flags(),
            ).strip()
            parsed = json.loads(out)
            if isinstance(parsed, dict):
                libs_status = {k: bool(parsed.get(k)) for k in libs_required}
        except Exception:
            pass
    else:
        libs_status = {name: (importlib.util.find_spec(name) is not None) for name in libs_required}

    health = query_json_url(cfg["health_url"], timeout=0.9)
    web_ok = verify_local_web_ready(cfg["local_web_url"], timeout=0.9)
    cam_pids = find_running_python_pids("app.py")
    hub_pids = find_running_python_pids("sepcs_cloud_hub.py")
    com_ports = detect_esp_com_ports()
    arduino_cli = find_arduino_cli()

    cam_ip = cam_cfg["camera_ip"]
    cam_rtsp_ok, cam_rtsp_ms = check_tcp_reachable(cam_ip, cam_cfg["rtsp_port"], timeout=0.9) if cam_ip else (False, None)

    emqx_host = ""
    emqx_port = 8883
    if health and health.get("emqxHost") and ":" in str(health.get("emqxHost")):
        h_part, p_part = str(health["emqxHost"]).rsplit(":", 1)
        emqx_host = h_part
        if p_part.isdigit():
            emqx_port = int(p_part)
    else:
        emqx_host = "m116b616.ala.asia-southeast1.emqxsl.com"
    emqx_tcp_ok, emqx_tcp_ms = check_tcp_reachable(emqx_host, emqx_port, timeout=1.2)

    edge = (health or {}).get("edgeHandshake") or {}
    return {
        "version": LAUNCHER_VERSION,
        "mode": "LOCAL",
        "packagedExe": str(find_packaged_exe()) if find_packaged_exe() else None,
        "runningFrozen": IS_FROZEN,
        "projectRoot": str(PROJECT_ROOT),
        "pythonExe": py_exe,
        "libraries": libs_status,
        "files": {
            "cloudHub": CLOUD_HUB_SCRIPT.is_file(),
            "cameraApp": CAMERA_SCRIPT.is_file(),
            "webAppIndex": WEB_APP_INDEX.is_file(),
            "boardIno": BOARD_INO.is_file(),
            "esp8266Ino": ESP8266_INO.is_file(),
            "icon": ICON_FILE.is_file(),
        },
        "network": {
            "httpPort": cfg["http_port"],
            "lanIp": cfg["lan_ip"],
            "localWebUrl": cfg["local_web_url"],
            "lanWebUrl": cfg["lan_web_url"],
            "emqxTcpReachable": emqx_tcp_ok,
            "emqxTcpMs": emqx_tcp_ms,
        },
        "hub": {
            "online": bool(health and health.get("ok")),
            "localWebReady": web_ok,
            "pids": hub_pids,
            "emqxConnected": bool((health or {}).get("emqxConnected")),
            "supabaseConfigured": bool((health or {}).get("supabaseConfigured")),
            "dbSavedBatches": int((health or {}).get("dbSavedBatches") or 0),
            "priorityLevel": (health or {}).get("priorityLevel"),
        },
        "camera": {
            "profile": cam_cfg["profile"],
            "ip": cam_ip,
            "rtspPort": cam_cfg["rtsp_port"],
            "rtspReachable": cam_rtsp_ok,
            "rtspLatencyMs": cam_rtsp_ms,
            "pids": cam_pids,
            "cameraFresh": bool((health or {}).get("cameraFresh")),
        },
        "esp32": {
            "espFresh": bool((health or {}).get("espFresh")) and str((health or {}).get("espLwt") or "").lower() != "offline",
            "espLwt": (health or {}).get("espLwt"),
            "espLanIp": edge.get("espLanIp"),
            "edgePaired": bool(edge.get("edgePaired")),
            "lastRttMs": edge.get("lastRttMs"),
            "wifiPrimarySsid": wifi_cfg["WIFI_SSID"],
            "wifiAltSsid": wifi_cfg["WIFI_ALT_SSID"],
            "usbComPorts": com_ports,
            "arduinoCli": arduino_cli,
        },
        "esp8266Master": (health or {}).get("esp8266Master") or {
            "online": False,
            "paired": False,
            "masterIp": "",
            "channel": 0,
            "display": "NONE",
            "pins": "",
        },
    }


# ==================== 3. SINGLE-INSTANCE IPC & FILE LOGGER ====================
def try_signal_existing_instance(command: str = "SHOW", timeout: float = 0.45) -> bool:
    """Nếu đã có cửa sổ SEPCS Control Center đang mở, gửi lệnh (SHOW / QUIT) thay vì mở cửa sổ trùng."""
    try:
        with socket.create_connection((SINGLE_INSTANCE_HOST, SINGLE_INSTANCE_PORT), timeout=timeout) as sock:
            sock.settimeout(timeout)
            sock.sendall((command.strip() + "\n").encode("utf-8"))
            resp = sock.recv(64).decode("utf-8", errors="ignore").strip()
            return resp.startswith("OK")
    except Exception:
        return False


class SingleInstanceServer:
    """Lắng nghe IPC nội bộ 127.0.0.1:18899 để đưa cửa sổ lên trước hoặc đóng êm khi nhận lệnh."""

    def __init__(self, on_command: Callable[[str], None]) -> None:
        self._on_command = on_command
        self._sock: Optional[socket.socket] = None
        self._stop = threading.Event()

    def start(self) -> bool:
        try:
            sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            sock.bind((SINGLE_INSTANCE_HOST, SINGLE_INSTANCE_PORT))
            sock.listen(5)
            sock.settimeout(0.5)
            self._sock = sock
            threading.Thread(target=self._serve, daemon=True).start()
            return True
        except Exception:
            return False

    def _serve(self) -> None:
        assert self._sock is not None
        while not self._stop.is_set():
            try:
                conn, _ = self._sock.accept()
            except socket.timeout:
                continue
            except OSError:
                break
            try:
                with conn:
                    conn.settimeout(0.5)
                    cmd = conn.recv(128).decode("utf-8", errors="ignore").strip()
                    conn.sendall(b"OK\n")
                    if cmd:
                        self._on_command(cmd)
            except Exception:
                pass

    def stop(self) -> None:
        self._stop.set()
        if self._sock is not None:
            try:
                self._sock.close()
            except Exception:
                pass
            self._sock = None


class RotatingLogWriter:
    """Ghi nhật ký UTF-8 ra launcher/logs/sepcs_latest.log (tự xoay vòng khi > 1.5 MB)."""

    MAX_BYTES = 1_500_000

    def __init__(self) -> None:
        self._lock = threading.Lock()
        try:
            LOG_DIR.mkdir(parents=True, exist_ok=True)
            if LOG_FILE.is_file() and LOG_FILE.stat().st_size > self.MAX_BYTES:
                if LOG_PREV_FILE.is_file():
                    LOG_PREV_FILE.unlink()
                LOG_FILE.replace(LOG_PREV_FILE)
        except Exception:
            pass

    def write_line(self, line: str) -> None:
        with self._lock:
            try:
                with LOG_FILE.open("a", encoding="utf-8", errors="replace") as f:
                    f.write(line + "\n")
            except Exception:
                pass


# ==================== 4. TRÌNH ĐIỀU PHỐI LIÊN KẾT TOÀN BỘ LOCAL ====================
class SepcsProcessManager:
    """Khởi động, giám sát, tự khôi phục và nạp ESP32 cho toàn bộ hệ thống SEPCS Local."""

    def __init__(self, log_cb: Callable[[str], None]) -> None:
        self.cfg = load_hub_settings()
        self.cam_cfg = load_camera_config_summary()
        self.python_exe = resolve_python_exe()
        self.log = log_cb
        self.lock = threading.Lock()

        self.hub_proc: Optional[subprocess.Popen] = None
        self.cam_proc: Optional[subprocess.Popen] = None
        self.hub_external: bool = False
        self.starting_all: bool = False
        self.stopping_all: bool = False
        self.flashing_esp: bool = False

        # Trạng thái Watchdog: chỉ tự khôi phục khi người dùng đã bật phiên chạy
        self.watchdog_armed_hub: bool = False
        self.watchdog_armed_cam: bool = False
        self._watchdog_restarts: Dict[str, int] = {"hub": 0, "cam": 0}
        self._watchdog_last_ts: Dict[str, float] = {"hub": 0.0, "cam": 0.0}

    def refresh_network_config(self, announce_change: bool = True) -> bool:
        """Cập nhật IP LAN mới nhất (khi người dùng chuyển mạng Nhà / Trường / Hotspot )."""
        old_ip = self.cfg.get("lan_ip")
        new_cfg = load_hub_settings()
        self.cfg = new_cfg
        self.cam_cfg = load_camera_config_summary()
        changed = old_ip != new_cfg.get("lan_ip")
        if changed and announce_change:
            self.log(
                f"[SYS] Phát hiện đổi mạng Wi-Fi: {old_ip} -> {new_cfg['lan_ip']}  |  Link ĐT mới: {new_cfg['lan_web_url']}"
            )
        return changed

    def _pipe_reader(self, proc: subprocess.Popen, tag: str) -> None:
        stream = proc.stdout
        if stream is None:
            return
        try:
            for raw in iter(stream.readline, ""):
                if not raw:
                    break
                text = raw.rstrip("\r\n")
                if text:
                    if text.startswith(f"[{tag}]"):
                        self.log(text)
                    else:
                        self.log(f"[{tag}] {text}")
        except Exception:
            pass

    def is_hub_process_alive(self) -> bool:
        with self.lock:
            return self.hub_proc is not None and self.hub_proc.poll() is None

    def is_cam_process_alive(self) -> bool:
        with self.lock:
            return self.cam_proc is not None and self.cam_proc.poll() is None

    def start_hub(self, force_restart: bool = False) -> bool:
        if not CLOUD_HUB_SCRIPT.is_file():
            self.log(f"[LOI] Không tìm thấy file Local Hub: {CLOUD_HUB_SCRIPT}")
            return False

        self.refresh_network_config(announce_change=False)

        if force_restart:
            self.stop_hub(disarm_watchdog=False)
            time.sleep(0.35)

        health = query_json_url(self.cfg["health_url"], timeout=0.9)
        if health and health.get("ok"):
            if not self.is_hub_process_alive():
                self.hub_external = True
                self.log(
                    f"[HUB] Local Web Server & Hub đang chạy sẵn tại {self.cfg['local_web_url']} (tái sử dụng)."
                )
            else:
                self.log("[HUB] Local Web Server & Hub đang chạy ổn định.")
            self.watchdog_armed_hub = True
            self._watchdog_restarts["hub"] = 0
            return True

        self.hub_external = False
        self.log(
            f"[HUB] Đang khởi động Local Web Server + Hub (API Python tại {self.cfg['local_web_url']})..."
        )
        env = os.environ.copy()
        env["PYTHONIOENCODING"] = "utf-8"
        env["PYTHONUNBUFFERED"] = "1"
        env["SEPCS_WEB_URL"] = self.cfg["lan_web_url"]
        try:
            proc = subprocess.Popen(
                [self.python_exe, "-u", str(CLOUD_HUB_SCRIPT)],
                cwd=str(CLOUD_HUB_DIR),
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                encoding="utf-8",
                errors="replace",
                bufsize=1,
                env=env,
                creationflags=_no_window_flags(),
            )
        except Exception as exc:
            self.log(f"[LOI] Không thể chạy Local Hub: {exc}")
            return False

        with self.lock:
            self.hub_proc = proc
        threading.Thread(target=self._pipe_reader, args=(proc, "HUB"), daemon=True).start()

        deadline = time.time() + 9.0
        while time.time() < deadline:
            if proc.poll() is not None:
                self.log(f"[LOI] Local Hub thoát sớm (mã {proc.returncode}). Xem nhật ký ở trên.")
                return False
            if query_json_url(self.cfg["health_url"], timeout=0.6) and verify_local_web_ready(
                self.cfg["local_web_url"], timeout=0.6
            ):
                self.watchdog_armed_hub = True
                self._watchdog_restarts["hub"] = 0
                self.log(
                    f"[HUB] Sẵn sàng! Web Local: {self.cfg['local_web_url']}  |  LAN Wi-Fi: {self.cfg['lan_web_url']}"
                )
                return True
            time.sleep(0.25)

        self.log("[CANH BAO] Local Hub đã chạy nhưng quá thời gian chờ phản hồi /api/hub/health.")
        return proc.poll() is None

    def stop_hub(self, disarm_watchdog: bool = True) -> None:
        if disarm_watchdog:
            self.watchdog_armed_hub = False
        with self.lock:
            proc = self.hub_proc
            self.hub_proc = None
        if proc is not None and proc.poll() is None:
            self.log(f"[HUB] Đang dừng Local Hub (PID {proc.pid})...")
            terminate_pid_tree(proc.pid)
        ext_pids = find_running_python_pids("sepcs_cloud_hub.py")
        for pid in ext_pids:
            self.log(f"[HUB] Đang dừng tiến trình Local Hub ngoài (PID {pid})...")
            terminate_pid_tree(pid)
        self.hub_external = False
        self.log("[HUB] Đã dừng Local Web Server & Hub.")

    def start_camera(self, auto_connect: bool = True, clean_restart: bool = False) -> bool:
        if not CAMERA_SCRIPT.is_file():
            self.log(f"[LOI] Không tìm thấy file Camera Vision: {CAMERA_SCRIPT}")
            return False

        self.cam_cfg = load_camera_config_summary()
        existing_pids = find_running_python_pids("app.py")
        if self.is_cam_process_alive():
            if not clean_restart:
                self.watchdog_armed_cam = True
                self._watchdog_restarts["cam"] = 0
                self.log("[CAM] Camera Vision AI đang chạy sẵn — giữ nguyên phiên hiện tại.")
                return True
        elif existing_pids and not clean_restart:
            self.watchdog_armed_cam = True
            self._watchdog_restarts["cam"] = 0
            self.log(
                f"[CAM] Camera Vision AI đang chạy sẵn (PID {existing_pids[0]}) — tiếp tục liên kết."
            )
            return True

        if clean_restart:
            old_pids = list(existing_pids)
            with self.lock:
                if self.cam_proc is not None and self.cam_proc.poll() is None:
                    if self.cam_proc.pid not in old_pids:
                        old_pids.append(self.cam_proc.pid)
                    self.cam_proc = None
            if old_pids:
                self.log(f"[CAM] Đóng {len(old_pids)} cửa sổ Camera Vision cũ để khởi động lại sạch...")
                for pid in old_pids:
                    terminate_pid_tree(pid)
                time.sleep(0.45)

        cmd = [self.python_exe, "-u", str(CAMERA_SCRIPT)]
        if auto_connect:
            cmd.append("--auto-connect")

        prof = self.cam_cfg.get("profile") or "Mặc định"
        cam_ip = self.cam_cfg.get("camera_ip") or "chưa cấu hình IP"
        self.log(
            f"[CAM] Đang mở Camera Vision AI [{prof} • {cam_ip}] (liên kết Hub :{self.cfg['http_port']} + ESP32 LAN UDP)..."
        )
        env = os.environ.copy()
        env["PYTHONIOENCODING"] = "utf-8"
        env["PYTHONUNBUFFERED"] = "1"
        env["SEPCS_HUB_URL"] = f"http://127.0.0.1:{self.cfg['http_port']}"
        try:
            proc = subprocess.Popen(
                cmd,
                cwd=str(CAMERA_DIR),
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                encoding="utf-8",
                errors="replace",
                bufsize=1,
                env=env,
                creationflags=_no_window_flags(),
            )
        except Exception as exc:
            self.log(f"[LOI] Không thể chạy Camera Vision: {exc}")
            return False

        with self.lock:
            self.cam_proc = proc
        threading.Thread(target=self._pipe_reader, args=(proc, "CAM"), daemon=True).start()
        time.sleep(0.65)
        if proc.poll() is not None:
            self.log(f"[LOI] Camera Vision thoát sớm (mã {proc.returncode}).")
            return False
        self.watchdog_armed_cam = True
        self._watchdog_restarts["cam"] = 0
        self.log(f"[CAM] Camera Vision AI sẵn sàng (PID {proc.pid}) — tự khóa 4 ô & kết nối ESP32!")
        return True

    def stop_camera(self, disarm_watchdog: bool = True) -> None:
        if disarm_watchdog:
            self.watchdog_armed_cam = False
        with self.lock:
            proc = self.cam_proc
            self.cam_proc = None
        if proc is not None and proc.poll() is None:
            self.log(f"[CAM] Đang đóng Camera Vision AI (PID {proc.pid})...")
            terminate_pid_tree(proc.pid)
        ext_pids = find_running_python_pids("app.py")
        for pid in ext_pids:
            self.log(f"[CAM] Đang đóng tiến trình Camera Vision ngoài (PID {pid})...")
            terminate_pid_tree(pid)
        self.log("[CAM] Đã dừng Camera Vision AI.")

    def open_web_local(self) -> None:
        url = os.environ.get("SEPCS_WEB_APP_URL", "http://127.0.0.1:3001/")
        self.log(f"[WEB] Đang mở Web App LOCAL trên trình duyệt: {url}")
        try:
            webbrowser.open_new_tab(url)
        except Exception as exc:
            self.log(f"[LOI] Không mở được trình duyệt: {exc}")

    def open_web_lan(self) -> None:
        self.refresh_network_config(announce_change=False)
        url = f"http://{self.cfg['lan_ip']}:{os.environ.get('PORT', '3001')}/"
        self.log(f"[WEB] Đang mở Web App theo IP LAN Wi-Fi: {url}")
        try:
            webbrowser.open_new_tab(url)
        except Exception as exc:
            self.log(f"[LOI] Không mở được trình duyệt: {exc}")

    def flash_esp32(self, port: Optional[str] = None) -> bool:
        """Biên dịch và nạp firmware/board/board.ino thẳng vào ESP32 Slave qua Arduino CLI."""
        if self.flashing_esp:
            self.log("[ESP32] Đang có tiến trình nạp mạch khác, vui lòng đợi hoàn tất...")
            return False
        self.flashing_esp = True
        try:
            cli = find_arduino_cli()
            if not cli:
                self.log("[LOI] [ESP32] Không tìm thấy arduino-cli.exe (hãy cài Arduino IDE 2.x hoặc thêm arduino-cli vào PATH).")
                return False
            if not BOARD_INO.is_file():
                self.log(f"[LOI] [ESP32] Không tìm thấy file firmware: {BOARD_INO}")
                return False

            target_port = (port or "").strip().upper()
            if not target_port:
                ports = detect_esp_com_ports()
                picked = _pick_default_com_port(ports, "esp32")
                if not picked:
                    self.log("[LOI] [ESP32] Chưa phát hiện mạch ESP32 qua cáp USB (không thấy cổng COM). Hãy cắm cáp dữ liệu USB rồi thử lại.")
                    return False
                target_port = picked["port"]
                self.log(f"[ESP32] Tự chọn cổng USB cho ESP32 Slave: {target_port} ({picked['name']})")

            wifi_cfg = read_board_wifi_config()
            self.log("──────────────────────────────────────────────────────────────")
            self.log(
                f"[ESP32] Bắt đầu biên dịch & nạp board.ino (ESP32 Slave) -> {target_port} "
                f"(Wi-Fi #1: '{wifi_cfg['WIFI_SSID']}' | #2: '{wifi_cfg['WIFI_ALT_SSID']}')"
            )

            compile_cmd = _arduino_cli_cmd(cli, "compile", "--fqbn", ESP32_FQBN, str(FIRMWARE_DIR))
            self.log("[ESP32] Bước 1/2: Đang biên dịch firmware ESP32 Slave...")
            if not self._run_streamed_cmd(compile_cmd, "ESP32"):
                self.log("[LOI] [ESP32] Biên dịch thất bại — hủy nạp.")
                return False

            upload_cmd = _arduino_cli_cmd(cli, "upload", "-p", target_port, "--fqbn", ESP32_FQBN, str(FIRMWARE_DIR))
            self.log(f"[ESP32] Bước 2/2: Đang nạp xuống {target_port} (không rút cáp USB)...")
            if not self._run_streamed_cmd(upload_cmd, "ESP32"):
                self.log(
                    f"[LOI] [ESP32] Nạp vào {target_port} thất bại. Kiểm tra xem Arduino Serial Monitor có đang chiếm cổng {target_port} không."
                )
                return False

            self.log(
                f"[ESP32] NẠP FIRMWARE THÀNH CÔNG vào {target_port}! ESP32 Slave đang khởi động lại và ghép cặp ESP8266 Master..."
            )
            return True
        finally:
            self.flashing_esp = False

    def flash_esp8266(self, port: Optional[str] = None) -> bool:
        """Biên dịch và nạp firmware/esp8266_display/esp8266_display.ino vào ESP8266 Master Gateway."""
        if self.flashing_esp:
            self.log("[ESP8266] Đang có tiến trình nạp mạch khác, vui lòng đợi hoàn tất...")
            return False
        self.flashing_esp = True
        try:
            cli = find_arduino_cli()
            if not cli:
                self.log("[LOI] [ESP8266] Không tìm thấy arduino-cli.exe.")
                return False
            if not ESP8266_INO.is_file():
                self.log(f"[LOI] [ESP8266] Không tìm thấy file firmware: {ESP8266_INO}")
                return False

            target_port = (port or "").strip().upper()
            if not target_port:
                ports = detect_esp_com_ports()
                picked = _pick_default_com_port(ports, "esp8266")
                if not picked:
                    self.log("[LOI] [ESP8266] Chưa phát hiện mạch ESP8266 qua cáp USB (không thấy cổng COM).")
                    return False
                target_port = picked["port"]
                self.log(f"[ESP8266] Tự chọn cổng USB cho ESP8266 Master: {target_port} ({picked['name']})")

            wifi_cfg = read_board_wifi_config()
            self.log("──────────────────────────────────────────────────────────────")
            self.log(
                f"[ESP8266] Bắt đầu biên dịch & nạp esp8266_display.ino (Master + OLED) -> {target_port} "
                f"(Wi-Fi #1: '{wifi_cfg['WIFI_SSID']}')"
            )

            compile_cmd = _arduino_cli_cmd(cli, "compile", "--fqbn", ESP8266_FQBN, str(ESP8266_DIR))
            self.log("[ESP8266] Bước 1/2: Đang biên dịch firmware ESP8266 Master...")
            if not self._run_streamed_cmd(compile_cmd, "ESP8266"):
                self.log("[LOI] [ESP8266] Biên dịch thất bại — hủy nạp.")
                return False

            upload_cmd = _arduino_cli_cmd(cli, "upload", "-p", target_port, "--fqbn", ESP8266_UPLOAD_FQBN, str(ESP8266_DIR))
            self.log(f"[ESP8266] Bước 2/2: Đang nạp xuống {target_port} (không rút cáp USB)...")
            if not self._run_streamed_cmd(upload_cmd, "ESP8266"):
                self.log(
                    f"[LOI] [ESP8266] Nạp vào {target_port} thất bại. Kiểm tra cổng COM / Serial Monitor."
                )
                return False

            self.log(
                f"[ESP8266] NẠP FIRMWARE THÀNH CÔNG vào {target_port}! ESP8266 Master đang khởi động OLED & kết nối ESP32..."
            )
            return True
        finally:
            self.flashing_esp = False

    def _run_streamed_cmd(self, cmd: List[str], tag: str) -> bool:
        try:
            proc = subprocess.Popen(
                cmd,
                cwd=str(PROJECT_ROOT),
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                encoding="utf-8",
                errors="replace",
                bufsize=1,
                creationflags=_no_window_flags(),
            )
            assert proc.stdout is not None
            for raw in iter(proc.stdout.readline, ""):
                line = raw.rstrip("\r\n")
                if line:
                    self.log(f"[{tag}] {line}")
            proc.wait()
            return proc.returncode == 0
        except Exception as exc:
            self.log(f"[LOI] [{tag}] Lỗi thực thi lệnh: {exc}")
            return False

    def start_all(self, open_browser: bool = True, auto_connect_cam: bool = True) -> None:
        if self.starting_all:
            return
        self.starting_all = True
        try:
            self.refresh_network_config(announce_change=False)
            self.log("══════════════════════════════════════════════════════════════")
            self.log("KHỞI ĐỘNG & LIÊN KẾT TOÀN BỘ SEPCS (CHẾ ĐỘ LOCAL)")
            self.log("══════════════════════════════════════════════════════════════")
            hub_ok = self.start_hub(force_restart=False)
            cam_ok = self.start_camera(auto_connect=auto_connect_cam, clean_restart=False)
            if open_browser and hub_ok:
                self.open_web_local()
            if hub_ok and cam_ok:
                self.log(
                    f"HOÀN TẤT! Web Local ({self.cfg['local_web_url']}) + Hub + Camera AI + ESP32 đã liên kết!"
                )
            else:
                self.log("[CANH BAO] Một số thành phần gặp lỗi — xem chi tiết ở Nhật ký bên dưới.")
        finally:
            self.starting_all = False

    def stop_all(self) -> None:
        if self.stopping_all:
            return
        self.stopping_all = True
        try:
            self.watchdog_armed_hub = False
            self.watchdog_armed_cam = False
            self.log("Đang dừng toàn bộ tiến trình SEPCS Local...")
            self.stop_camera(disarm_watchdog=True)
            self.stop_hub(disarm_watchdog=True)
            self.log("Đã dừng sạch toàn bộ hệ thống.")
        finally:
            self.stopping_all = False

    def watchdog_tick(self, enabled: bool, hub_up: bool, cam_up: bool, auto_connect_cam: bool) -> None:
        """Tự khôi phục nếu Hub hoặc Camera bị thoát bất ngờ khi chế độ Watchdog bật."""
        if not enabled or self.starting_all or self.stopping_all:
            return
        now = time.time()
        if self.watchdog_armed_hub and not hub_up and not self.is_hub_process_alive():
            if self._watchdog_restarts["hub"] < 3 and (now - self._watchdog_last_ts["hub"]) > 15.0:
                self._watchdog_restarts["hub"] += 1
                self._watchdog_last_ts["hub"] = now
                self.log(
                    f"[CANH BAO] [SYS] Watchdog phát hiện Local Hub ngừng đột ngột — tự khởi động lại (lần {self._watchdog_restarts['hub']}/3)..."
                )
                threading.Thread(target=lambda: self.start_hub(force_restart=False), daemon=True).start()
        if self.watchdog_armed_cam and not cam_up and not self.is_cam_process_alive():
            if self._watchdog_restarts["cam"] < 3 and (now - self._watchdog_last_ts["cam"]) > 15.0:
                self._watchdog_restarts["cam"] += 1
                self._watchdog_last_ts["cam"] = now
                self.log(
                    f"[CANH BAO] [SYS] Watchdog phát hiện Camera Vision đã tắt — tự mở lại (lần {self._watchdog_restarts['cam']}/3)..."
                )
                threading.Thread(
                    target=lambda: self.start_camera(auto_connect=auto_connect_cam, clean_restart=False),
                    daemon=True,
                ).start()


# ==================== 5. GIAO DIỆN SEPCS CONTROL CENTER V2.0 ====================
def _classify_log_line(line: str) -> Tuple[str, str]:
    """Trả về (tag_màu, nhóm_bộ_lọc) cho 1 dòng log."""
    up = line.upper()
    if "[LOI]" in up or "ERROR" in up or "TRACEBACK" in up or "EXCEPTION" in up or "❌" in line:
        return "error", "LỖI"
    if "[CANH BAO]" in up or "WARNING" in up or "⚠️" in line:
        return "warn", "LỖI"
    if "[ESP32]" in up or "[ESP8266]" in up or "[FLASH]" in up:
        group = "ESP32"
        tag = "ok" if ("✅" in line or "THÀNH CÔNG" in up) else "esp"
        return tag, group
    if "[CAM]" in up:
        tag = "ok" if ("✅" in line or "SẴN SÀNG" in up) else "cam"
        return tag, "CAM"
    if "[HUB]" in up or "[WEB]" in up:
        tag = "ok" if ("✅" in line or "SẴN SÀNG" in up) else "hub"
        return tag, "HUB"
    if "✅" in line or "✔" in line or "HOÀN TẤT" in up:
        return "ok", "SYS"
    return "sys", "SYS"


def run_gui(auto_start: bool = False, cli_no_browser: bool = False) -> int:
    ipc_cmd = "SHOW_AUTOSTART" if auto_start else "SHOW"
    if try_signal_existing_instance(ipc_cmd):
        return 0

    if sys.platform == "win32":
        try:
            import ctypes
            ctypes.windll.shell32.SetCurrentProcessExplicitAppUserModelID("SEPCS.LocalControlCenter.2.0")
        except Exception:
            pass

    import customtkinter as ctk

    ctk.set_appearance_mode("dark")
    ctk.set_default_color_theme("dark-blue")

    class SepcsLauncherApp(ctk.CTk):
        def __init__(self) -> None:
            super().__init__()
            self.title(f"SEPCS Local Control Center v{LAUNCHER_VERSION} — Launcher")
            self.geometry("900x770")
            self.minsize(800, 660)
            self.configure(fg_color="#0B1120")

            if ICON_FILE.is_file():
                try:
                    self.iconbitmap(str(ICON_FILE))
                except Exception:
                    pass

            self.prefs = load_launcher_prefs()
            self._log_writer = RotatingLogWriter()
            self._log_queue: "queue.Queue[str]" = queue.Queue()
            self._log_history: Deque[Tuple[str, str, str]] = deque(maxlen=1500)
            self._active_log_filter = str(self.prefs.get("log_filter") or "Tất cả")

            self.mgr = SepcsProcessManager(self.enqueue_log)
            self._closing = False
            self._health_cache: Optional[Dict[str, Any]] = None
            self._fused_cache: Optional[Dict[str, Any]] = None
            self._cam_pid_alive_external = False
            self._com_ports_cache: List[Dict[str, Any]] = []
            self._wifi_cfg_cache: Dict[str, str] = read_board_wifi_config()
            self._last_net_refresh = time.time()
            self._last_com_refresh = 0.0
            self._wifi_dialog: Optional[Any] = None

            self._ipc = SingleInstanceServer(self._on_ipc_command)
            self._ipc.start()

            self._build_ui(cli_no_browser=cli_no_browser)
            self.protocol("WM_DELETE_WINDOW", self._on_close)

            self.after(120, self._drain_logs)
            threading.Thread(target=self._poll_status_loop, daemon=True).start()
            self.after(500, self._refresh_status_ui)

            self.enqueue_log(f"[INIT] SEPCS Control Center v{LAUNCHER_VERSION} | Thư mục: {PROJECT_ROOT}")
            self.enqueue_log(
                f"[INIT] Web App Local : {self.mgr.cfg['local_web_url']}  |  LAN Wi-Fi: {self.mgr.cfg['lan_web_url']}"
            )
            self.enqueue_log(
                f"[INIT] Wi-Fi ESP32   : #1 '{self._wifi_cfg_cache['WIFI_SSID']}'  |  #2 '{self._wifi_cfg_cache['WIFI_ALT_SSID']}'"
            )
            self.enqueue_log(
                f"[INIT] File nhật ký  : {LOG_FILE}"
            )

            if auto_start:
                self.after(420, self._handle_start_all)

        # ---------------- IPC (Single Instance) ----------------
        def _on_ipc_command(self, cmd: str) -> None:
            if cmd == "QUIT":
                self.after(0, lambda: self._on_close(force_stop=True))
                return
            self.after(0, lambda: self._bring_to_front(trigger_autostart=(cmd == "SHOW_AUTOSTART")))

        def _bring_to_front(self, trigger_autostart: bool = False) -> None:
            try:
                self.deiconify()
                self.state("normal")
                self.lift()
                self.attributes("-topmost", True)
                self.after(180, lambda: self.attributes("-topmost", False))
                self.focus_force()
            except Exception:
                pass
            self.enqueue_log("[SYS] Cửa sổ SEPCS Control Center đang chạy sẵn — đã đưa lên phía trước.")
            if trigger_autostart:
                hub_up = bool(self._health_cache and self._health_cache.get("ok"))
                cam_up = self.mgr.is_cam_process_alive() or self._cam_pid_alive_external
                if not (hub_up and cam_up):
                    self._handle_start_all()

        # ---------------- UI BUILD ----------------
        def _build_ui(self, cli_no_browser: bool = False) -> None:
            # --- 1. HEADER ---
            header = ctk.CTkFrame(
                self, fg_color="#111827", corner_radius=12, border_width=1, border_color="#1F2937"
            )
            header.pack(fill="x", padx=14, pady=(12, 8))

            left_h = ctk.CTkFrame(header, fg_color="transparent")
            left_h.pack(side="left", padx=14, pady=10)
            ctk.CTkLabel(
                left_h,
                text=f"SEPCS LOCAL CONTROL CENTER  v{LAUNCHER_VERSION}",
                font=ctk.CTkFont(family="Segoe UI", size=17, weight="bold"),
                text_color="#F8FAFC",
            ).pack(anchor="w")
            self.lbl_subtitle = ctk.CTkLabel(
                left_h,
                text=f"Local {self.mgr.cfg['local_web_url']}  •  LAN {self.mgr.cfg['lan_web_url']}  •  Edge AI ⇄ ESP32",
                font=ctk.CTkFont(family="Segoe UI", size=11),
                text_color="#94A3B8",
            )
            self.lbl_subtitle.pack(anchor="w", pady=(2, 0))

            right_h = ctk.CTkFrame(header, fg_color="transparent")
            right_h.pack(side="right", padx=12, pady=10)

            self.lbl_overall = ctk.CTkLabel(
                right_h,
                text="CHỜ KHỞI ĐỘNG",
                font=ctk.CTkFont(family="Segoe UI", size=11, weight="bold"),
                fg_color="#1E293B",
                text_color="#CBD5E1",
                corner_radius=8,
                padx=11,
                pady=5,
            )
            self.lbl_overall.pack(side="right", padx=(8, 0))

            for label, cmd, tip_color in (
                ("Lối tắt", self._handle_create_shortcut, "#1E293B"),
                ("Mạng", self._handle_refresh_network, "#1E293B"),
                ("Kiểm tra", self._handle_preflight_check, "#1E3A5F"),
            ):
                ctk.CTkButton(
                    right_h,
                    text=label,
                    width=84,
                    height=28,
                    font=ctk.CTkFont(family="Segoe UI", size=11, weight="bold"),
                    fg_color=tip_color,
                    hover_color="#334155",
                    text_color="#E2E8F0",
                    corner_radius=7,
                    command=cmd,
                ).pack(side="right", padx=(5, 0))

            # --- 2. MASTER 1-BUTTON ACTION BAR ---
            action_card = ctk.CTkFrame(
                self, fg_color="#111827", corner_radius=12, border_width=1, border_color="#1F2937"
            )
            action_card.pack(fill="x", padx=14, pady=(0, 8))

            btn_row = ctk.CTkFrame(action_card, fg_color="transparent")
            btn_row.pack(fill="x", padx=12, pady=(10, 7))

            self.btn_start_all = ctk.CTkButton(
                btn_row,
                text="KHỞI ĐỘNG & LIÊN KẾT TẤT CẢ (LOCAL)",
                height=44,
                font=ctk.CTkFont(family="Segoe UI", size=14, weight="bold"),
                fg_color="#10B981",
                hover_color="#059669",
                text_color="#042F2E",
                corner_radius=10,
                command=self._handle_start_all,
            )
            self.btn_start_all.pack(side="left", fill="x", expand=True, padx=(0, 10))

            self.btn_stop_all = ctk.CTkButton(
                btn_row,
                text="DỪNG TẤT CẢ",
                width=165,
                height=44,
                font=ctk.CTkFont(family="Segoe UI", size=13, weight="bold"),
                fg_color="#DC2626",
                hover_color="#B91C1C",
                text_color="#FFFFFF",
                corner_radius=10,
                command=self._handle_stop_all,
            )
            self.btn_stop_all.pack(side="right")

            opts_row = ctk.CTkFrame(action_card, fg_color="transparent")
            opts_row.pack(fill="x", padx=14, pady=(0, 9))

            init_open_web = False if cli_no_browser else bool(self.prefs["open_web"])
            self.var_open_web = ctk.BooleanVar(value=init_open_web)
            self.var_auto_cam = ctk.BooleanVar(value=bool(self.prefs["auto_cam"]))
            self.var_watchdog = ctk.BooleanVar(value=bool(self.prefs["watchdog_enabled"]))
            self.var_stop_on_close = ctk.BooleanVar(value=bool(self.prefs["stop_on_close"]))

            for text, var in (
                ("Tự mở Web Local", self.var_open_web),
                ("Tự kết nối Camera EZVIZ", self.var_auto_cam),
                ("Tự khôi phục (Watchdog)", self.var_watchdog),
                ("Tắt tiến trình khi đóng app", self.var_stop_on_close),
            ):
                ctk.CTkCheckBox(
                    opts_row,
                    text=text,
                    variable=var,
                    command=self._persist_prefs,
                    font=ctk.CTkFont(size=12),
                    text_color="#CBD5E1",
                    checkbox_width=17,
                    checkbox_height=17,
                ).pack(side="left", padx=(0, 16))

            # --- 3. LIVE 4-SLOT & SAFETY TELEMETRY STRIP ---
            telem_card = ctk.CTkFrame(
                self, fg_color="#0F172A", corner_radius=12, border_width=1, border_color="#1E293B"
            )
            telem_card.pack(fill="x", padx=14, pady=(0, 8))

            telem_top = ctk.CTkFrame(telem_card, fg_color="transparent")
            telem_top.pack(fill="x", padx=12, pady=(8, 5))

            ctk.CTkLabel(
                telem_top,
                text="GIÁM SÁT NHANH 4 Ô SẠC & AN TOÀN PCCC",
                font=ctk.CTkFont(family="Segoe UI", size=11, weight="bold"),
                text_color="#94A3B8",
            ).pack(side="left")

            self.lbl_telem_source = ctk.CTkLabel(
                telem_top,
                text="Chưa có dữ liệu trực tiếp từ ESP32",
                font=ctk.CTkFont(size=11, weight="bold"),
                text_color="#94A3B8",
            )
            self.lbl_telem_source.pack(side="right")

            telem_body = ctk.CTkFrame(telem_card, fg_color="transparent")
            telem_body.pack(fill="x", padx=12, pady=(0, 9))

            slots_wrap = ctk.CTkFrame(telem_body, fg_color="transparent")
            slots_wrap.pack(side="left", fill="x", expand=True)

            self.slot_widgets: Dict[str, Tuple[Any, Any, Any]] = {}
            for sid in ("A01", "A02", "A03", "A04"):
                tile = ctk.CTkFrame(
                    slots_wrap,
                    fg_color="#111827",
                    corner_radius=8,
                    border_width=1,
                    border_color="#1F2937",
                    width=105,
                    height=54,
                )
                tile.pack(side="left", fill="x", expand=True, padx=(0, 6))
                tile.pack_propagate(False)
                lbl_id = ctk.CTkLabel(
                    tile,
                    text=f"{sid} • CHỜ",
                    font=ctk.CTkFont(family="Segoe UI", size=11, weight="bold"),
                    text_color="#94A3B8",
                )
                lbl_id.pack(anchor="w", padx=8, pady=(5, 0))
                lbl_sub = ctk.CTkLabel(
                    tile,
                    text="-- °C  |  -- cm",
                    font=ctk.CTkFont(family="Consolas", size=10),
                    text_color="#64748B",
                )
                lbl_sub.pack(anchor="w", padx=8, pady=(1, 4))
                self.slot_widgets[sid] = (tile, lbl_id, lbl_sub)

            env_wrap = ctk.CTkFrame(
                telem_body,
                fg_color="#111827",
                corner_radius=8,
                border_width=1,
                border_color="#1F2937",
            )
            env_wrap.pack(side="right", padx=(4, 0))

            self.lbl_env_line1 = ctk.CTkLabel(
                env_wrap,
                text="Nhiệt --°C   •   Gas --%   •   Quạt --%",
                font=ctk.CTkFont(family="Consolas", size=11, weight="bold"),
                text_color="#94A3B8",
            )
            self.lbl_env_line1.pack(anchor="w", padx=10, pady=(6, 1))
            self.lbl_env_line2 = ctk.CTkLabel(
                env_wrap,
                text="Barie: --   •   Relay: --   •   Mức: --",
                font=ctk.CTkFont(family="Consolas", size=11),
                text_color="#64748B",
            )
            self.lbl_env_line2.pack(anchor="w", padx=10, pady=(1, 6))

            # --- 4. SERVICE CARDS ---
            cards = ctk.CTkFrame(self, fg_color="transparent")
            cards.pack(fill="x", padx=14, pady=(0, 8))

            # Card 1: Local Web Server + Hub
            self.lbl_hub_status, self.lbl_hub_detail = self._create_service_row(
                cards,
                title=f"1. Web App Local & Hub (:{self.mgr.cfg['http_port']} • Python API • EMQX • Supabase)",
                detail="Đang kiểm tra máy chủ cục bộ...",
                buttons=[
                    ("Mở Local", "#0EA5E9", self.mgr.open_web_local),
                    ("Khởi động lại", "#334155", lambda: self._run_bg(lambda: self.mgr.start_hub(force_restart=True))),
                    ("Tắt", "#7F1D1D", lambda: self._run_bg(lambda: self.mgr.stop_hub(disarm_watchdog=True))),
                ],
            )

            # Card 2: Camera Vision AI
            self.lbl_cam_status, self.lbl_cam_detail = self._create_service_row(
                cards,
                title="2. Camera Vision AI (EZVIZ 1080p • ONNX • Kết nối ESP32 LAN)",
                detail="Chưa khởi động tiến trình camera_vision/app.py",
                buttons=[
                    ("Bật", "#2563EB", lambda: self._run_bg(lambda: self.mgr.start_camera(auto_connect=self.var_auto_cam.get(), clean_restart=False))),
                    ("Khởi động lại", "#334155", lambda: self._run_bg(lambda: self.mgr.start_camera(auto_connect=self.var_auto_cam.get(), clean_restart=True))),
                    ("Tắt", "#7F1D1D", lambda: self._run_bg(lambda: self.mgr.stop_camera(disarm_watchdog=True))),
                ],
            )

            # Card 3: ESP32 Slave + ESP8266 Master Hardware & LAN Access
            self.lbl_esp_status, self.lbl_esp_detail, card3_btns = self._create_service_row(
                cards,
                title="3. ESP32 Slave ⇄ ESP8266 Master (OLED/EMQX) & Web LAN",
                detail=f"Link ĐT cùng Wi-Fi: {self.mgr.cfg['lan_web_url']}",
                buttons=[
                    ("Wi-Fi", "#0F766E", self._open_wifi_modal),
                    ("Nạp ESP32", "#B45309", self._handle_flash_esp32),
                    ("Nạp 8266", "#9A3412", self._handle_flash_esp8266),
                    ("Mở LAN", "#1D4ED8", self.mgr.open_web_lan),
                    ("Copy LAN", "#334155", self._copy_lan_url),
                ],
                return_buttons=True,
            )
            self.btn_flash_esp = card3_btns[1]
            self.btn_flash_8266 = card3_btns[2]

            # --- 5. COLOR-CODED FILTERABLE LIVE LOG PANEL ---
            log_frame = ctk.CTkFrame(
                self, fg_color="#0F172A", corner_radius=12, border_width=1, border_color="#1E293B"
            )
            log_frame.pack(fill="both", expand=True, padx=14, pady=(0, 12))

            log_hdr = ctk.CTkFrame(log_frame, fg_color="transparent")
            log_hdr.pack(fill="x", padx=12, pady=(8, 4))

            ctk.CTkLabel(
                log_hdr,
                text="Nhật ký trực tiếp",
                font=ctk.CTkFont(family="Segoe UI", size=12, weight="bold"),
                text_color="#94A3B8",
            ).pack(side="left", padx=(0, 10))

            self.seg_filter = ctk.CTkSegmentedButton(
                log_hdr,
                values=list(LOG_FILTERS),
                command=self._on_filter_change,
                height=24,
                font=ctk.CTkFont(size=11, weight="bold"),
                fg_color="#1E293B",
                selected_color="#2563EB",
                selected_hover_color="#1D4ED8",
                unselected_color="#1E293B",
                unselected_hover_color="#334155",
            )
            self.seg_filter.set(self._active_log_filter)
            self.seg_filter.pack(side="left")

            ctk.CTkButton(
                log_hdr,
                text="Xóa",
                width=58,
                height=24,
                font=ctk.CTkFont(size=11),
                fg_color="#1E293B",
                hover_color="#334155",
                command=self._clear_logs,
            ).pack(side="right", padx=(6, 0))

            ctk.CTkButton(
                log_hdr,
                text="Mở file log",
                width=96,
                height=24,
                font=ctk.CTkFont(size=11),
                fg_color="#1E293B",
                hover_color="#334155",
                command=self._open_log_file,
            ).pack(side="right")

            self.txt_logs = ctk.CTkTextbox(
                log_frame,
                font=ctk.CTkFont(family="Consolas", size=11),
                fg_color="#020617",
                text_color="#E2E8F0",
                border_width=0,
                wrap="word",
            )
            self.txt_logs.pack(fill="both", expand=True, padx=10, pady=(0, 10))
            self._configure_log_tags()
            self.txt_logs.configure(state="disabled")

        def _configure_log_tags(self) -> None:
            try:
                tb = self.txt_logs._textbox
                tb.tag_config("error", foreground="#FCA5A5")
                tb.tag_config("warn", foreground="#FDE047")
                tb.tag_config("ok", foreground="#6EE7B7")
                tb.tag_config("hub", foreground="#7DD3FC")
                tb.tag_config("cam", foreground="#C4B5FD")
                tb.tag_config("esp", foreground="#FDBA74")
                tb.tag_config("sys", foreground="#CBD5E1")
            except Exception:
                pass

        def _create_service_row(
            self,
            parent: Any,
            title: str,
            detail: str,
            buttons: List[Tuple[str, str, Any]],
            return_buttons: bool = False,
        ) -> Any:
            row = ctk.CTkFrame(
                parent, fg_color="#111827", corner_radius=10, border_width=1, border_color="#1F2937"
            )
            row.pack(fill="x", pady=(0, 7))

            info = ctk.CTkFrame(row, fg_color="transparent")
            info.pack(side="left", fill="both", expand=True, padx=12, pady=8)

            top = ctk.CTkFrame(info, fg_color="transparent")
            top.pack(fill="x")
            ctk.CTkLabel(
                top,
                text=title,
                font=ctk.CTkFont(family="Segoe UI", size=12, weight="bold"),
                text_color="#F1F5F9",
            ).pack(side="left")

            badge = ctk.CTkLabel(
                top,
                text="DỪNG",
                font=ctk.CTkFont(size=10, weight="bold"),
                fg_color="#1E293B",
                text_color="#94A3B8",
                corner_radius=6,
                padx=7,
                pady=2,
            )
            badge.pack(side="left", padx=(8, 0))

            lbl_detail = ctk.CTkLabel(
                info,
                text=detail,
                font=ctk.CTkFont(size=11),
                text_color="#94A3B8",
                anchor="w",
            )
            lbl_detail.pack(fill="x", pady=(2, 0))

            btns = ctk.CTkFrame(row, fg_color="transparent")
            btns.pack(side="right", padx=10, pady=8)
            created_btns = []
            for label, color, cmd in buttons:
                w = 66 if len(label) <= 5 else (88 if len(label) <= 10 else 102)
                b = ctk.CTkButton(
                    btns,
                    text=label,
                    width=w,
                    height=28,
                    font=ctk.CTkFont(size=11, weight="bold"),
                    fg_color=color,
                    hover_color="#475569",
                    corner_radius=7,
                    command=cmd,
                )
                b.pack(side="left", padx=(5, 0))
                created_btns.append(b)
            if return_buttons:
                return badge, lbl_detail, created_btns
            return badge, lbl_detail

        # ---------------- PREFS & ACTIONS ----------------
        def _persist_prefs(self) -> None:
            self.prefs["open_web"] = bool(self.var_open_web.get())
            self.prefs["auto_cam"] = bool(self.var_auto_cam.get())
            self.prefs["watchdog_enabled"] = bool(self.var_watchdog.get())
            self.prefs["stop_on_close"] = bool(self.var_stop_on_close.get())
            self.prefs["log_filter"] = self._active_log_filter
            save_launcher_prefs(self.prefs)

        def _copy_lan_url(self) -> None:
            self.mgr.refresh_network_config(announce_change=False)
            url = self.mgr.cfg["lan_web_url"]
            try:
                self.clipboard_clear()
                self.clipboard_append(url)
                self.enqueue_log(f"[WEB] Đã sao chép link LAN: {url} (mở trực tiếp trên điện thoại cùng Wi-Fi)")
            except Exception as exc:
                self.enqueue_log(f"[LOI] Không sao chép được clipboard: {exc}")

        def _open_log_file(self) -> None:
            try:
                LOG_DIR.mkdir(parents=True, exist_ok=True)
                if not LOG_FILE.is_file():
                    LOG_FILE.write_text("", encoding="utf-8")
                if sys.platform == "win32":
                    os.startfile(str(LOG_FILE))  # type: ignore[attr-defined]
                else:
                    webbrowser.open(LOG_FILE.as_uri())
            except Exception as exc:
                self.enqueue_log(f"[LOI] Không mở được file log: {exc}")

        def _handle_refresh_network(self) -> None:
            def _worker() -> None:
                self.mgr.refresh_network_config(announce_change=False)
                self._com_ports_cache = detect_esp_com_ports()
                self._wifi_cfg_cache = read_board_wifi_config()
                com_str = ", ".join(p["port"] for p in self._com_ports_cache) or "không cắm USB"
                self.enqueue_log(
                    f"[SYS] Đã làm mới mạng & phần cứng: PC LAN {self.mgr.cfg['lan_ip']} "
                    f"| Web LAN: {self.mgr.cfg['lan_web_url']} | USB ESP32: {com_str}"
                )
            self._run_bg(_worker)

        def _handle_create_shortcut(self) -> None:
            def _worker() -> None:
                ok, msg = create_desktop_shortcut()
                if ok:
                    self.enqueue_log(f"[SYS] Đã tạo lối tắt Desktop: {msg}")
                else:
                    self.enqueue_log(f"[LOI] Không tạo được lối tắt Desktop: {msg}")
            self._run_bg(_worker)

        def _handle_preflight_check(self) -> None:
            def _worker() -> None:
                self.enqueue_log("──────────────── TỰ KIỂM TRA HỆ THỐNG SEPCS ────────────────")
                rep = run_preflight_check()
                missing_libs = [k for k, ok in rep["libraries"].items() if not ok]
                lib_msg = "Đầy đủ (cv2, onnxruntime, PIL, ctk, numpy)" if not missing_libs else f"Thiếu: {', '.join(missing_libs)}"
                self.enqueue_log(f"[CHECK] Python & Thư viện : {lib_msg}")
                hub = rep["hub"]
                self.enqueue_log(
                    f"[CHECK] Local Hub & Web   : Hub={'ONLINE' if hub['online'] else 'OFFLINE'} | "
                    f"Web Local={'200 OK' if hub['localWebReady'] else 'CHƯA BẬT'} | "
                    f"EMQX={'OK' if hub['emqxConnected'] else 'CHỜ'} | "
                    f"Supabase={'OK' if hub['supabaseConfigured'] else 'TẮT'} ({hub['dbSavedBatches']} gói)"
                )
                net = rep["network"]
                emqx_ms = f"{net['emqxTcpMs']}ms" if net["emqxTcpMs"] is not None else "không kết nối"
                self.enqueue_log(
                    f"[CHECK] Mạng LAN & Cloud  : PC IP={net['lanIp']} | EMQX TLS :8883 ({emqx_ms})"
                )
                cam = rep["camera"]
                rtsp_txt = f"OK ({cam['rtspLatencyMs']}ms)" if cam["rtspReachable"] else "KHÔNG THÔNG (kiểm tra Wi-Fi/IP camera)"
                self.enqueue_log(
                    f"[CHECK] Camera EZVIZ      : [{cam['profile']}] {cam['ip']}:{cam['rtspPort']} -> RTSP {rtsp_txt} | PIDs={cam['pids']}"
                )
                esp = rep["esp32"]
                m8266 = rep.get("esp8266Master") or {}
                ports = ", ".join(f"{p['port']} ({p['name']})" for p in esp["usbComPorts"]) or "Không cắm USB"
                cli_txt = "Sẵn sàng" if esp["arduinoCli"] else "Chưa tìm thấy"
                self.enqueue_log(
                    f"[CHECK] ESP32 Slave       : Live={'ONLINE' if esp['espFresh'] else 'CHỜ'} "
                    f"(LAN={esp['espLanIp'] or '—'}) | Wi-Fi #1='{esp['wifiPrimarySsid']}', #2='{esp['wifiAltSsid']}'"
                )
                self.enqueue_log(
                    f"[CHECK] ESP8266 Master    : Live={'ONLINE' if m8266.get('online') else 'CHỜ'} "
                    f"(IP={m8266.get('masterIp') or '—'}, CH={m8266.get('channel') or '—'}, OLED={m8266.get('display') or 'NONE'})"
                )
                self.enqueue_log(f"[CHECK] Nạp USB ESP       : Cổng COM=[{ports}] | Arduino CLI={cli_txt}")
                self.enqueue_log("──────────────────────────────────────────────────────────────")
            self._run_bg(_worker)

        def _handle_flash_esp32(self, port: Optional[str] = None) -> None:
            if self.mgr.flashing_esp:
                return
            self._run_bg(lambda: self.mgr.flash_esp32(port=port))

        def _handle_flash_esp8266(self, port: Optional[str] = None) -> None:
            if self.mgr.flashing_esp:
                return
            self._run_bg(lambda: self.mgr.flash_esp8266(port=port))

        # ---------------- WI-FI ESP32 MODAL ----------------
        def _open_wifi_modal(self) -> None:
            if self._wifi_dialog is not None:
                try:
                    if self._wifi_dialog.winfo_exists():
                        self._wifi_dialog.focus_force()
                        return
                except Exception:
                    self._wifi_dialog = None

            cfg = read_board_wifi_config()
            self._wifi_cfg_cache = cfg
            ports = detect_esp_com_ports()
            self._com_ports_cache = ports

            win = ctk.CTkToplevel(self)
            win.title("Cấu hình Wi-Fi đồng bộ (ESP32 Slave + ESP8266 Master)")
            win.geometry("510x420")
            win.resizable(False, False)
            win.configure(fg_color="#0F172A")
            win.transient(self)
            win.grab_set()
            if ICON_FILE.is_file():
                try:
                    win.after(150, lambda: win.iconbitmap(str(ICON_FILE)))
                except Exception:
                    pass
            self._wifi_dialog = win

            ctk.CTkLabel(
                win,
                text="CẤU HÌNH WI-FI ĐỒNG BỘ (ESP32 SLAVE + ESP8266 MASTER)",
                font=ctk.CTkFont(family="Segoe UI", size=13, weight="bold"),
                text_color="#F8FAFC",
            ).pack(anchor="w", padx=18, pady=(14, 2))
            ctk.CTkLabel(
                win,
                text="Tự động lưu cùng lúc vào board.ino và esp8266_display.ino để 2 mạch luôn cùng kênh ESP-NOW.",
                font=ctk.CTkFont(size=11),
                text_color="#94A3B8",
            ).pack(anchor="w", padx=18, pady=(0, 10))

            form = ctk.CTkFrame(win, fg_color="#111827", corner_radius=10, border_width=1, border_color="#1F2937")
            form.pack(fill="x", padx=16, pady=(0, 10))

            def _field(label: str, init_val: str, is_pass: bool = False) -> Any:
                r = ctk.CTkFrame(form, fg_color="transparent")
                r.pack(fill="x", padx=12, pady=5)
                ctk.CTkLabel(r, text=label, width=145, anchor="w", font=ctk.CTkFont(size=12), text_color="#CBD5E1").pack(side="left")
                e = ctk.CTkEntry(r, show="*" if is_pass else "", height=30)
                e.insert(0, init_val)
                e.pack(side="left", fill="x", expand=True)
                return e

            ent_s1 = _field("Wi-Fi #1 (Ưu tiên):", cfg["WIFI_SSID"])
            ent_p1 = _field("Mật khẩu #1:", cfg["WIFI_PASS"], is_pass=True)
            ent_s2 = _field("Wi-Fi #2 (Dự phòng):", cfg["WIFI_ALT_SSID"])
            ent_p2 = _field("Mật khẩu #2:", cfg["WIFI_ALT_PASS"], is_pass=True)

            var_show_pw = ctk.BooleanVar(value=False)

            def _toggle_pw() -> None:
                ch = "" if var_show_pw.get() else "*"
                ent_p1.configure(show=ch)
                ent_p2.configure(show=ch)

            ctk.CTkCheckBox(
                form,
                text="Hiện mật khẩu",
                variable=var_show_pw,
                command=_toggle_pw,
                font=ctk.CTkFont(size=11),
                checkbox_width=16,
                checkbox_height=16,
            ).pack(anchor="w", padx=12, pady=(4, 10))

            port_names = [f"{p['port']} ({p['name'][:22]})" for p in ports]
            port_status_txt = (
                f"Cổng USB phát hiện: {', '.join(port_names)}"
                if port_names
                else "Chưa thấy ESP32/ESP8266 qua cáp USB (vẫn lưu được 2 file firmware)."
            )
            lbl_port = ctk.CTkLabel(
                win,
                text=port_status_txt,
                font=ctk.CTkFont(size=11),
                text_color="#6EE7B7" if port_names else "#FDE047",
            )
            lbl_port.pack(anchor="w", padx=18, pady=(0, 4))

            lbl_msg = ctk.CTkLabel(win, text="", font=ctk.CTkFont(size=11), text_color="#94A3B8")
            lbl_msg.pack(anchor="w", padx=18, pady=(0, 8))

            def _save_only(flash_target: Optional[str] = None) -> None:
                ok, msg = update_board_wifi_config(
                    ent_s1.get(), ent_p1.get(), ent_s2.get(), ent_p2.get()
                )
                if not ok:
                    lbl_msg.configure(text=f"{msg}", text_color="#FCA5A5")
                    return
                self._wifi_cfg_cache = read_board_wifi_config()
                self.enqueue_log(
                    f"[ESP32] {msg} (#1: '{self._wifi_cfg_cache['WIFI_SSID']}' | #2: '{self._wifi_cfg_cache['WIFI_ALT_SSID']}')."
                )
                if flash_target == "esp32":
                    win.destroy()
                    self._wifi_dialog = None
                    self._handle_flash_esp32(port=None)
                elif flash_target == "esp8266":
                    win.destroy()
                    self._wifi_dialog = None
                    self._handle_flash_esp8266(port=None)
                else:
                    lbl_msg.configure(text=f"{msg}", text_color="#6EE7B7")

            btn_bar = ctk.CTkFrame(win, fg_color="transparent")
            btn_bar.pack(fill="x", padx=16, pady=(2, 12))

            ctk.CTkButton(
                btn_bar,
                text="Lưu 2 mạch",
                height=34,
                fg_color="#2563EB",
                hover_color="#1D4ED8",
                font=ctk.CTkFont(size=12, weight="bold"),
                command=lambda: _save_only(flash_target=None),
            ).pack(side="left", fill="x", expand=True, padx=(0, 5))

            ctk.CTkButton(
                btn_bar,
                text="Lưu & Nạp ESP32",
                height=34,
                fg_color="#B45309",
                hover_color="#92400E",
                font=ctk.CTkFont(size=12, weight="bold"),
                command=lambda: _save_only(flash_target="esp32"),
            ).pack(side="left", fill="x", expand=True, padx=(0, 5))

            ctk.CTkButton(
                btn_bar,
                text="Lưu & Nạp 8266",
                height=34,
                fg_color="#9A3412",
                hover_color="#7C2D12",
                font=ctk.CTkFont(size=12, weight="bold"),
                command=lambda: _save_only(flash_target="esp8266"),
            ).pack(side="left", fill="x", expand=True, padx=(0, 5))

            ctk.CTkButton(
                btn_bar,
                text="Đóng",
                width=64,
                height=34,
                fg_color="#334155",
                hover_color="#475569",
                command=win.destroy,
            ).pack(side="right")

        # ---------------- LOGGING ----------------
        def enqueue_log(self, msg: str) -> None:
            ts = datetime.datetime.now().strftime("%H:%M:%S")
            full = f"[{ts}] {msg}"
            self._log_writer.write_line(full)
            self._log_queue.put(full)

        def _matches_filter(self, group: str, tag: str) -> bool:
            flt = self._active_log_filter
            if flt == "Tất cả":
                return True
            if flt == "LỖI":
                return tag in ("error", "warn")
            return group == flt

        def _append_log_entry(self, line: str, tag: str) -> None:
            try:
                self.txt_logs._textbox.insert("end", line + "\n", (tag,))
            except Exception:
                self.txt_logs.insert("end", line + "\n")

        def _drain_logs(self) -> None:
            if self._closing:
                return
            batch: List[str] = []
            while True:
                try:
                    batch.append(self._log_queue.get_nowait())
                except queue.Empty:
                    break
            if batch:
                to_show: List[Tuple[str, str]] = []
                for line in batch:
                    tag, group = _classify_log_line(line)
                    self._log_history.append((line, tag, group))
                    if self._matches_filter(group, tag):
                        to_show.append((line, tag))
                if to_show:
                    self.txt_logs.configure(state="normal")
                    for line, tag in to_show:
                        self._append_log_entry(line, tag)
                    try:
                        line_count = int(self.txt_logs.index("end-1c").split(".")[0])
                        if line_count > 800:
                            self.txt_logs.delete("1.0", f"{line_count - 650}.0")
                    except Exception:
                        pass
                    self.txt_logs.see("end")
                    self.txt_logs.configure(state="disabled")
            self.after(140, self._drain_logs)

        def _on_filter_change(self, value: str) -> None:
            self._active_log_filter = value
            self._persist_prefs()
            self.txt_logs.configure(state="normal")
            self.txt_logs.delete("1.0", "end")
            for line, tag, group in self._log_history:
                if self._matches_filter(group, tag):
                    self._append_log_entry(line, tag)
            self.txt_logs.see("end")
            self.txt_logs.configure(state="disabled")

        def _clear_logs(self) -> None:
            self._log_history.clear()
            self.txt_logs.configure(state="normal")
            self.txt_logs.delete("1.0", "end")
            self.txt_logs.configure(state="disabled")

        # ---------------- BACKGROUND RUNNERS ----------------
        def _run_bg(self, fn: Callable[[], Any]) -> None:
            threading.Thread(target=fn, daemon=True).start()

        def _handle_start_all(self) -> None:
            if self.mgr.starting_all:
                return
            open_web = bool(self.var_open_web.get())
            auto_cam = bool(self.var_auto_cam.get())
            self._run_bg(lambda: self.mgr.start_all(open_browser=open_web, auto_connect_cam=auto_cam))

        def _handle_stop_all(self) -> None:
            if self.mgr.stopping_all:
                return
            self._run_bg(self.mgr.stop_all)

        # ---------------- LIVE POLLING & TELEMETRY ----------------
        def _poll_status_loop(self) -> None:
            while not self._closing:
                now = time.time()
                if now - self._last_net_refresh >= 8.0:
                    self._last_net_refresh = now
                    self.mgr.refresh_network_config(announce_change=True)
                if now - self._last_com_refresh >= 6.0 and not self.mgr.flashing_esp:
                    self._last_com_refresh = now
                    self._com_ports_cache = detect_esp_com_ports()

                health = query_json_url(self.mgr.cfg["health_url"], timeout=0.9)
                fused = query_json_url(self.mgr.cfg["fused_url"], timeout=0.9) if (health and health.get("ok")) else None

                cam_ext = False
                if not self.mgr.is_cam_process_alive():
                    cam_ext = bool(find_running_python_pids("app.py"))

                self._health_cache = health
                self._fused_cache = fused
                self._cam_pid_alive_external = cam_ext

                hub_up = bool(health and health.get("ok"))
                cam_up = self.mgr.is_cam_process_alive() or cam_ext
                try:
                    self.mgr.watchdog_tick(
                        enabled=bool(self.var_watchdog.get()),
                        hub_up=hub_up,
                        cam_up=cam_up,
                        auto_connect_cam=bool(self.var_auto_cam.get()),
                    )
                except Exception:
                    pass

                time.sleep(2.0)

        def _refresh_telemetry_bar(self, hub_up: bool, health: Optional[Dict[str, Any]]) -> None:
            esp_lwt = str((health or {}).get("espLwt") or "").lower()
            esp_fresh = bool(hub_up and health and health.get("espFresh") and esp_lwt != "offline")
            fused = self._fused_cache or {}
            esp = fused.get("esp") if isinstance(fused.get("esp"), dict) else {}

            if not esp_fresh or not esp:
                self.lbl_telem_source.configure(
                    text="Chưa nối ESP32 (cảm biến ở trạng thái chờ)",
                    text_color="#94A3B8",
                )
                for sid, (tile, lbl_id, lbl_sub) in self.slot_widgets.items():
                    tile.configure(fg_color="#111827", border_color="#1F2937")
                    lbl_id.configure(text=f"{sid} • CHƯA NỐI", text_color="#64748B")
                    lbl_sub.configure(text="-- °C  |  -- cm", text_color="#475569")
                self.lbl_env_line1.configure(text="Nhiệt --°C   •   Gas --%   •   Quạt --%", text_color="#64748B")
                self.lbl_env_line2.configure(text="Barie: --   •   Relay: --   •   Mức: --", text_color="#475569")
                return

            prio = str(esp.get("priorityLevel") or health.get("priorityLevel") or "P5")
            state = str(esp.get("state") or "NORMAL")
            parked = int(esp.get("parked_count") or 0)
            src_color = "#FCA5A5" if prio == "P0" else ("#FDE047" if prio in ("P1", "P2") else "#6EE7B7")
            self.lbl_telem_source.configure(
                text=f"TRỰC TIẾP ESP32  •  {parked}/4 xe  •  {state} ({prio})",
                text_color=src_color,
            )

            slots_by_id = {
                str(s.get("id") or ""): s
                for s in (esp.get("slots") or [])
                if isinstance(s, dict)
            }
            for sid, (tile, lbl_id, lbl_sub) in self.slot_widgets.items():
                s = slots_by_id.get(sid) or {}
                st = str(s.get("status") or "EMPTY").upper()
                align_blk = bool(s.get("alignBlocked"))
                occ_blk = bool(s.get("occludedBlocked"))
                temp_c = s.get("tempC")
                temp_ok = s.get("tempOk", True)
                dist_cm = s.get("distCm")
                ultra_ok = s.get("ultraOk", True)
                ultra_oor = bool(s.get("ultraOor", False))
                sens_fault = (temp_ok is False) or (ultra_ok is False) or (dist_cm is None) or (temp_c is None)

                if sens_fault:
                    bg, bd, fg, tag_txt = "#450A0A", "#DC2626", "#FCA5A5", "LỖI CB!"
                elif st == "CHARGING":
                    bg, bd, fg, tag_txt = "#052E16", "#16A34A", "#86EFAC", "ĐANG SẠC"
                elif align_blk or st == "MISALIGNED":
                    bg, bd, fg, tag_txt = "#451A03", "#D97706", "#FDE047", "ĐỖ LỆCH"
                elif occ_blk or st == "OCCLUDED":
                    bg, bd, fg, tag_txt = "#3B0764", "#9333EA", "#E9D5FF", "BỊ CHE"
                elif st in ("PARKED", "OCCUPIED") or s.get("occupied"):
                    bg, bd, fg, tag_txt = "#172554", "#2563EB", "#93C5FD", "CÓ XE"
                else:
                    bg, bd, fg, tag_txt = "#111827", "#1F2937", "#94A3B8", "TRỐNG"

                t_str = "T:LỖI" if (temp_ok is False) else (f"{float(temp_c):.1f}°C" if isinstance(temp_c, (int, float)) else "T:--")
                if ultra_ok is False or dist_cm is None:
                    d_str = "SA:LỖI"
                elif ultra_oor or float(dist_cm) >= 199.5:
                    d_str = ">200cm"
                else:
                    d_str = f"{float(dist_cm):.1f}cm"
                tile.configure(fg_color=bg, border_color=bd)
                lbl_id.configure(text=f"{sid} • {tag_txt}", text_color=fg)
                lbl_sub.configure(text=f"{t_str} | {d_str}", text_color="#FCA5A5" if sens_fault else "#CBD5E1")

            temp_val = esp.get("temperature")
            t_disp = f"{float(temp_val):.1f}°C" if isinstance(temp_val, (int, float)) else "--°C"
            gas_val = esp.get("gas_pct")
            g_disp = f"{int(gas_val)}%" if isinstance(gas_val, (int, float)) else "--%"
            act = esp.get("actuators") if isinstance(esp.get("actuators"), dict) else {}
            fan = act.get("fanLevel")
            f_disp = f"{int(fan)}%" if isinstance(fan, (int, float)) else "--%"
            gate = str(act.get("gate") or "--")
            relay = str(act.get("relay") or "--")

            self.lbl_env_line1.configure(
                text=f"Nhiệt {t_disp}   •   Gas {g_disp}   •   Quạt {f_disp}",
                text_color="#FCA5A5" if prio == "P0" else "#E2E8F0",
            )
            self.lbl_env_line2.configure(
                text=f"Barie: {gate}   •   Relay: {relay}   •   Mức: {prio}",
                text_color="#6EE7B7" if relay == "ON" else "#CBD5E1",
            )

        def _refresh_status_ui(self) -> None:
            if self._closing:
                return
            health = self._health_cache
            hub_up = bool(health and health.get("ok"))
            cam_up = self.mgr.is_cam_process_alive() or self._cam_pid_alive_external

            # Dynamic header subtitle
            self.lbl_subtitle.configure(
                text=f"Local {self.mgr.cfg['local_web_url']}  •  LAN {self.mgr.cfg['lan_web_url']}  •  Edge AI ⇄ ESP32"
            )

            # Button feedback states
            if self.mgr.starting_all:
                self.btn_start_all.configure(text="ĐANG KHỞI ĐỘNG & LIÊN KẾT...", state="disabled")
            else:
                self.btn_start_all.configure(text="KHỞI ĐỘNG & LIÊN KẾT TẤT CẢ (LOCAL)", state="normal")

            if self.mgr.stopping_all:
                self.btn_stop_all.configure(text="ĐANG DỪNG...", state="disabled")
            else:
                self.btn_stop_all.configure(text="DỪNG TẤT CẢ", state="normal")

            if self.mgr.flashing_esp:
                self.btn_flash_esp.configure(text="Đang nạp...", state="disabled")
                self.btn_flash_8266.configure(text="Đang nạp...", state="disabled")
            else:
                self.btn_flash_esp.configure(text="Nạp ESP32", state="normal")
                self.btn_flash_8266.configure(text="Nạp 8266", state="normal")

            # Live 4-slot telemetry strip
            self._refresh_telemetry_bar(hub_up, health)

            # 1. Local Web Server & Hub
            if hub_up:
                emqx_str = "EMQX OK" if health.get("emqxConnected") else "EMQX chờ..."
                db_n = int(health.get("dbSavedBatches", 0) or 0)
                prio = health.get("priorityLevel", "P5")
                self.lbl_hub_status.configure(text="ĐANG CHẠY", fg_color="#064E3B", text_color="#6EE7B7")
                self.lbl_hub_detail.configure(
                    text=f"Local: {self.mgr.cfg['local_web_url']}  •  {emqx_str}  •  DB: {db_n} gói  •  Mức: {prio}"
                )
            elif self.mgr.is_hub_process_alive():
                self.lbl_hub_status.configure(text="ĐANG MỞ...", fg_color="#713F12", text_color="#FDE047")
                self.lbl_hub_detail.configure(text="Đang khởi tạo Python Hub & kết nối EMQX...")
            else:
                self.lbl_hub_status.configure(text="DỪNG", fg_color="#1E293B", text_color="#94A3B8")
                self.lbl_hub_detail.configure(
                    text=f"Web Local ({self.mgr.cfg['local_web_url']}) chưa bật — bấm nút xanh phía trên để chạy"
                )

            # 2. Camera Vision AI
            prof = self.mgr.cam_cfg.get("profile") or "Mặc định"
            cam_ip = self.mgr.cam_cfg.get("camera_ip") or "chưa đặt IP"
            if cam_up:
                cam_synced = bool(health and health.get("cameraFresh"))
                self.lbl_cam_status.configure(text="ĐANG CHẠY", fg_color="#064E3B", text_color="#6EE7B7")
                sync_txt = "Đã đồng bộ dữ liệu AI" if cam_synced else "Đang chạy cửa sổ Camera AI"
                self.lbl_cam_detail.configure(
                    text=f"[{prof} • {cam_ip}]  •  {sync_txt}  •  Edge UDP ⇄ ESP32"
                )
            else:
                self.lbl_cam_status.configure(text="DỪNG", fg_color="#1E293B", text_color="#94A3B8")
                self.lbl_cam_detail.configure(
                    text=f"[{prof} • {cam_ip}]  •  Chưa mở ứng dụng Camera Vision AI (camera_vision/app.py)"
                )

            # 3. ESP32 Slave + ESP8266 Master & LAN
            com_tag = (
                "USB: " + "+".join(p["port"] for p in self._com_ports_cache[:2])
                if self._com_ports_cache
                else "USB: chưa cắm"
            )
            wifi_ssid = self._wifi_cfg_cache.get("WIFI_SSID") or "—"
            if hub_up and health:
                edge = health.get("edgeHandshake") or {}
                m8266 = health.get("esp8266Master") or {}
                esp_lwt = str(health.get("espLwt") or "").lower()
                esp_fresh = bool(health.get("espFresh") and esp_lwt != "offline")
                esp_ip = edge.get("espLanIp") or "đang tự dò LAN"
                rtt = edge.get("lastRttMs")
                paired = bool(edge.get("edgePaired"))
                m_online = bool(m8266.get("online"))
                m_ip = str(m8266.get("masterIp") or "")
                m_disp = str(m8266.get("display") or "NONE")
                m_tag = (
                    f"Master 8266 {m_ip or 'OK'} ({m_disp if m_disp != 'NONE' else 'No OLED'})"
                    if m_online
                    else "Master 8266: chờ"
                )
                if esp_fresh and m_online:
                    self.lbl_esp_status.configure(text="ESP32+8266 OK", fg_color="#064E3B", text_color="#6EE7B7")
                    rtt_txt = f"{rtt:.1f}ms" if isinstance(rtt, (int, float)) else "—"
                    self.lbl_esp_detail.configure(
                        text=f"Slave {esp_ip} ({'Edge' if paired else 'LAN'} {rtt_txt}) ⇄ {m_tag} • {com_tag}"
                    )
                elif esp_fresh:
                    self.lbl_esp_status.configure(text="SLAVE OK • CHỜ 8266", fg_color="#1E3A8A", text_color="#93C5FD")
                    rtt_txt = f"{rtt:.1f}ms" if isinstance(rtt, (int, float)) else "—"
                    self.lbl_esp_detail.configure(
                        text=f"Slave {esp_ip} ({rtt_txt}) • {m_tag} • {com_tag} • Web ĐT: {self.mgr.cfg['lan_web_url']}"
                    )
                else:
                    self.lbl_esp_status.configure(text="CHỜ ESP32/8266", fg_color="#713F12", text_color="#FDE047")
                    self.lbl_esp_detail.configure(
                        text=f"Wi-Fi '{wifi_ssid}' • {com_tag} • Mở Web trên ĐT: {self.mgr.cfg['lan_web_url']}"
                    )
            else:
                self.lbl_esp_status.configure(text="CHỜ HUB", fg_color="#1E293B", text_color="#94A3B8")
                self.lbl_esp_detail.configure(
                    text=f"Wi-Fi '{wifi_ssid}' • {com_tag} • Web LAN: {self.mgr.cfg['lan_web_url']}"
                )

            # Overall badge
            if self.mgr.starting_all:
                self.lbl_overall.configure(text="ĐANG KHỞI ĐỘNG...", fg_color="#713F12", text_color="#FDE047")
            elif self.mgr.flashing_esp:
                self.lbl_overall.configure(text="ĐANG NẠP ESP32...", fg_color="#7C2D12", text_color="#FDBA74")
            elif hub_up and cam_up:
                self.lbl_overall.configure(text="HỆ THỐNG LOCAL OK", fg_color="#064E3B", text_color="#6EE7B7")
            elif hub_up or cam_up:
                self.lbl_overall.configure(text="CHẠY 1 PHẦN", fg_color="#1E3A8A", text_color="#93C5FD")
            else:
                self.lbl_overall.configure(text="ĐANG TẮT", fg_color="#1E293B", text_color="#CBD5E1")

            self.after(900, self._refresh_status_ui)

        def _on_close(self, force_stop: bool = False) -> None:
            if self._closing:
                return
            self._closing = True
            self._persist_prefs()
            self._ipc.stop()
            should_stop = force_stop or bool(self.var_stop_on_close.get())
            if should_stop:
                try:
                    self.withdraw()
                except Exception:
                    pass
                try:
                    self.mgr.stop_all()
                except Exception:
                    pass
            try:
                self.destroy()
            except Exception:
                pass

    app = SepcsLauncherApp()
    app.mainloop()
    return 0


# ==================== 6. CLI ENTRYPOINT ====================
def stop_all_headless() -> int:
    """Dừng sạch toàn bộ Control Center (.exe / .py) + Local Hub + Camera Vision từ dòng lệnh / STOP_SEPCS.bat."""
    if try_signal_existing_instance("QUIT", timeout=0.6):
        time.sleep(1.2)
    mgr = SepcsProcessManager(print)
    mgr.stop_all()
    for pid in find_running_python_pids("sepcs_launcher.py", include_launcher=True):
        print(f"[SYS] Đóng cửa sổ Control Center cũ (PID {pid})...")
        terminate_pid_tree(pid)
    if sys.platform == "win32":
        try:
            my_pid = os.getpid()
            ps_cmd = (
                f"Get-CimInstance Win32_Process -Filter \"Name='{EXE_NAME}'\" | "
                "Select-Object ProcessId | ConvertTo-Json -Compress"
            )
            out = subprocess.check_output(
                ["powershell", "-NoProfile", "-Command", ps_cmd],
                text=True,
                errors="replace",
                timeout=5,
                creationflags=_no_window_flags(),
            ).strip()
            if out:
                data = json.loads(out)
                if isinstance(data, dict):
                    data = [data]
                for item in data:
                    pid = int(item.get("ProcessId") or 0)
                    if pid and pid != my_pid:
                        print(f"[SYS] Đóng tiến trình {EXE_NAME} cũ (PID {pid})...")
                        terminate_pid_tree(pid)
        except Exception:
            pass
    return 0


def main() -> int:
    parser = argparse.ArgumentParser(description="SEPCS Local Control Center v2.0 (One-Click Master Launcher)")
    parser.add_argument("--auto-start", action="store_true", help="Tự động khởi động toàn bộ ngay khi mở giao diện")
    parser.add_argument("--manual", action="store_true", help="Chỉ mở giao diện điều khiển, chưa tự bấm khởi động")
    parser.add_argument("--no-browser", action="store_true", help="Không tự mở tab trình duyệt Web App Local")
    parser.add_argument("--check", action="store_true", help="Chạy tự kiểm tra toàn diện hệ thống (JSON) rồi thoát")
    parser.add_argument("--stop-all", action="store_true", help="Dừng sạch toàn bộ Hub, Camera Vision và Control Center")
    parser.add_argument("--create-shortcut", action="store_true", help="Tạo lối tắt SEPCS Control Center trên Desktop")
    args = parser.parse_args()

    if args.check:
        report = run_preflight_check()
        print(json.dumps(report, ensure_ascii=False, indent=2))
        return 0

    if args.stop_all:
        return stop_all_headless()

    if args.create_shortcut:
        ok, msg = create_desktop_shortcut()
        if ok:
            print(f"[OK] Đã tạo lối tắt Desktop: {msg}")
            return 0
        print(f"[LOI] Không tạo được lối tắt Desktop: {msg}", file=sys.stderr)
        return 1

    should_auto_start = (args.auto_start or IS_FROZEN) and not args.manual
    return run_gui(auto_start=should_auto_start, cli_no_browser=args.no_browser)


if __name__ == "__main__":
    raise SystemExit(main())
