"""
=============================================================================
SMART EV PARKING & CHARGING SAFETY - AI VISION MONITOR (CUSTOMTKINTER EDITION)
Hệ thống giám sát trạm sạc xe điện thông minh - Chuẩn Full HD 1080p (1920x1080)
Giao diện hiện đại xây dựng theo quy tắc CustomTkinter (Dark Theme & Clean Layout)
AI tự động bám vạch sơn thực tế & Tích hợp cảnh báo sớm cháy nổ Pin EV (PCCC)
=============================================================================
"""

import sys
import os
import re
import copy
import json
import time
import uuid
import socket
import subprocess
import threading
import unicodedata
import urllib.parse
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime
from typing import Any, Dict, Optional
import tkinter as tk
from tkinter import messagebox

import cv2
from PIL import Image, ImageDraw, ImageTk
import numpy as np
import customtkinter as ctk

from core.ai_detector import (
    auto_detect_parking_slots,
    get_default_slots_1080p,
    auto_detect_ev_chargers,
    get_default_ev_chargers_1080p,
    order_quad_corners,
    check_parking_scene_visible,
)
try:
    from core.car_detector import EVCarDetector
except Exception:
    EVCarDetector = None
try:
    from core.cable_detector import EVCableDetector
except Exception:
    EVCableDetector = None
try:
    from core.state_stabilizer import SlotStateStabilizer
except Exception:
    SlotStateStabilizer = None
try:
    from core.web_bridge import SepcsWebBridge, derive_gate_quad
except Exception:
    SepcsWebBridge = None
    derive_gate_quad = None
try:
    from core.roi_pipeline_optimizer import ROILatencyPipeline
except Exception:
    ROILatencyPipeline = None
try:
    from core.barrier_detector import BarrierAutoController, get_default_barrier_config
except Exception:
    BarrierAutoController = None
    get_default_barrier_config = None

# Cấu hình Theme giao diện CustomTkinter
ctk.set_appearance_mode("Dark")
ctk.set_default_color_theme("blue")

BASE_DIR = os.path.dirname(os.path.abspath(__file__))
CONFIG_DIR = os.path.join(BASE_DIR, "config")
os.makedirs(CONFIG_DIR, exist_ok=True)
CONFIG_FILE = os.path.join(CONFIG_DIR, "camera_config.json")
LOCAL_CONFIG_FILE = os.path.join(CONFIG_DIR, "camera_config.local.json")
SLOTS_FILE = os.path.join(CONFIG_DIR, "slots_config.json")
EV_CHARGERS_FILE = os.path.join(CONFIG_DIR, "ev_chargers_config.json")
BARRIER_CONFIG_FILE = os.path.join(CONFIG_DIR, "barrier_config.json")
SNAPSHOT_DIR = os.path.join(BASE_DIR, "snapshots")

# Tọa độ mặc định chuẩn hóa Full HD 1080p (1920x1080) - Mặc định ban đầu 4 ô đều TRỐNG (Nét đứt trắng, không có nhiệt độ)
DEFAULT_SLOTS = {
    "Slot 1": {
        "points": [[598, 580], [506, 835], [789, 835], [834, 568]],
        "temp": 0.0,
        "status": "STANDBY",
        "occupied": False,
        "alignment": "NONE"
    },
    "Slot 2": {
        "points": [[867, 563], [828, 837], [1147, 835], [1122, 555]],
        "temp": 0.0,
        "status": "STANDBY",
        "occupied": False,
        "alignment": "NONE"
    },
    "Slot 3": {
        "points": [[1160, 550], [1191, 825], [1503, 815], [1417, 540]],
        "temp": 0.0,
        "status": "STANDBY",
        "occupied": False,
        "alignment": "NONE"
    },
    "Slot 4": {
        "points": [[1447, 535], [1546, 805], [1785, 780], [1674, 530]],
        "temp": 0.0,
        "status": "STANDBY",
        "occupied": False,
        "alignment": "NONE"
    }
}

# Tọa độ mặc định Full HD 1080p cho 2 trụ sạc EV (Nét liền màu xanh dương, khít theo tim nét vẽ thực tế)
DEFAULT_EV_CHARGERS = {
    "Trụ sạc EV 1": {
        "points": [[663, 847], [666, 903], [858, 893], [855, 838]],
        "status": "ONLINE"
    },
    "Trụ sạc EV 2": {
        "points": [[1378, 784], [1388, 842], [1562, 812], [1548, 759]],
        "status": "ONLINE"
    }
}

DEFAULT_SCHOOL_FLOORS = {
    "Tầng 1": "",
    "Tầng 2": "",
    "Tầng 3": "10.11.187.36",
    "Tầng 4": "10.11.201.120",
    "Tầng 5": "",
}

DEFAULT_IP_PRESETS = {
    "Nhà": "192.168.1.139",
    "Trường": "10.11.187.36",
}

DEFAULT_CONFIG = {
    "camera_ip": "192.168.1.139",
    "active_ip_profile": "Nhà",
    "ip_presets": copy.deepcopy(DEFAULT_IP_PRESETS),
    "school_floor": "Tầng 3",
    "school_floor_ips": copy.deepcopy(DEFAULT_SCHOOL_FLOORS),
    "rtsp_port": 554,
    "verify_code": os.environ.get("EZVIZ_VERIFY_CODE", ""),
    "web_server_url": os.environ.get("EV_SERVER_URL", ""),
    "web_device_token": os.environ.get("EV_DEVICE_TOKEN", ""),
    "web_sync_enabled": True,
    "esp_lan_ip": os.environ.get("SEPCS_ESP32_LAN_IP", ""),
    "esp_edge_enabled": True,
    "stream_type": "main",  # Luôn mặc định 1080p Full HD
    "source_mode": "rtsp",
    "enable_osd": True,
    "show_cable_wire": False,  # Mặc định nhận diện dây ngầm, chỉ vẽ đầu màu đen = súng sạc (có nút bật/tắt trên UI)
    "show_car_detect": False,  # Tùy chỉnh hiển thị khung nhận diện xe sau khi khóa ô
    "show_charging_port": True,  # Tùy chỉnh bật/tắt hiển thị khung nhận diện cổng sạc [CONG SAC]
    "show_ev_chargers": True,  # Tùy chỉnh bật/tắt nhận diện & hiển thị 2 trụ sạc EV
    "auto_tracking": True,
    "auto_lock": True,
    "pccc_alarm": False
}


def get_local_ipv4():
    """Lấy IPv4 mạng nội bộ hiện tại của máy tính (không gửi gói tin ra ngoài)."""
    s = None
    try:
        s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
        s.connect(("8.8.8.8", 80))
        local_ip = s.getsockname()[0]
        return local_ip
    except Exception:
        return ""
    finally:
        if s is not None:
            try:
                s.close()
            except Exception:
                pass


def _lookup_ip_by_mac_arp(target_mac: str, local_ip: str = "") -> Optional[str]:
    """Tra nhanh bảng ARP của Windows/Linux theo địa chỉ MAC cố định của camera EZVIZ (< 40 ms)."""
    norm_mac = target_mac.lower().replace(":", "-").strip()
    if not norm_mac:
        return None
    try:
        creationflags = getattr(subprocess, "CREATE_NO_WINDOW", 0) if sys.platform == "win32" else 0
        out = subprocess.check_output(
            ["arp", "-a"],
            text=True,
            errors="ignore",
            timeout=2.0,
            creationflags=creationflags,
        )
    except Exception:
        return None

    hits = []
    for line in out.splitlines():
        low = line.lower().replace(":", "-")
        if norm_mac not in low:
            continue
        m_ip = re.search(r"\b(\d{1,3}(?:\.\d{1,3}){3})\b", line)
        if m_ip:
            hits.append(m_ip.group(1))
    if not hits:
        return None
    if local_ip and "." in local_ip:
        pref2 = ".".join(local_ip.split(".")[:2]) + "."
        pref3 = ".".join(local_ip.split(".")[:3]) + "."
        for ip in hits:
            if ip.startswith(pref3):
                return ip
        for ip in hits:
            if ip.startswith(pref2):
                return ip
    return hits[0]


def _tcp_port_open(ip: str, port: int = 554, timeout_s: float = 0.35) -> bool:
    try:
        with socket.create_connection((ip, int(port)), timeout=timeout_s):
            return True
    except Exception:
        return False


def discover_ezviz_camera_ip(
    timeout: float = 2.0,
    preferred_mac: str = "a0-ff-0c-7c-4a-e4",
    rtsp_port: int = 554,
):
    """Tự động dò IP camera EZVIZ 3 lớp (vượt cả mạng Wi-Fi trường chặn multicast):
    1) Tra ARP tức thì theo MAC cố định (< 50 ms) + kiểm tra cổng RTSP :554
    2) Quét SADP Multicast (239.255.255.250:37020) + Subnet Broadcast (:37020)
    3) Quét song song TCP :554 dải /24 lân cận PC rồi đối chiếu MAC qua ARP (~1 s)
    """
    local_ip = get_local_ipv4()
    norm_pref_mac = preferred_mac.lower().replace(":", "-") if preferred_mac else ""

    # --- LỚP 1: Tra bảng ARP theo MAC cố định (< 50ms) ---
    if norm_pref_mac:
        arp_ip = _lookup_ip_by_mac_arp(norm_pref_mac, local_ip)
        if arp_ip and _tcp_port_open(arp_ip, rtsp_port, timeout_s=0.6):
            return arp_ip, "EZVIZ C1C (ARP/MAC)"

    # --- LỚP 2: SADP Multicast + Broadcast LAN (:37020) ---
    probe_uuid = str(uuid.uuid4()).upper()
    msg = (
        f'<?xml version="1.0" encoding="utf-8"?>'
        f'<Probe><Uuid>{probe_uuid}</Uuid><Types>inquiry</Types></Probe>'
    ).encode("utf-8")
    candidates = []
    sock = socket.socket(socket.AF_INET, socket.SOCK_DGRAM, socket.IPPROTO_UDP)
    try:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        try:
            sock.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
        except OSError:
            pass
        sock.settimeout(0.45)
        if local_ip:
            sock.bind((local_ip, 0))
        targets = [("239.255.255.250", 37020), ("255.255.255.255", 37020)]
        if local_ip and local_ip.count(".") == 3:
            octets = [int(p) for p in local_ip.split(".") if p.isdigit()]
            if len(octets) == 4:
                targets.append((f"{octets[0]}.{octets[1]}.{octets[2]}.255", 37020))
                if octets[0] == 10:
                    b21 = f"{octets[0]}.{octets[1]}.{octets[2] | 7}.255"
                    if (b21, 37020) not in targets:
                        targets.append((b21, 37020))
        for dst in targets:
            try:
                sock.sendto(msg, dst)
            except OSError:
                pass
        deadline = time.monotonic() + min(1.1, max(0.6, timeout * 0.55))
        while time.monotonic() < deadline:
            try:
                data, addr = sock.recvfrom(4096)
            except socket.timeout:
                if candidates:
                    break
                continue
            text = data.decode("utf-8", errors="ignore")
            m_ip = re.search(r"<IPv4Address>([^<]+)</IPv4Address>", text)
            m_model = re.search(r"<DeviceDescription>([^<]+)</DeviceDescription>", text)
            m_mac = re.search(r"<MAC>([^<]+)</MAC>", text)
            found_ip = m_ip.group(1).strip() if m_ip else addr[0]
            model = m_model.group(1).strip() if m_model else "EZVIZ"
            mac = m_mac.group(1).strip().lower().replace(":", "-") if m_mac else ""
            if norm_pref_mac and mac == norm_pref_mac:
                return found_ip, model
            candidates.append((found_ip, model, mac))
    except Exception:
        pass
    finally:
        try:
            sock.close()
        except Exception:
            pass

    for ip_c, model_c, _ in candidates:
        if "C1C" in model_c.upper():
            return ip_c, model_c
    if candidates:
        return candidates[0][0], candidates[0][1]

    # --- LỚP 3: Quét song song TCP :554 dải /24 (và mở rộng /21 trên mạng 10.x) + đối chiếu MAC ---
    if local_ip and local_ip.count(".") == 3:
        parts = local_ip.split(".")
        if all(p.isdigit() for p in parts):
            o0, o1, o2, my_last = [int(p) for p in parts]
            # Ưu tiên quét dải /24 hiện tại trước; nếu là mạng trường 10.x (/21 = 255.255.248.0), quét tiếp các /24 lân cận
            sub_o2_list = [o2]
            if o0 == 10:
                base_o2 = o2 & 0xF8
                others = sorted((b for b in range(base_o2, base_o2 + 8) if b != o2), key=lambda b: abs(b - o2))
                sub_o2_list.extend(others)

            rtsp_hits = []
            for cur_o2 in sub_o2_list:
                prefix = f"{o0}.{o1}.{cur_o2}"
                if cur_o2 == o2:
                    host_order = sorted((i for i in range(1, 255) if i != my_last), key=lambda x: abs(x - my_last))
                else:
                    host_order = list(range(1, 255))

                pool = ThreadPoolExecutor(max_workers=80)
                matched_ip = None
                try:
                    futs = {
                        pool.submit(_tcp_port_open, f"{prefix}.{h}", rtsp_port, 0.30): f"{prefix}.{h}"
                        for h in host_order
                    }
                    for fut in as_completed(futs):
                        ip_hit = futs[fut]
                        try:
                            if fut.result():
                                rtsp_hits.append(ip_hit)
                                if norm_pref_mac:
                                    mac_ip = _lookup_ip_by_mac_arp(norm_pref_mac, local_ip)
                                    if mac_ip == ip_hit:
                                        matched_ip = ip_hit
                                        break
                        except Exception:
                            pass
                except Exception:
                    pass
                finally:
                    try:
                        pool.shutdown(wait=False, cancel_futures=True)
                    except TypeError:
                        pool.shutdown(wait=False)

                if matched_ip:
                    return matched_ip, "EZVIZ C1C (LAN/MAC)"

                if norm_pref_mac:
                    mac_ip = _lookup_ip_by_mac_arp(norm_pref_mac, local_ip)
                    if mac_ip and _tcp_port_open(mac_ip, rtsp_port, timeout_s=0.5):
                        return mac_ip, "EZVIZ C1C (LAN/MAC)"

                # Nếu đã thấy camera mở RTSP :554 ngay trong cùng /24 và không có MAC ưu tiên, dùng luôn
                if rtsp_hits and not norm_pref_mac:
                    return rtsp_hits[0], "EZVIZ RTSP (LAN)"

            if rtsp_hits:
                return rtsp_hits[0], "EZVIZ RTSP (LAN)"

    return None, None


class VideoStreamThread:
    """Luồng độc lập đọc frame 1080p từ RTSP để triệt tiêu độ trễ (Zero Delay)"""
    def __init__(self, src):
        self.src = src
        self.cap = None
        self.frame = None
        self.ret = False
        self.frame_id = 0
        self.is_running = False
        self.fps = 0.0
        self.lock = threading.Lock()
        self.frame_event = threading.Event()
        self._thread = None

    def start(self):
        self.is_running = True
        self._thread = threading.Thread(target=self._update_loop, daemon=True)
        self._thread.start()

    def _update_loop(self):
        is_rtsp = isinstance(self.src, str) and self.src.startswith("rtsp://")

        def _open_capture():
            if self.cap is not None:
                try:
                    self.cap.release()
                except Exception:
                    pass
                self.cap = None
            if is_rtsp:
                os.environ["OPENCV_FFMPEG_CAPTURE_OPTIONS"] = "rtsp_transport;tcp|buffer_size;1048576|fflags;nobuffer|flags;low_delay|max_delay;500000|hwaccel;auto"
                cap = cv2.VideoCapture(self.src, cv2.CAP_FFMPEG)
            else:
                cap = cv2.VideoCapture(self.src)
            if cap is not None:
                cap.set(cv2.CAP_PROP_BUFFERSIZE, 1)
            return cap

        self.cap = _open_capture()
        prev_time = time.time()
        fps_counter = 0
        fail_streak = 0
        reconnect_backoff = 0.5

        while self.is_running:
            if self.cap is None or not self.cap.isOpened():
                if is_rtsp:
                    time.sleep(reconnect_backoff)
                    if not self.is_running:
                        break
                    self.cap = _open_capture()
                    reconnect_backoff = min(5.0, reconnect_backoff * 1.5)
                else:
                    time.sleep(0.1)
                continue

            ret, frame = self.cap.read()
            if ret and frame is not None:
                fail_streak = 0
                reconnect_backoff = 0.5
                with self.lock:
                    self.ret = ret
                    self.frame = frame
                    self.frame_id += 1
                self.frame_event.set()
                fps_counter += 1
                curr_time = time.time()
                if curr_time - prev_time >= 1.0:
                    self.fps = fps_counter / (curr_time - prev_time)
                    fps_counter = 0
                    prev_time = curr_time
            else:
                fail_streak += 1
                if is_rtsp and fail_streak >= 30:
                    fail_streak = 0
                    time.sleep(reconnect_backoff)
                    if not self.is_running:
                        break
                    self.cap = _open_capture()
                    reconnect_backoff = min(5.0, reconnect_backoff * 1.5)
                else:
                    time.sleep(0.01)

    def read(self):
        with self.lock:
            if self.ret and self.frame is not None:
                return True, self.frame.copy()
            return False, None

    def read_if_new(self, last_frame_id):
        """Chỉ sao chép frame khi có khung hình mới từ camera (tránh copy thừa 1080p)."""
        with self.lock:
            if self.ret and self.frame is not None and self.frame_id != last_frame_id:
                return True, self.frame.copy(), self.frame_id
            return False, None, last_frame_id

    def wait_if_new(self, last_frame_id, timeout: float = 0.02):
        """Đánh thức luồng AI ngay lập tức (event-driven) khi có khung hình mới từ RTSP, bỏ ngủ cứng 80ms."""
        with self.lock:
            if self.ret and self.frame is not None and self.frame_id != last_frame_id:
                return True, self.frame.copy(), self.frame_id
        self.frame_event.wait(timeout=timeout)
        self.frame_event.clear()
        with self.lock:
            if self.ret and self.frame is not None and self.frame_id != last_frame_id:
                return True, self.frame.copy(), self.frame_id
            return False, None, last_frame_id

    def stop(self):
        self.is_running = False
        self.frame_event.set()
        if self._thread and self._thread.is_alive():
            self._thread.join(timeout=1.0)
        if self.cap:
            try:
                self.cap.release()
            except Exception:
                pass
        self.cap = None


def to_ascii_osd(text: str) -> str:
    """Chuyển chuỗi tiếng Việt sang ASCII sạch cho cv2.putText (tránh lỗi ký tự ? trên OSD)."""
    normalized = unicodedata.normalize("NFD", str(text))
    stripped = "".join(ch for ch in normalized if unicodedata.category(ch) != "Mn")
    return stripped.replace("đ", "d").replace("Đ", "D")


def draw_dashed_polygon(img, pts, color, thickness=2, dash_len=14, gap_len=8):
    """Vẽ đa giác viền nét đứt (Dashed Polygon) chuẩn anti-aliased trong OpenCV."""
    N = len(pts)
    for i in range(N):
        p1 = np.array(pts[i], dtype=np.float32)
        p2 = np.array(pts[(i + 1) % N], dtype=np.float32)
        dist = np.hypot(p2[0] - p1[0], p2[1] - p1[1])
        if dist < 1e-3:
            continue
        v = (p2 - p1) / dist
        curr = 0.0
        while curr < dist:
            start_pt = p1 + v * curr
            end_dist = min(curr + dash_len, dist)
            end_pt = p1 + v * end_dist
            cv2.line(
                img,
                (int(round(start_pt[0])), int(round(start_pt[1]))),
                (int(round(end_pt[0])), int(round(end_pt[1]))),
                color, thickness, cv2.LINE_AA
            )
            curr += dash_len + gap_len


class SmartEVParkingApp(ctk.CTk):
    def __init__(self):
        super().__init__()

        # Thiết lập cửa sổ chính
        self.title("Smart EV Parking & Charging Safety - AI Vision Monitor (1080p Full HD)")
        self.minsize(1100, 700)
        self.center_window(1400, 900)

        # Trạng thái hệ thống
        self.stream_thread = None
        self.is_connected = False
        self.is_app_running = True
        self.current_raw_frame = None
        self.current_osd_frame = None
        self._raw_frame_lock = threading.Lock()
        self._last_rendered_frame_id = -1
        self._last_clock_str = ""
        self._last_fps_str = ""
        self._last_res_str = ""

        self.config = self.load_config()
        self.slots = self.load_slots()
        self.ev_chargers = self.load_ev_chargers()
        
        # Mô hình AI ONNX nhận diện xe điện & dây sạc xanh (tự động kích hoạt GPU hoặc CPU)
        self.car_detector = None
        if EVCarDetector is not None:
            try:
                self.car_detector = EVCarDetector()
            except Exception:
                pass

        self.cable_detector = None
        if EVCableDetector is not None:
            try:
                self.cable_detector = EVCableDetector()
            except Exception:
                pass
        self._cable_osd_lock = threading.Lock()
        self.detected_cables_osd = {
            "connected": [],
            "in_slot_unplugged": [],
            "outside_unplugged": [],
            "plug_labels": [],
        }

        # Bộ đệm lọc rung và chống chớp nháy (Temporal Stability Filter)
        self._slot_candidate_cache = {}
        self._slot_candidate_count = {}
        self._stabilizer_lock = threading.Lock()
        if SlotStateStabilizer is not None:
            self.state_stabilizer = (
                SlotStateStabilizer.create_low_latency()
                if hasattr(SlotStateStabilizer, "create_low_latency")
                else SlotStateStabilizer()
            )
        else:
            self.state_stabilizer = None
        self.roi_pipeline = (
            ROILatencyPipeline(self.car_detector, self.cable_detector)
            if (ROILatencyPipeline is not None and self.car_detector is not None)
            else None
        )

        # Bộ nhận diện xe tự do & điều khiển Barie tự động 2 chiều (Trước / Dưới / Sau barie)
        self._barrier_lock = threading.Lock()
        self.barrier_config = self.load_barrier_config()
        self.barrier_controller = (
            BarrierAutoController(car_detector=self.car_detector, config=self.barrier_config)
            if BarrierAutoController is not None
            else None
        )
        self.latest_barrier_state = (
            self.barrier_controller._build_idle_result()
            if self.barrier_controller is not None
            else {}
        )
        self._barrier_draw_mode = False
        self._barrier_draw_pts = []
        self._barrier_hover_pt = None
        self._canvas_render_geom = None

        # Bộ nhận diện chuyển động & dừng hẳn (Motion Settling State Machine)
        # Khi có chuyển động: Xử lý ngầm chưa hiển thị. Chỉ đưa ra kết quả đỗ đúng / đỗ lệch sau khi xe dừng hẳn (>= 1.0s).
        self.slot_settling_state = {}
        self.slot_motion_streak = {}
        self.slot_pending_result = {}
        self.slot_prev_centroid = {}

        # Trạng thái Căn chỉnh & Khóa vị trí 4 ô (Auto-Calibrate & Lock - Quét ổn định nhanh 3s)
        # Chỉ nhận diện và khóa khi thực sự nhìn thấy đối tượng sa bàn 4 ô trong khung hình
        self.is_slots_locked = False
        self.calib_stable_streak = 0
        self.calib_start_time = None
        self.calib_duration_target = 3.0  # Thời gian chờ quét ổn định 3 giây trước khi khóa ô
        self.calib_history_slots = []
        self.calib_history_ev = []
        self.prev_calib_slots = None
        if hasattr(self, "demo_overrides"):
            self.demo_overrides.clear()

        # Trạng thái phát hiện đối tượng sa bàn trong khung hình (tạm dừng nhận diện & ẩn OSD khi không thấy gì)
        self.has_detected_target = False
        self._target_missing_streak = 0
        self.scene_has_parking_lot = False
        self._scene_initialized = False
        self._scene_absent_streak = 0
        self._scene_present_streak = 0
        # Tự động phát hiện camera xê dịch (Auto-Drift Self-Heal khi 0 xe đang đỗ)
        self._last_drift_check_mono = 0.0
        self._drift_confirm_streak = 0
        self._pending_drift_slots = None
        # Danh sách các ô đang mô phỏng thủ công (giữ trạng thái mô phỏng cho từng ô không bị AI thực ghi đè)
        self.demo_overrides = set()

        # Canvas persistent rendering (chống giật/chớp hình)
        self.canvas_img_id = None
        self.last_canvas_w = 0
        self.last_canvas_h = 0
        self.cached_img_tk = None

        os.makedirs(SNAPSHOT_DIR, exist_ok=True)

        self.latest_esp_edge_data = None
        self._last_esp_ui_ts = 0.0
        self._esp_last_rx_mono = 0.0
        self._esp_sensor_report = {"paired": False, "faults": [], "summary": "Chưa kết nối ESP32..."}
        self._last_esp_fault_log_sig = ""
        self._last_esp_fault_log_ts = 0.0
        self.setup_ui()
        self.web_bridge = None
        if SepcsWebBridge is not None and self.config.get("esp_edge_enabled", True):
            self.web_bridge = SepcsWebBridge(
                server_url=str(self.config.get("web_server_url", "") or ""),
                device_token=str(self.config.get("web_device_token", "") or ""),
                esp_lan_ip=str(self.config.get("esp_lan_ip", "") or ""),
                enable_direct_esp=True,
                enable_p2_photo_alert=True,
                on_edge_status=self._on_esp_edge_status,
                on_esp_telemetry=self._on_esp_edge_telemetry,
            )
            self.web_bridge.start()
        self.start_background_ai_thread()
        self.update_video_canvas()
        self._safe_after(2000, self._tick_esp_sensor_freshness)

    # ==================== CĂN GIỮA MÀN HÌNH CHỐNG LỆCH ĐÁY ====================
    def center_window(self, default_width: int = 1400, default_height: int = 900):
        """Căn chỉnh cửa sổ hiển thị chính giữa màn hình khi khởi động (chống bung lệch dưới đáy màn hình)."""
        try:
            scaling = self._get_window_scaling()
        except Exception:
            scaling = 1.0

        # Lấy kích thước desktop khả dụng
        avail_x = 0
        avail_y = 0
        avail_w = int(self.winfo_screenwidth() * scaling)
        avail_h = int(self.winfo_screenheight() * scaling)

        # Trên Windows: Lấy chính xác Work Area (đã trừ thanh Taskbar của hệ điều hành)
        if sys.platform == "win32":
            try:
                import ctypes
                from ctypes import wintypes
                rect = wintypes.RECT()
                # SPI_GETWORKAREA = 0x0030
                if ctypes.windll.user32.SystemParametersInfoW(0x0030, 0, ctypes.byref(rect), 0):
                    avail_x = rect.left
                    avail_y = rect.top
                    avail_w = max(800, rect.right - rect.left)
                    avail_h = max(600, rect.bottom - rect.top)
            except Exception:
                pass

        # Giới hạn kích thước vật lý không vượt quá diện tích màn hình khả dụng
        w_phys = int(default_width * scaling)
        h_phys = int(default_height * scaling)

        if w_phys > avail_w - 20:
            w_phys = max(int(1100 * scaling), avail_w - 20)
            w_req = max(1100, int(w_phys / scaling))
            w_phys = int(w_req * scaling)
        else:
            w_req = default_width

        if h_phys > avail_h - 20:
            h_phys = max(int(700 * scaling), avail_h - 20)
            h_req = max(700, int(h_phys / scaling))
            h_phys = int(h_req * scaling)
        else:
            h_req = default_height

        # Tính toán tọa độ x, y ở chính giữa vùng làm việc khả dụng
        x = avail_x + max(0, (avail_w - w_phys) // 2)
        y = avail_y + max(0, (avail_h - h_phys) // 2)

        self.geometry(f"{w_req}x{h_req}+{x}+{y}")

    # ==================== NẠP VÀ LƯU CẤU HÌNH ====================
    @staticmethod
    def _ip_subnet_key(ip_str: str, mask_bits: int):
        parts = str(ip_str).strip().split(".")
        if len(parts) != 4:
            return None
        try:
            o0, o1, o2, _ = [int(p) for p in parts]
        except ValueError:
            return None
        if mask_bits == 24:
            return (o0, o1, o2)
        if mask_bits == 21:
            return (o0, o1, o2 & 0xF8)  # Khớp chính xác subnet 255.255.248.0 (/21) từng tầng mạng UET
        if mask_bits == 16:
            return (o0, o1)
        return None

    def _match_school_floor_by_ip(self, target_ip: str, floor_ips: dict):
        """Khớp đúng tầng trường theo subnet /24 rồi /21 (255.255.248.0)."""
        for mask_bits in (24, 21):
            k_tgt = self._ip_subnet_key(target_ip, mask_bits)
            if k_tgt is None:
                continue
            for fl_name, fl_ip in floor_ips.items():
                if fl_ip and self._ip_subnet_key(fl_ip, mask_bits) == k_tgt:
                    return fl_name
        return None

    def _match_profile_by_local_network(self, presets: dict, floor_ips: dict):
        """Tự động khớp profile (Nhà / Trường) và đúng tầng (theo /21) dựa trên IP Wi-Fi hiện tại."""
        local_ip = get_local_ipv4()
        if not local_ip:
            return None, None
        # 1. Ưu tiên khớp chính xác từng tầng của Trường theo /24 hoặc /21 (255.255.248.0)
        matched_floor = self._match_school_floor_by_ip(local_ip, floor_ips)
        if matched_floor is not None:
            return "Trường", matched_floor
        # 2. Khớp Nhà hoặc Trường theo /24 -> /16
        for mask_bits in (24, 16):
            k_loc = self._ip_subnet_key(local_ip, mask_bits)
            if k_loc is None:
                continue
            for prof_name, prof_ip in presets.items():
                if prof_ip and self._ip_subnet_key(prof_ip, mask_bits) == k_loc:
                    return prof_name, None
        if local_ip.startswith("10."):
            return "Trường", None
        if local_ip.startswith("192.168."):
            return "Nhà", None
        return None, None

    def load_config(self):
        cfg = copy.deepcopy(DEFAULT_CONFIG)
        if os.path.exists(CONFIG_FILE):
            try:
                with open(CONFIG_FILE, "r", encoding="utf-8") as f:
                    loaded = json.load(f)
                    if isinstance(loaded, dict):
                        cfg.update(loaded)
            except Exception:
                pass
        if os.path.exists(LOCAL_CONFIG_FILE):
            try:
                with open(LOCAL_CONFIG_FILE, "r", encoding="utf-8") as f:
                    local_loaded = json.load(f)
                    if isinstance(local_loaded, dict):
                        cfg.update(local_loaded)
            except Exception:
                pass
        if not str(cfg.get("verify_code", "")).strip():
            cfg["verify_code"] = os.environ.get("EZVIZ_VERIFY_CODE", "").strip()
        if not str(cfg.get("web_server_url", "")).strip() and os.environ.get("EV_SERVER_URL"):
            cfg["web_server_url"] = os.environ["EV_SERVER_URL"].strip()
        if not str(cfg.get("web_device_token", "")).strip() and os.environ.get("EV_DEVICE_TOKEN"):
            cfg["web_device_token"] = os.environ["EV_DEVICE_TOKEN"].strip()
        if not str(cfg.get("esp_lan_ip", "")).strip() and os.environ.get("SEPCS_ESP32_LAN_IP"):
            cfg["esp_lan_ip"] = os.environ["SEPCS_ESP32_LAN_IP"].strip()

        # Đảm bảo luôn có đủ preset IP Nhà/Trường và danh sách các tầng của Trường
        presets = copy.deepcopy(DEFAULT_IP_PRESETS)
        if isinstance(cfg.get("ip_presets"), dict):
            for k, v in cfg["ip_presets"].items():
                if k in presets and str(v).strip():
                    presets[k] = str(v).strip()
        cfg["ip_presets"] = presets

        floor_ips = copy.deepcopy(DEFAULT_SCHOOL_FLOORS)
        if isinstance(cfg.get("school_floor_ips"), dict):
            for k, v in cfg["school_floor_ips"].items():
                if k in floor_ips:
                    v_str = str(v).strip()
                    if v_str or not floor_ips[k]:
                        floor_ips[k] = v_str
        cfg["school_floor_ips"] = floor_ips
        active_floor = cfg.get("school_floor", "Tầng 3")
        if active_floor not in floor_ips:
            active_floor = "Tầng 3"

        # Tự động chọn đúng profile & tầng khớp mạng hiện tại (Nhà 192.168.1.x hoặc Trường Tầng 3 / Tầng 4 ...)
        matched_prof, matched_floor = self._match_profile_by_local_network(presets, floor_ips)
        if matched_prof in presets:
            cfg["active_ip_profile"] = matched_prof
            if matched_prof == "Trường":
                if matched_floor in floor_ips:
                    active_floor = matched_floor
                cfg["school_floor"] = active_floor
                fl_ip = floor_ips.get(active_floor, "") or presets["Trường"]
                presets["Trường"] = fl_ip
                cfg["camera_ip"] = fl_ip
            else:
                cfg["school_floor"] = active_floor
                cfg["camera_ip"] = presets["Nhà"]
        else:
            active_prof = cfg.get("active_ip_profile", "Nhà")
            if active_prof not in presets:
                active_prof = "Trường" if str(cfg.get("camera_ip", "")).startswith("10.") else "Nhà"
            cfg["active_ip_profile"] = active_prof
            cfg["school_floor"] = active_floor
            if active_prof == "Trường":
                fl_ip = floor_ips.get(active_floor, "")
                cfg["camera_ip"] = fl_ip
                if fl_ip:
                    presets["Trường"] = fl_ip
            elif not str(cfg.get("camera_ip", "")).strip():
                cfg["camera_ip"] = presets[active_prof]

        cfg["stream_type"] = "main"
        return cfg

    def _profile_to_ui_label(self, profile_name: str) -> str:
        return "Trường" if profile_name == "Trường" else "Nhà"

    def _ui_label_to_profile(self, ui_label: str) -> str:
        return "Trường" if "Trường" in str(ui_label) else "Nhà"

    def _get_active_location_tag(self) -> str:
        prof = self._ui_label_to_profile(self.seg_ip_profile.get()) if hasattr(self, "seg_ip_profile") else self.config.get("active_ip_profile", "Nhà")
        if prof == "Trường":
            fl = self.seg_school_floor.get() if hasattr(self, "seg_school_floor") else self.config.get("school_floor", "Tầng 3")
            return f"Trường - {fl}"
        return "Nhà"

    def _refresh_school_floor_visibility(self):
        """Chỉ hiện thanh chọn tầng khi đang chọn mục Trường."""
        if not hasattr(self, "school_floor_frame"):
            return
        prof = self._ui_label_to_profile(self.seg_ip_profile.get()) if hasattr(self, "seg_ip_profile") else self.config.get("active_ip_profile", "Nhà")
        if prof == "Trường":
            if not self.school_floor_frame.winfo_ismapped():
                self.school_floor_frame.pack(fill="x", pady=(2, 4), after=self.seg_ip_profile)
        else:
            if self.school_floor_frame.winfo_ismapped():
                self.school_floor_frame.pack_forget()

    def _sync_web_bridge_inputs(self):
        if hasattr(self, "entry_esp_ip"):
            self.config["esp_lan_ip"] = self.entry_esp_ip.get().strip()
        if getattr(self, "web_bridge", None) is not None:
            self.web_bridge.configure(
                server_url=str(self.config.get("web_server_url", "") or ""),
                device_token=str(self.config.get("web_device_token", "") or ""),
                esp_lan_ip=str(self.config.get("esp_lan_ip", "") or ""),
                enable_direct_esp=bool(self.config.get("esp_edge_enabled", True)),
            )

    def _write_split_configs(self):
        public_cfg = copy.deepcopy(self.config)
        local_cfg = {
            "verify_code": str(public_cfg.get("verify_code", "") or ""),
            "web_server_url": str(public_cfg.get("web_server_url", "") or ""),
            "web_device_token": str(public_cfg.get("web_device_token", "") or ""),
            "esp_lan_ip": str(public_cfg.get("esp_lan_ip", "") or ""),
        }
        public_cfg["verify_code"] = ""
        public_cfg["web_server_url"] = ""
        public_cfg["esp_lan_ip"] = ""
        public_cfg.pop("web_device_token", None)
        with open(CONFIG_FILE, "w", encoding="utf-8") as f:
            json.dump(public_cfg, f, indent=4, ensure_ascii=False)
        with open(LOCAL_CONFIG_FILE, "w", encoding="utf-8") as f:
            json.dump(local_cfg, f, indent=4, ensure_ascii=False)

    def _persist_config_silent(self):
        try:
            if hasattr(self, "entry_code"):
                self.config["verify_code"] = self.entry_code.get().strip()
            self._sync_web_bridge_inputs()
            self._write_split_configs()
        except Exception:
            pass

    def _sync_active_profile_ip(self):
        """Đồng bộ IP trong ô nhập vào đúng profile/tầng đang chọn và cập nhật nhãn hiển thị."""
        ip_val = self.entry_ip.get().strip()
        prof = self._ui_label_to_profile(self.seg_ip_profile.get()) if hasattr(self, "seg_ip_profile") else self.config.get("active_ip_profile", "Nhà")
        presets = self.config.setdefault("ip_presets", copy.deepcopy(DEFAULT_IP_PRESETS))
        floor_ips = self.config.setdefault("school_floor_ips", copy.deepcopy(DEFAULT_SCHOOL_FLOORS))
        if prof == "Trường":
            fl = self.seg_school_floor.get() if hasattr(self, "seg_school_floor") else self.config.get("school_floor", "Tầng 3")
            self.config["school_floor"] = fl
            if ip_val:
                floor_ips[fl] = ip_val
                presets["Trường"] = ip_val
                self.config["camera_ip"] = ip_val
        else:
            if ip_val:
                presets["Nhà"] = ip_val
                self.config["camera_ip"] = ip_val
        self.config["active_ip_profile"] = prof
        self._update_ip_presets_summary()
        self._update_stream_info_label()

    def _update_ip_presets_summary(self):
        if hasattr(self, "lbl_ip_presets_summary"):
            presets = self.config.get("ip_presets", DEFAULT_IP_PRESETS)
            floor_ips = self.config.get("school_floor_ips", DEFAULT_SCHOOL_FLOORS)
            home_ip = presets.get("Nhà", DEFAULT_IP_PRESETS["Nhà"])
            fl = self.seg_school_floor.get() if hasattr(self, "seg_school_floor") else self.config.get("school_floor", "Tầng 3")
            fl_ip = floor_ips.get(fl, "") or "Chưa lưu (bấm Quét)"
            self.lbl_ip_presets_summary.configure(
                text=f"Nhà: {home_ip}  |  {fl}: {fl_ip}"
            )

    def _update_stream_info_label(self):
        if not hasattr(self, "lbl_stream_info"):
            return
        mode = self.seg_source.get() if hasattr(self, "seg_source") else "EZVIZ RTSP"
        if mode == "Webcam PC":
            self.lbl_stream_info.configure(text="Luồng: Webcam PC (Local)")
        else:
            ip = self.entry_ip.get().strip() if hasattr(self, "entry_ip") else self.config.get("camera_ip", "192.168.1.139")
            port = (self.entry_port.get().strip() or "554") if hasattr(self, "entry_port") else str(self.config.get("rtsp_port", 554))
            loc_tag = self._get_active_location_tag()
            self.lbl_stream_info.configure(text=f"[{loc_tag}] rtsp://{ip}:{port}/h264/ch1/main (1080p)")

    def on_ip_profile_change(self, ui_label: str):
        """Chuyển đổi giữa Nhà và Trường (chỉ cho đổi khi đã ngắt kết nối camera để tránh bấm nhầm làm lỗi luồng)."""
        if self.is_connected or getattr(self, "_is_connecting", False):
            if hasattr(self, "seg_ip_profile"):
                self.seg_ip_profile.set(self._profile_to_ui_label(self.config.get("active_ip_profile", "Nhà")))
            return

        new_prof = self._ui_label_to_profile(ui_label)
        old_prof = self.config.get("active_ip_profile", "Nhà")
        presets = self.config.setdefault("ip_presets", copy.deepcopy(DEFAULT_IP_PRESETS))
        floor_ips = self.config.setdefault("school_floor_ips", copy.deepcopy(DEFAULT_SCHOOL_FLOORS))

        # Lưu lại IP vừa gõ ở vị trí cũ trước khi chuyển
        curr_entry_ip = self.entry_ip.get().strip()
        if curr_entry_ip and old_prof != new_prof:
            if old_prof == "Trường":
                old_fl = self.config.get("school_floor", "Tầng 3")
                floor_ips[old_fl] = curr_entry_ip
                presets["Trường"] = curr_entry_ip
            else:
                presets["Nhà"] = curr_entry_ip

        self.config["active_ip_profile"] = new_prof
        if new_prof == "Trường":
            fl = self.seg_school_floor.get() if hasattr(self, "seg_school_floor") else self.config.get("school_floor", "Tầng 3")
            self.config["school_floor"] = fl
            target_ip = floor_ips.get(fl, "")
            if target_ip:
                presets["Trường"] = target_ip
        else:
            target_ip = presets.get("Nhà", DEFAULT_IP_PRESETS["Nhà"])

        self.config["camera_ip"] = target_ip
        self.entry_ip.delete(0, "end")
        if target_ip:
            self.entry_ip.insert(0, target_ip)

        self._refresh_school_floor_visibility()
        self._update_ip_presets_summary()
        self._update_stream_info_label()
        self._persist_config_silent()

    def on_school_floor_change(self, floor_label: str):
        """Chuyển nhanh IP giữa các tầng trong Trường (chỉ cho đổi khi đã ngắt kết nối camera)."""
        if self.is_connected or getattr(self, "_is_connecting", False):
            if hasattr(self, "seg_school_floor"):
                self.seg_school_floor.set(self.config.get("school_floor", "Tầng 3"))
            return

        floor_ips = self.config.setdefault("school_floor_ips", copy.deepcopy(DEFAULT_SCHOOL_FLOORS))
        presets = self.config.setdefault("ip_presets", copy.deepcopy(DEFAULT_IP_PRESETS))
        old_fl = self.config.get("school_floor", "Tầng 3")

        curr_entry_ip = self.entry_ip.get().strip()
        if curr_entry_ip and old_fl != floor_label and self.config.get("active_ip_profile") == "Trường":
            floor_ips[old_fl] = curr_entry_ip

        self.config["active_ip_profile"] = "Trường"
        self.config["school_floor"] = floor_label
        target_ip = floor_ips.get(floor_label, "")
        if target_ip:
            presets["Trường"] = target_ip
        self.config["camera_ip"] = target_ip

        self.entry_ip.delete(0, "end")
        if target_ip:
            self.entry_ip.insert(0, target_ip)

        self._update_ip_presets_summary()
        self._update_stream_info_label()
        self._persist_config_silent()

    def _apply_discovered_camera_ip(self, found_ip: str) -> str:
        """Áp dụng IP camera mới tìm được (qua MAC cố định SADP) vào đúng profile/tầng và lưu cấu hình."""
        presets = self.config.setdefault("ip_presets", copy.deepcopy(DEFAULT_IP_PRESETS))
        floor_ips = self.config.setdefault("school_floor_ips", copy.deepcopy(DEFAULT_SCHOOL_FLOORS))
        target_prof = "Trường" if found_ip.startswith("10.") else (
            "Nhà" if found_ip.startswith("192.168.") else self._ui_label_to_profile(self.seg_ip_profile.get())
        )
        self.config["active_ip_profile"] = target_prof
        self.config["camera_ip"] = found_ip
        presets[target_prof] = found_ip

        if target_prof == "Trường":
            matched_fl = self._match_school_floor_by_ip(found_ip, floor_ips)
            cur_fl = self.seg_school_floor.get() if hasattr(self, "seg_school_floor") else self.config.get("school_floor", "Tầng 3")
            target_fl = matched_fl or cur_fl
            floor_ips[target_fl] = found_ip
            self.config["school_floor"] = target_fl
            if hasattr(self, "seg_school_floor"):
                prev_st = self.seg_school_floor.cget("state")
                self.seg_school_floor.configure(state="normal")
                self.seg_school_floor.set(target_fl)
                self.seg_school_floor.configure(state=prev_st)
            loc_desc = f"Trường - {target_fl}"
        else:
            loc_desc = "Nhà"

        if hasattr(self, "seg_ip_profile"):
            prev_st = self.seg_ip_profile.cget("state")
            self.seg_ip_profile.configure(state="normal")
            self.seg_ip_profile.set(self._profile_to_ui_label(target_prof))
            self.seg_ip_profile.configure(state=prev_st)
        self._refresh_school_floor_visibility()
        if hasattr(self, "entry_ip"):
            prev_ip_st = self.entry_ip.cget("state")
            self.entry_ip.configure(state="normal")
            self.entry_ip.delete(0, "end")
            self.entry_ip.insert(0, found_ip)
            self.entry_ip.configure(state=prev_ip_st)
        self._update_ip_presets_summary()
        self._update_stream_info_label()
        self._persist_config_silent()
        return loc_desc

    def scan_camera_ip_async(self):
        """Quét tự động IP camera EZVIZ trên mạng Wi-Fi hiện tại qua SADP và lưu đúng Nhà / Tầng Trường."""
        if hasattr(self, "btn_scan_ip"):
            self.btn_scan_ip.configure(text="...", state="disabled")

        def _worker():
            try:
                port_int = int(self.entry_port.get().strip() or self.config.get("rtsp_port", "554"))
            except Exception:
                port_int = 554
            found_ip, model = discover_ezviz_camera_ip(timeout=2.2, rtsp_port=port_int)

            def _apply():
                if hasattr(self, "btn_scan_ip"):
                    self.btn_scan_ip.configure(text="Quét", state="normal")
                if found_ip:
                    loc_desc = self._apply_discovered_camera_ip(found_ip)
                    self.show_toast(
                        "Đã Tìm Thấy Camera",
                        f"Đã tìm thấy {model} tại IP: {found_ip}\nĐã cập nhật vào cấu hình [{loc_desc}]!"
                    )
                else:
                    self.show_toast(
                        "Không Tìm Thấy Camera",
                        "Không quét thấy camera EZVIZ nào trên mạng Wi-Fi hiện tại.\nHãy kiểm tra camera đã cắm nguồn và kết nối cùng Wi-Fi với máy tính."
                    )

            self._safe_after(0, _apply)

        self._ai_thread = threading.Thread(target=_worker, daemon=True)
        self._ai_thread.start()

    def _safe_after(self, delay_ms: int, fn):
        if not getattr(self, "is_app_running", True):
            return
        try:
            self.after(delay_ms, fn)
        except Exception:
            pass

    def save_config(self):
        self._sync_active_profile_ip()
        self._sync_web_bridge_inputs()
        port_raw = self.entry_port.get().strip() or "554"
        self.config["rtsp_port"] = int(port_raw) if port_raw.isdigit() else 554
        self.config["verify_code"] = self.entry_code.get().strip()
        self.config["stream_type"] = "main"
        self.config["source_mode"] = "rtsp" if self.seg_source.get() != "Webcam PC" else "webcam"
        self.config["enable_osd"] = bool(self.switch_osd.get())
        if hasattr(self, "switch_show_cable_wire"):
            self.config["show_cable_wire"] = bool(self.switch_show_cable_wire.get())
        if hasattr(self, "switch_show_car_detect"):
            self.config["show_car_detect"] = bool(self.switch_show_car_detect.get())
        if hasattr(self, "switch_show_charging_port"):
            self.config["show_charging_port"] = bool(self.switch_show_charging_port.get())
        if hasattr(self, "switch_show_ev_chargers"):
            self.config["show_ev_chargers"] = bool(self.switch_show_ev_chargers.get())
        if hasattr(self, "switch_auto_lock"):
            self.config["auto_lock"] = bool(self.switch_auto_lock.get())
        self.config["slots_locked"] = bool(getattr(self, "is_slots_locked", False))

        try:
            self._write_split_configs()
            loc_tag = self._get_active_location_tag()
            ip_val = self.config.get("camera_ip", "")
            self.show_toast("Thành công", f"Đã lưu cấu hình [{loc_tag}: {ip_val}] và đồng bộ SEPCS")
        except Exception as e:
            messagebox.showerror("Lỗi", f"Không thể lưu cấu hình: {e}")

    def load_slots(self):
        if os.path.exists(SLOTS_FILE):
            try:
                with open(SLOTS_FILE, "r", encoding="utf-8") as f:
                    data = json.load(f)
                    for k in DEFAULT_SLOTS:
                        if k in data:
                            pts = data[k].get("points", [])
                            if len(pts) == 4:
                                data[k]["points"] = order_quad_corners(pts, as_int=True)
                            data[k]["temp"] = DEFAULT_SLOTS[k]["temp"]
                            data[k]["status"] = DEFAULT_SLOTS[k]["status"]
                            data[k]["occupied"] = False
                            data[k]["alignment"] = "NONE"
                            data[k]["cable_state"] = "NONE"
                            data[k]["cable_connected"] = False
                            data[k]["cable_charger"] = None
                    return data
            except Exception:
                pass
        return copy.deepcopy(DEFAULT_SLOTS)

    def save_slots(self):
        try:
            serializable = {}
            for k, v in self.slots.items():
                serializable[k] = {
                    "points": v.get("points", []),
                    "temp": float(v.get("temp", 0.0) or 0.0),
                    "status": str(v.get("status", "STANDBY")),
                    "occupied": bool(v.get("occupied", False)),
                    "alignment": str(v.get("alignment", "NONE")),
                }
            with open(SLOTS_FILE, "w", encoding="utf-8") as f:
                json.dump(serializable, f, indent=4, ensure_ascii=False)
        except Exception:
            pass

    def load_ev_chargers(self):
        if os.path.exists(EV_CHARGERS_FILE):
            try:
                with open(EV_CHARGERS_FILE, "r", encoding="utf-8") as f:
                    return json.load(f)
            except Exception:
                pass
        return copy.deepcopy(DEFAULT_EV_CHARGERS)

    def save_ev_chargers(self):
        try:
            with open(EV_CHARGERS_FILE, "w", encoding="utf-8") as f:
                json.dump(self.ev_chargers, f, indent=4, ensure_ascii=False)
        except Exception:
            pass

    def load_barrier_config(self):
        slots_pts = {
            k: v.get("points", [])
            for k, v in (getattr(self, "slots", None) or {}).items()
            if len(v.get("points", [])) == 4
        }
        default_cfg = (
            get_default_barrier_config(slots_pts)
            if get_default_barrier_config is not None
            else {"enabled": True, "p1": [420, 75], "p2": [420, 295], "flip_side": False}
        )
        if os.path.exists(BARRIER_CONFIG_FILE):
            try:
                with open(BARRIER_CONFIG_FILE, "r", encoding="utf-8") as f:
                    loaded = json.load(f)
                if isinstance(loaded, dict):
                    default_cfg.update(loaded)
            except Exception:
                pass
        return default_cfg

    def save_barrier_config(self):
        try:
            cfg = self.barrier_controller.config if getattr(self, "barrier_controller", None) is not None else self.barrier_config
            with open(BARRIER_CONFIG_FILE, "w", encoding="utf-8") as f:
                json.dump(cfg, f, indent=4, ensure_ascii=False)
        except Exception:
            pass

    # ==================== AI AUTO-TRACKING CHẠY NỀN (ZERO-LAG) ====================
    def _clear_paused_detection_state(self, status_text: str, text_color: str = "#94a3b8"):
        """Xóa sạch trạng thái nhận diện tạm thời khi chưa thấy đối tượng hoặc bị vật cản che khuất."""
        for k in self.slots:
            if self.slots[k].get("status") not in ("WARN_OVERHEAT", "DANGER_OVERHEAT"):
                self.slots[k]["occupied"] = False
                self.slots[k]["alignment"] = "NONE"
                self.slots[k]["cable_state"] = "NONE"
                self.slots[k]["cable_connected"] = False
                self.slots[k]["cable_charger"] = None
                self.slots[k]["temp"] = 0.0
                self.slots[k]["status"] = "STANDBY"
                self.slots[k]["settling"] = False
                self.slots[k]["car_box"] = None
                self.slots[k]["car_quad"] = None
                self.slots[k]["car_bbox"] = None
                self.slots[k]["car_det_score"] = 0.0
                self.slots[k]["car_contour"] = None
                self.slots[k]["car_centroid"] = None
                self.slots[k]["car_slot_iou"] = 0.0
                self.slots[k]["car_in_slot_ratio"] = 0.0
                self.slots[k]["car_ang_dev"] = 0.0
        if hasattr(self, "lbl_ai_status"):
            self.lbl_ai_status.configure(text=status_text, text_color=text_color)
        self.update_telemetry_cards()

    def _publish_web_bridge_direct(
        self,
        committed_res: Dict[str, Any],
        slot_pts_dict: Dict[str, Any],
        live_frame: Any = None,
        *,
        occluded: bool = False,
        barrier_state: Any = None,
    ) -> None:
        """Đẩy trực tiếp kết quả đã chốt từ luồng AI sang SepcsWebBridge (KHÔNG phải chờ vòng lặp UI Tkinter)."""
        bridge = getattr(self, "web_bridge", None)
        if bridge is None:
            return
        if not (
            self.is_connected
            or bool(getattr(self, "demo_overrides", None))
            or bool(getattr(self, "var_pccc", False))
        ):
            return
        demo_ov = set(getattr(self, "demo_overrides", set()))
        payload_slots: Dict[str, Any] = {}
        for slot_name in ("Slot 1", "Slot 2", "Slot 3", "Slot 4"):
            base_info = self.slots.get(slot_name, {}) if isinstance(getattr(self, "slots", None), dict) else {}
            if slot_name in demo_ov:
                payload_slots[slot_name] = dict(base_info)
                continue
            r = committed_res.get(slot_name) if isinstance(committed_res, dict) else None
            if r is not None:
                is_occ = bool(r.get("occupied", False))
                align = str(r.get("alignment", "NONE") or "NONE") if is_occ else "NONE"
                c_state = str(r.get("cable_state", "NONE") or "NONE") if (is_occ and align == "ALIGNED") else "NONE"
                is_conn = (c_state == "CONNECTED")
                payload_slots[slot_name] = {
                    "points": slot_pts_dict.get(slot_name, base_info.get("points", [])),
                    "occupied": is_occ,
                    "alignment": align,
                    "cable_state": c_state,
                    "cable_connected": is_conn,
                    "cable_charger": r.get("cable_charger") if is_conn else None,
                    "car_det_score": float(r.get("det_score", r.get("confidence", 0.0))) if is_occ else 0.0,
                    "settling": bool(r.get("settling", False)),
                }
            else:
                payload_slots[slot_name] = dict(base_info)

        need_snap = (not occluded) and any(
            bool(info.get("occupied", False))
            and str(info.get("alignment", "NONE") or "NONE").upper() in ("TILTED", "MISALIGNED")
            for info in payload_slots.values()
        )
        if barrier_state is None:
            with self._barrier_lock:
                barrier_state = dict(self.latest_barrier_state) if isinstance(self.latest_barrier_state, dict) else None
        bridge.publish(
            payload_slots,
            is_locked=bool(self.is_slots_locked or demo_ov),
            occluded=bool(occluded),
            pccc_alarm=bool(getattr(self, "var_pccc", False)),
            gate_occupied=bool(getattr(self, "gate_occupied", False)),
            live_frame=(live_frame if need_snap else None),
            barrier_state=barrier_state,
        )

    def start_background_ai_thread(self):
        """Khởi động luồng AI chạy ngầm độc lập: Event-driven + Master ROI + Reducto Diff Gate + Direct WebBridge."""
        def _worker():
            prev_gray_small = None
            last_ai_frame_id = -1
            prev_has_aligned_car = False
            last_reported_waiting = None

            while self.is_app_running:
                if self.is_connected and self.stream_thread is not None:
                    # Tối ưu 3: Đọc trực tiếp từ VideoStreamThread qua frame_event (bỏ trễ 15ms UI canvas + bỏ ngủ cứng 80ms!)
                    frame_copy = None
                    if hasattr(self.stream_thread, "wait_if_new"):
                        got_new, f_new, new_fid = self.stream_thread.wait_if_new(last_ai_frame_id, timeout=0.02)
                        if got_new and f_new is not None:
                            frame_copy = f_new
                            last_ai_frame_id = new_fid
                    else:
                        with self._raw_frame_lock:
                            if self.current_raw_frame is not None:
                                curr_fid = getattr(self.stream_thread, "frame_id", -1)
                                if curr_fid != last_ai_frame_id:
                                    frame_copy = self.current_raw_frame.copy()
                                    last_ai_frame_id = curr_fid

                    if frame_copy is not None:
                        try:
                            # GIAI ĐOẠN 1 (CHƯA KHÓA): CHỈ NHẬN DIỆN & ĐẾM KHÓA KHI NHÌN THẤY ĐỦ 4 Ô ĐỐI TƯỢNG
                            if not self.is_slots_locked:
                                prev_has_aligned_car = False
                                if prev_gray_small is not None:
                                    prev_gray_small = None
                                if self.roi_pipeline is not None:
                                    self.roi_pipeline.reset()
                                if self.state_stabilizer is not None:
                                    with self._stabilizer_lock:
                                        self.state_stabilizer.reset()
                                with self._cable_osd_lock:
                                    self.detected_cables_osd = {
                                        "plug_markers": [],
                                        "plug_labels": [],
                                    }

                                scene_ok, _ = check_parking_scene_visible(frame_copy, None)
                                detected = (
                                    auto_detect_parking_slots(frame_copy, allow_fallback=False)
                                    if scene_ok else None
                                )
                                if detected and len(detected) == 4:
                                    self._target_missing_streak = 0
                                    self._scene_initialized = True
                                    self.scene_has_parking_lot = True
                                    last_reported_waiting = False
                                    self.after(0, lambda d=detected: self._process_calibration_frame(d))
                                    if self._is_ev_detection_enabled():
                                        detected_ev = auto_detect_ev_chargers(frame_copy, detected, allow_fallback=False)
                                        if detected_ev:
                                            self.after(0, lambda dev=detected_ev: self._apply_detected_ev_chargers(dev))
                                else:
                                    self._target_missing_streak += 1
                                    if (not self.has_detected_target) or (self._target_missing_streak >= 3):
                                        self.has_detected_target = False
                                        self.scene_has_parking_lot = False
                                        self._scene_initialized = True
                                        self.calib_start_time = None
                                        self.calib_stable_streak = 0
                                        self.prev_calib_slots = None
                                        self.calib_history_slots = []
                                        self.calib_history_ev = []
                                        if last_reported_waiting is not True:
                                            last_reported_waiting = True
                                            self.after(
                                                0,
                                                lambda: self._clear_paused_detection_state(
                                                    "● AI: Tạm dừng • Chưa thấy đối tượng sa bàn 4 ô"
                                                ),
                                            )
                                time.sleep(0.02)

                            # GIAI ĐOẠN 2 (ĐÃ KHÓA): TỐI ƯU MASTER ROI + REDUCTO DIFF GATE + DIRECT WEB BRIDGE
                            elif self.car_detector is not None and self.slots:
                                slot_pts_dict = {
                                    k: v.get("points", [])
                                    for k, v in self.slots.items()
                                    if len(v.get("points", [])) == 4
                                }
                                if slot_pts_dict:
                                    ev_pts_dict = {
                                        k: v.get("points", [])
                                        for k, v in self.ev_chargers.items()
                                        if len(v.get("points", [])) >= 4
                                    } if self.ev_chargers else {}

                                    h_f, w_f = frame_copy.shape[:2]
                                    gate_pts = (
                                        derive_gate_quad(slot_pts_dict, h_f, w_f, self.config.get("gate_points"))
                                        if derive_gate_quad is not None else None
                                    )
                                    now_mono = time.monotonic()

                                    if self.roi_pipeline is not None:
                                        # Chạy toàn bộ Tối ưu 1 & 2 (Master ROI + Reducto ROI Diff Gate) — KHÔNG sửa frame_copy hiển thị!
                                        with self._stabilizer_lock:
                                            committed_res, osd_payload, scene_ok, roi_prof = self.roi_pipeline.process_frame(
                                                frame_copy,
                                                slot_pts_dict,
                                                ev_pts_dict,
                                                self.state_stabilizer,
                                                now=now_mono,
                                                gate_pts=gate_pts,
                                            )

                                        prev_visible = self.scene_has_parking_lot
                                        if not self._scene_initialized:
                                            self._scene_initialized = True
                                            self.scene_has_parking_lot = scene_ok
                                            self._scene_absent_streak = 0 if scene_ok else 3
                                            self._scene_present_streak = 2 if scene_ok else 0
                                        elif scene_ok:
                                            self._scene_absent_streak = 0
                                            self._scene_present_streak += 1
                                            if not self.scene_has_parking_lot and self._scene_present_streak >= 2:
                                                self.scene_has_parking_lot = True
                                        else:
                                            self._scene_present_streak = 0
                                            self._scene_absent_streak += 1
                                            if self.scene_has_parking_lot and self._scene_absent_streak >= 3:
                                                self.scene_has_parking_lot = False

                                        if not self.scene_has_parking_lot:
                                            prev_has_aligned_car = False
                                            self.roi_pipeline.reset()
                                            if self.barrier_controller is not None:
                                                with self._barrier_lock:
                                                    self.barrier_controller.reset_tracking()
                                                    self.latest_barrier_state = self.barrier_controller._build_idle_result()
                                            if self.state_stabilizer is not None:
                                                with self._stabilizer_lock:
                                                    self.state_stabilizer.reset()
                                            if hasattr(self, "cable_detector") and self.cable_detector is not None:
                                                self.cable_detector.reset_port_anchors()
                                            with self._cable_osd_lock:
                                                self.detected_cables_osd = {
                                                    "connected": [],
                                                    "in_slot_unplugged": [],
                                                    "outside_unplugged": [],
                                                    "plug_markers": [],
                                                    "port_markers": [],
                                                    "plug_labels": [],
                                                }
                                            self._publish_web_bridge_direct({}, slot_pts_dict, None, occluded=True)
                                            if prev_visible or last_reported_waiting is not True:
                                                last_reported_waiting = True
                                                self.after(
                                                    0,
                                                    lambda: self._clear_paused_detection_state(
                                                        "CẢNH BÁO: VẬT CẢN CHE KHUẤT CAMERA!",
                                                        text_color="#f59e0b",
                                                    ),
                                                )
                                            time.sleep(0.04)
                                            continue

                                        if not scene_ok:
                                            continue

                                        if (not prev_visible) or last_reported_waiting is True:
                                            last_reported_waiting = False
                                            self.after(
                                                0,
                                                lambda: (
                                                    self.lbl_ai_status.configure(
                                                        text="● AI: ĐÃ KHÓA 4 Ô ĐỖ - ĐANG GIÁM SÁT XE",
                                                        text_color="#10b981",
                                                    ),
                                                    self.update_telemetry_cards(),
                                                ),
                                            )

                                        # Bước 2F: Nhận diện xe tự do quanh Barie & điều khiển đóng/mở tự động 2 chiều (Trước/Dưới/Sau barie)
                                        barrier_res = None
                                        if self.barrier_controller is not None:
                                            occ_slots_cnt = sum(
                                                1 for v in committed_res.values() if bool(v.get("occupied", False))
                                            )
                                            with self._barrier_lock:
                                                if bool(self.barrier_controller.config.get("auto_snap_zones_once", False)):
                                                    snap_res = self.barrier_controller.auto_detect_barrier_zones(
                                                        frame_copy, slot_pts_dict, ev_pts_dict, auto_lock=True
                                                    )
                                                    self.barrier_config = dict(self.barrier_controller.config)
                                                    self.save_barrier_config()
                                                    print(
                                                        f"[BARIE] Tu dong bam 2 o Truoc/Sau: "
                                                        f"Truoc={snap_res.get('found_before')}, Sau={snap_res.get('found_after')} (DA KHOA)"
                                                    )
                                                    self.after(0, self._sync_barrier_lock_ui)
                                                esp_gate_now = None
                                                if self._is_esp_edge_fresh():
                                                    _ed = self.latest_esp_edge_data or {}
                                                    _act = _ed.get("actuators") if isinstance(_ed.get("actuators"), dict) else {}
                                                    _g = str(_act.get("gate", "") or "").upper()
                                                    if _g in ("OPEN", "CLOSED"):
                                                        esp_gate_now = _g
                                                barrier_res = self.barrier_controller.update(
                                                    frame_copy,
                                                    slot_pts_dict,
                                                    ev_pts_dict,
                                                    occupied_slots_count=occ_slots_cnt,
                                                    pccc_alarm=bool(getattr(self, "var_pccc", False)),
                                                    now=now_mono,
                                                    esp_gate_state=esp_gate_now,
                                                )
                                                self.latest_barrier_state = barrier_res

                                        # Bước 2G: Tự động kiểm tra xê dịch Camera/Sa bàn (chỉ chạy lúc bãi trống 0 xe & barie trống, 6s/lần)
                                        # Nếu phát hiện sa bàn lệch >= 10px ổn định 2 nhịp liên tiếp -> tự động bám sát lại 4 ô + 2 trụ EV + Barie!
                                        bar_cars_cnt = 0
                                        if isinstance(barrier_res, dict):
                                            bar_cars_cnt = (
                                                int(barrier_res.get("beforeCount", 0) or 0)
                                                + int(barrier_res.get("underCount", 0) or 0)
                                                + int(barrier_res.get("afterCount", 0) or 0)
                                            )
                                        drift_interval = 0.8 if self._drift_confirm_streak > 0 else 6.0
                                        if (
                                            occ_slots_cnt == 0
                                            and bar_cars_cnt == 0
                                            and len(slot_pts_dict) == 4
                                            and (now_mono - self._last_drift_check_mono) >= drift_interval
                                        ):
                                            self._last_drift_check_mono = now_mono
                                            probe_slots = auto_detect_parking_slots(frame_copy, allow_fallback=False)
                                            if probe_slots and len(probe_slots) == 4:
                                                shift_px = self._compute_slots_mean_shift(slot_pts_dict, probe_slots)
                                                if shift_px >= 10.0:
                                                    stable_with_prev = (
                                                        self._pending_drift_slots is not None
                                                        and self._compute_slots_mean_shift(self._pending_drift_slots, probe_slots) <= 6.5
                                                    )
                                                    if stable_with_prev:
                                                        self._drift_confirm_streak += 1
                                                    else:
                                                        self._drift_confirm_streak = 1
                                                    self._pending_drift_slots = probe_slots

                                                    if self._drift_confirm_streak >= 2:
                                                        self._drift_confirm_streak = 0
                                                        self._pending_drift_slots = None
                                                        probe_ev = (
                                                            auto_detect_ev_chargers(frame_copy, probe_slots, allow_fallback=False)
                                                            if self._is_ev_detection_enabled()
                                                            else None
                                                        )
                                                        if self.barrier_controller is not None:
                                                            with self._barrier_lock:
                                                                self.barrier_controller.reproject_and_resnap_to_slots(
                                                                    frame_copy,
                                                                    probe_slots,
                                                                    probe_ev or ev_pts_dict,
                                                                    auto_lock=True,
                                                                )
                                                                self.barrier_config = dict(self.barrier_controller.config)
                                                                self.latest_barrier_state = self.barrier_controller._build_idle_result()
                                                        if self.roi_pipeline is not None:
                                                            self.roi_pipeline.reset()
                                                        print(
                                                            f"[AUTO-DRIFT] Phat hien camera xe dich ({shift_px:.1f}px) -> "
                                                            "tu dong bam sat lai 4 o do + 2 tru EV + Barie!"
                                                        )
                                                        self.after(
                                                            0,
                                                            lambda ps=probe_slots, pev=probe_ev, spx=shift_px: self._apply_auto_realigned_board(
                                                                ps, pev, spx
                                                            ),
                                                        )
                                                else:
                                                    self._drift_confirm_streak = 0
                                                    self._pending_drift_slots = None
                                            if barrier_res.get("enabled"):
                                                b_total = (
                                                    int(barrier_res.get("beforeCount", 0))
                                                    + int(barrier_res.get("underCount", 0))
                                                    + int(barrier_res.get("afterCount", 0))
                                                )
                                                self.gate_occupied = (b_total > 0)
                                        elif gate_pts is not None and float(roi_prof.get("gate_motion", 0.0)) < 0.06:
                                            # Fallback vùng Cổng chung cũ nếu không có barrier_controller
                                            g_res = self.car_detector.detect_slots_occupancy(
                                                frame_copy, {"Gate": gate_pts}
                                            )
                                            g_occ = bool(g_res.get("Gate", {}).get("occupied", False))
                                            if g_occ:
                                                self._gate_occ_streak = getattr(self, "_gate_occ_streak", 0) + 1
                                                self._gate_empty_streak = 0
                                                if self._gate_occ_streak >= 3:
                                                    self.gate_occupied = True
                                            else:
                                                self._gate_empty_streak = getattr(self, "_gate_empty_streak", 0) + 1
                                                self._gate_occ_streak = 0
                                                if self._gate_empty_streak >= 3:
                                                    self.gate_occupied = False

                                        with self._cable_osd_lock:
                                            self.detected_cables_osd = osd_payload

                                        # Tối ưu 4: Đẩy trực tiếp sang SepcsWebBridge ngay từ luồng AI (< 0.3ms, không chờ UI thread!)
                                        self._publish_web_bridge_direct(
                                            committed_res, slot_pts_dict, frame_copy, occluded=False, barrier_state=barrier_res
                                        )
                                        self.after(
                                            0,
                                            lambda o=committed_res, b=barrier_res: (
                                                self._apply_occupancy_results(o),
                                                self._update_barrier_status_label(b),
                                            ),
                                        )
                                        continue

                                    # Fallback pipeline cổ điển nếu không tải được ROILatencyPipeline
                                    scene_ok, _ = check_parking_scene_visible(frame_copy, slot_pts_dict)
                                    prev_visible = self.scene_has_parking_lot
                                    if not self._scene_initialized:
                                        self._scene_initialized = True
                                        self.scene_has_parking_lot = scene_ok
                                        self._scene_absent_streak = 0 if scene_ok else 3
                                        self._scene_present_streak = 2 if scene_ok else 0
                                    elif scene_ok:
                                        self._scene_absent_streak = 0
                                        self._scene_present_streak += 1
                                        if not self.scene_has_parking_lot and self._scene_present_streak >= 2:
                                            self.scene_has_parking_lot = True
                                    else:
                                        self._scene_present_streak = 0
                                        self._scene_absent_streak += 1
                                        if self.scene_has_parking_lot and self._scene_absent_streak >= 3:
                                            self.scene_has_parking_lot = False

                                    if not self.scene_has_parking_lot:
                                        prev_has_aligned_car = False
                                        if prev_gray_small is not None:
                                            prev_gray_small = None
                                        if self.state_stabilizer is not None:
                                            with self._stabilizer_lock:
                                                self.state_stabilizer.reset()
                                        if hasattr(self, "cable_detector") and self.cable_detector is not None:
                                            self.cable_detector.reset_port_anchors()
                                        with self._cable_osd_lock:
                                            self.detected_cables_osd = {
                                                "connected": [],
                                                "in_slot_unplugged": [],
                                                "outside_unplugged": [],
                                                "plug_markers": [],
                                                "port_markers": [],
                                                "plug_labels": [],
                                            }
                                        if prev_visible or last_reported_waiting is not True:
                                            last_reported_waiting = True
                                            self.after(
                                                0,
                                                lambda: self._clear_paused_detection_state(
                                                    "CẢNH BÁO: VẬT CẢN CHE KHUẤT CAMERA!",
                                                    text_color="#f59e0b",
                                                ),
                                            )
                                        time.sleep(0.08)
                                        continue

                                    if (not prev_visible) or last_reported_waiting is True:
                                        last_reported_waiting = False
                                        self.after(
                                            0,
                                            lambda: (
                                                self.lbl_ai_status.configure(
                                                    text="● AI: ĐÃ KHÓA 4 Ô ĐỖ - ĐANG GIÁM SÁT XE",
                                                    text_color="#10b981",
                                                ),
                                                self.update_telemetry_cards(),
                                            ),
                                        )

                                    ev_pts_dict = {
                                        k: v.get("points", [])
                                        for k, v in self.ev_chargers.items()
                                        if len(v.get("points", [])) >= 4
                                    } if self.ev_chargers else {}
                                    can_run_cable = (self.cable_detector is not None and bool(ev_pts_dict))

                                    cable_res = None
                                    cable_excl_mask = None

                                    # Bước 2A/2B:
                                    # - Nếu trước đó đã có xe trong ô (có thể đang cắm/rút dây sạc): lấy exclusion_mask để dây xanh không kéo lệch biên xe.
                                    # - Bài toán nhận diện CỔNG SẠC & SÚNG SẠC (verify_car_connections) vẫn CHỈ thực thi khi có xe đỗ đúng (ALIGNED).
                                    if prev_has_aligned_car and can_run_cable:
                                        cable_res = self.cable_detector.detect_cables(
                                            frame_copy, slot_pts_dict, ev_pts_dict
                                        )
                                        cable_excl_mask = cable_res.get("exclusion_mask")

                                    raw_res = self.car_detector.detect_slots_occupancy(
                                        frame_copy, slot_pts_dict, cable_mask=cable_excl_mask
                                    )

                                    aligned_slots_now = [
                                        s for s, r in raw_res.items()
                                        if r.get("occupied", False) and r.get("alignment", "NONE") == "ALIGNED"
                                    ]

                                    # Bước 2C: CHỈ thực thi bài toán nhận diện CỔNG SẠC & SÚNG SẠC khi có xe đã đỗ đúng vị trí (ALIGNED)
                                    if aligned_slots_now and can_run_cable:
                                        if cable_res is None:
                                            cable_res = self.cable_detector.detect_cables(
                                                frame_copy, slot_pts_dict, ev_pts_dict
                                            )
                                        cable_res = self.cable_detector.verify_car_connections(
                                            cable_res, raw_res, frame=frame_copy
                                        )
                                    else:
                                        # Không có xe nào đỗ đúng ô -> hủy hoàn toàn kết quả súng sạc / cổng sạc
                                        cable_res = None

                                    # Gắn trạng thái 3 mức + xác suất AI dây sạc CHỈ cho các ô xe đã đỗ đúng (ALIGNED)
                                    slot_cables_map = cable_res.get("slot_cables", {}) if cable_res else {}
                                    for s_name, r in raw_res.items():
                                        is_aligned_now = bool(r.get("occupied", False)) and (r.get("alignment", "NONE") == "ALIGNED")
                                        if not is_aligned_now:
                                            r["cable_state"] = "NONE"
                                            r["cable_connected"] = False
                                            r["cable_charger"] = None
                                            r["cable_confidence"] = 0.0
                                            r["cable_ai_prob"] = 0.0
                                            r["cable_in_slot"] = False
                                            r["cable_touches_car"] = False
                                            r["cable_plug_point"] = None
                                            r["cable_pin_visible"] = False
                                            r["cable_pin_disappeared"] = False
                                            continue
                                        cb = slot_cables_map.get(s_name, {})
                                        c_state = cb.get("state", "NONE")
                                        is_conn = (c_state == "CONNECTED")
                                        r["cable_state"] = c_state
                                        r["cable_connected"] = is_conn
                                        r["cable_charger"] = cb.get("charger") if is_conn else None
                                        r["cable_confidence"] = float(cb.get("confidence", 0.0)) if is_conn else 0.0
                                        r["cable_ai_prob"] = float(cb.get("ai_prob", 0.0))
                                        r["cable_in_slot"] = bool(cb.get("in_slot", c_state != "NONE"))
                                        r["cable_touches_car"] = bool(cb.get("plug_touches_car", is_conn))
                                        r["cable_plug_point"] = cb.get("plug_point")
                                        r["cable_pin_visible"] = bool(cb.get("pin_visible", False))
                                        r["cable_pin_disappeared"] = bool(cb.get("pin_disappeared", is_conn))

                                    # Bước 2D: Tính tỷ lệ chuyển động cục bộ cho từng ô trên ảnh thu nhỏ 1/4 (480x270)
                                    h_f, w_f = frame_copy.shape[:2]
                                    curr_gray_small = cv2.cvtColor(
                                        cv2.resize(frame_copy, (w_f // 4, h_f // 4), interpolation=cv2.INTER_AREA),
                                        cv2.COLOR_BGR2GRAY
                                    )
                                    motion_ratios = {}
                                    for slot_name in raw_res:
                                        m_ratio = 0.0
                                        pts = slot_pts_dict.get(slot_name, [])
                                        if prev_gray_small is not None and len(pts) == 4:
                                            xs = [p[0] // 4 for p in pts]
                                            ys = [p[1] // 4 for p in pts]
                                            x1 = max(0, min(xs))
                                            y1 = max(0, min(ys))
                                            x2 = min(curr_gray_small.shape[1], max(xs))
                                            y2 = min(curr_gray_small.shape[0], max(ys))
                                            if x2 > x1 and y2 > y1:
                                                diff_roi = cv2.absdiff(
                                                    curr_gray_small[y1:y2, x1:x2],
                                                    prev_gray_small[y1:y2, x1:x2]
                                                )
                                                m_ratio = float(np.mean(diff_roi > 20))
                                        motion_ratios[slot_name] = m_ratio

                                    # Bước 2D+: Phát hiện xe dừng tại vùng Cổng chung (Gate Zone) chống nhiễu lúc tay đang di chuyển
                                    if derive_gate_quad is not None and self.car_detector is not None:
                                        gate_pts = derive_gate_quad(
                                            slot_pts_dict, h_f, w_f, self.config.get("gate_points")
                                        )
                                        if gate_pts is not None:
                                            gate_m = 0.0
                                            if prev_gray_small is not None:
                                                gxs = [p[0] // 4 for p in gate_pts]
                                                gys = [p[1] // 4 for p in gate_pts]
                                                gx1, gy1 = max(0, min(gxs)), max(0, min(gys))
                                                gx2 = min(curr_gray_small.shape[1], max(gxs))
                                                gy2 = min(curr_gray_small.shape[0], max(gys))
                                                if gx2 > gx1 and gy2 > gy1:
                                                    gdiff = cv2.absdiff(
                                                        curr_gray_small[gy1:gy2, gx1:gx2],
                                                        prev_gray_small[gy1:gy2, gx1:gx2],
                                                    )
                                                    gate_m = float(np.mean(gdiff > 20))
                                            if gate_m < 0.06:
                                                g_res = self.car_detector.detect_slots_occupancy(
                                                    frame_copy, {"Gate": gate_pts}
                                                )
                                                g_occ = bool(g_res.get("Gate", {}).get("occupied", False))
                                                if g_occ:
                                                    self._gate_occ_streak = getattr(self, "_gate_occ_streak", 0) + 1
                                                    self._gate_empty_streak = 0
                                                    if self._gate_occ_streak >= 3:
                                                        self.gate_occupied = True
                                                else:
                                                    self._gate_empty_streak = getattr(self, "_gate_empty_streak", 0) + 1
                                                    self._gate_occ_streak = 0
                                                    if self._gate_empty_streak >= 3:
                                                        self.gate_occupied = False

                                    # Bước 2E: Lọc ổn định trạng thái đa tầng (Sliding Window + Hysteresis + Dwell + Motion Cooldown)
                                    now_mono = time.monotonic()
                                    if self.state_stabilizer is not None:
                                        with self._stabilizer_lock:
                                            committed_res = self.state_stabilizer.update(
                                                raw_res, motion_ratios=motion_ratios, now=now_mono
                                            )
                                            osd_payload = self.state_stabilizer.stabilize_cable_osd(
                                                cable_res, committed_res, now=now_mono
                                            )
                                    else:
                                        committed_res = raw_res
                                        osd_payload = {
                                            "connected": cable_res.get("connected_polylines", []) if cable_res else [],
                                            "in_slot_unplugged": cable_res.get("in_slot_unplugged_polylines", []) if cable_res else [],
                                            "outside_unplugged": cable_res.get("outside_unplugged_polylines", []) if cable_res else [],
                                            "plug_markers": cable_res.get("plug_markers", []) if cable_res else [],
                                            "port_markers": cable_res.get("port_markers", []) if cable_res else [],
                                            "plug_labels": [],
                                        }

                                    # Luôn đồng bộ OSD (tự xóa sạch cổng sạc / súng sạc khi không còn xe đỗ đúng ô!)
                                    with self._cable_osd_lock:
                                        self.detected_cables_osd = osd_payload

                                    prev_has_aligned_car = bool(aligned_slots_now) or any(
                                        v.get("occupied", False)
                                        for v in committed_res.values()
                                    )
                                    prev_gray_small = curr_gray_small
                                    self.after(0, lambda o=committed_res: self._apply_occupancy_results(o))
                        except Exception:
                            pass
                else:
                    prev_has_aligned_car = False
                    last_reported_waiting = None
                    self._scene_initialized = False
                    self.scene_has_parking_lot = False
                    self._scene_absent_streak = 0
                    self._scene_present_streak = 0
                    self._target_missing_streak = 0
                    if not self.is_slots_locked:
                        self.has_detected_target = False
                        self.calib_start_time = None
                        self.calib_stable_streak = 0
                    if prev_gray_small is not None:
                        prev_gray_small = None
                    if self.roi_pipeline is not None:
                        self.roi_pipeline.reset()
                    if self.state_stabilizer is not None:
                        with self._stabilizer_lock:
                            self.state_stabilizer.reset()
                    if hasattr(self, "cable_detector") and self.cable_detector is not None:
                        self.cable_detector.reset_port_anchors()
                    time.sleep(0.08)

        self._ai_thread = threading.Thread(target=_worker, daemon=True)
        self._ai_thread.start()

    def _process_calibration_frame(self, detected):
        """Xử lý frame trong giai đoạn căn chỉnh và tự động khóa sau 10s quét ổn định (CHỈ chạy khi nhìn thấy đủ 4 ô)."""
        if self.is_slots_locked:
            return

        now = time.time()
        first_acquire = not self.has_detected_target
        self.has_detected_target = True
        self.scene_has_parking_lot = True
        if self.calib_start_time is None:
            self.calib_start_time = now

        # 1. Cập nhật tọa độ 4 ô (bám thẳng ngay lần đầu nhìn thấy đối tượng, sau đó lọc mượt)
        self._apply_detected_slots(detected, force=first_acquire)

        # 2. Kiểm tra độ ổn định so với frame trước
        max_shift = 0.0
        if self.prev_calib_slots is not None and len(self.prev_calib_slots) == 4:
            for k in detected:
                if k in self.prev_calib_slots:
                    p1 = np.array(detected[k], dtype=np.float32)
                    p0 = np.array(self.prev_calib_slots[k], dtype=np.float32)
                    shift = float(np.mean(np.hypot(p1[:, 0] - p0[:, 0], p1[:, 1] - p0[:, 1])))
                    if shift > max_shift:
                        max_shift = shift

            # Nếu độ dịch chuyển < 6.0px (camera và sa bàn đứng yên)
            if max_shift < 6.0:
                self.calib_stable_streak += 1
                self.calib_history_slots.append(detected)
                if len(self.calib_history_slots) > 20:
                    self.calib_history_slots.pop(0)
            else:
                # Nếu có di chuyển lớn (> 6.0px), người dùng đang chỉnh camera hoặc sa bàn
                self.calib_stable_streak = 1
                self.calib_history_slots = [detected]
                # Gia hạn thêm thời gian: đảm bảo có ít nhất 2s ổn định sau lần di chuyển cuối
                self.calib_start_time = max(self.calib_start_time, now - 1.0)
        else:
            self.calib_stable_streak = 1
            self.calib_history_slots = [detected]

        self.prev_calib_slots = detected

        elapsed = now - self.calib_start_time
        remaining = max(0, int(round(self.calib_duration_target - elapsed)))

        auto_lock_enabled = getattr(self, "switch_auto_lock", None) is None or self.switch_auto_lock.get()
        if auto_lock_enabled:
            self.lbl_ai_status.configure(
                text=f"● AI: Đang quét ổn định 4 ô đỗ... [Còn {remaining}s / {int(self.calib_duration_target)}s] (Ổn định: {self.calib_stable_streak} frame)",
                text_color="#f59e0b"
            )
            # Tự động khóa sau đủ 3s quét VÀ có ít nhất 6 frame liên tục đứng yên
            if elapsed >= self.calib_duration_target and self.calib_stable_streak >= 6:
                # Áp dụng trung vị (median) tọa độ các frame ổn định để triệt tiêu frame nhiễu ngoại lai và áp thẳng không qua deadzone
                if len(self.calib_history_slots) >= 3:
                    smoothed_slots = {}
                    for s_name in detected:
                        all_pts = [np.array(d[s_name], dtype=np.float32) for d in self.calib_history_slots if s_name in d]
                        if all_pts:
                            med_pts = np.median(all_pts, axis=0)
                            smoothed_slots[s_name] = np.round(med_pts).astype(int).tolist()
                    if len(smoothed_slots) == 4:
                        self._apply_detected_slots(smoothed_slots, force=True)
                if len(self.calib_history_ev) >= 2:
                    r_vec_b, u_vec_b = self._get_board_axes()
                    smoothed_ev = {}
                    for ev_name in ["Trụ sạc EV 1", "Trụ sạc EV 2"]:
                        all_ev_pts = [
                            np.array(order_quad_corners(d[ev_name], right_vec=r_vec_b, up_vec=u_vec_b), dtype=np.float32)
                            for d in self.calib_history_ev
                            if ev_name in d and len(d[ev_name]) == 4
                        ]
                        if all_ev_pts:
                            # Dùng trung vị (median) theo hệ trục chuẩn của sa bàn để triệt tiêu nhiễu ngoại lai ở mọi góc xoay
                            smoothed_ev[ev_name] = np.round(np.median(all_ev_pts, axis=0)).astype(int).tolist()
                    if smoothed_ev:
                        self._apply_detected_ev_chargers(smoothed_ev, force=True)
                self.lock_slots(auto=True)
        else:
            self.lbl_ai_status.configure(
                text="● AI: Đang bám khung liên tục (Chưa khóa)",
                text_color="#38bdf8"
            )
    def recalibrate_slots(self):
        """Nhận diện lại vị trí đỗ xe khi thay đổi vị trí camera hoặc di chuyển sa bàn (chỉ đếm khóa khi thấy đối tượng)"""
        self.is_slots_locked = False
        self.has_detected_target = False
        self.scene_has_parking_lot = False
        self._target_missing_streak = 0
        self.calib_stable_streak = 0
        self.calib_start_time = None
        self.calib_duration_target = 3.0
        self.calib_history_slots = []
        self.calib_history_ev = []
        self.prev_calib_slots = None
        if hasattr(self, "demo_overrides"):
            self.demo_overrides.clear()
        for k in self.slots:
            self.slots[k]["occupied"] = False
            self.slots[k]["alignment"] = "NONE"
            self.slots[k]["cable_state"] = "NONE"
            self.slots[k]["cable_connected"] = False
            self.slots[k]["cable_charger"] = None
            self.slots[k]["temp"] = 0.0
            self.slots[k]["status"] = "STANDBY"
        if hasattr(self, "state_stabilizer") and self.state_stabilizer is not None:
            with self._stabilizer_lock:
                self.state_stabilizer.reset()
        if hasattr(self, "cable_detector") and self.cable_detector is not None:
            self.cable_detector.reset_port_anchors()
        if hasattr(self, "_cable_osd_lock"):
            with self._cable_osd_lock:
                self.detected_cables_osd = {"plug_markers": [], "plug_labels": []}
        self.update_telemetry_cards()
        if hasattr(self, "btn_lock_toggle"):
            self.btn_lock_toggle.configure(
                text="KHÓA VỊ TRÍ 4 Ô NGAY",
                fg_color="#d97706",
                hover_color="#b45309"
            )
        self.lbl_ai_status.configure(
            text="● AI: Đang chờ thấy đối tượng sa bàn 4 ô để quét & khóa...",
            text_color="#f59e0b"
        )
        self.show_toast(
            "Quét Ổn Định 3 Giây",
            "Hệ thống sẽ tự động bắt 4 ô sa bàn và khóa sau 3 giây ổn định!"
        )
        if self.current_raw_frame is not None:
            def _scan_now():
                try:
                    with self._raw_frame_lock:
                        if self.current_raw_frame is None:
                            return
                        frame_copy = self.current_raw_frame.copy()
                    scene_ok, _ = check_parking_scene_visible(frame_copy, None)
                    if not scene_ok:
                        return
                    detected = auto_detect_parking_slots(frame_copy, allow_fallback=False)
                    if detected and len(detected) == 4:
                        self.after(0, lambda d=detected: self._process_calibration_frame(d))
                        if self._is_ev_detection_enabled():
                            detected_ev = auto_detect_ev_chargers(frame_copy, detected, allow_fallback=False)
                            if detected_ev:
                                self.after(0, lambda dev=detected_ev: self._apply_detected_ev_chargers(dev))
                except Exception:
                    pass
            threading.Thread(target=_scan_now, daemon=True).start()

    @staticmethod
    def _compute_slots_mean_shift(slots_a, slots_b):
        """Tính độ lệch trung bình (px) giữa 2 bộ tọa độ 4 ô đỗ đã chuẩn hóa."""
        if not isinstance(slots_a, dict) or not isinstance(slots_b, dict):
            return 0.0
        dists = []
        for idx in range(1, 5):
            k = f"Slot {idx}"
            pa = slots_a.get(k)
            pb = slots_b.get(k)
            if not pa or not pb or len(pa) != 4 or len(pb) != 4:
                return 0.0
            aa = np.asarray(order_quad_corners(pa), dtype=np.float32)
            bb = np.asarray(order_quad_corners(pb), dtype=np.float32)
            dists.append(float(np.mean(np.linalg.norm(aa - bb, axis=1))))
        return float(np.mean(dists)) if dists else 0.0

    def _sync_barrier_to_current_slots_if_needed(self, force_resnap=False):
        """Đồng bộ Barie (P1->P2 + TRƯỚC/GIỮA/SAU) theo 4 ô đỗ hiện tại bằng Homography nếu camera xê dịch hoặc chưa có mốc."""
        if self.barrier_controller is None:
            return
        slot_pts_dict = {
            k: v.get("points", []) for k, v in (getattr(self, "slots", None) or {}).items() if len(v.get("points", [])) == 4
        }
        if len(slot_pts_dict) != 4:
            return
        ev_pts_dict = {
            k: v.get("points", []) for k, v in (getattr(self, "ev_chargers", None) or {}).items() if len(v.get("points", [])) >= 4
        }
        anchor = self.barrier_controller.config.get("slot_anchor_ref")
        ref_slots = anchor.get("slots") if isinstance(anchor, dict) else None
        shift_px = self._compute_slots_mean_shift(ref_slots, slot_pts_dict) if isinstance(ref_slots, dict) else 999.0

        with self._raw_frame_lock:
            frame_raw = self.current_raw_frame.copy() if self.current_raw_frame is not None else None

        if ref_slots is None:
            # Chưa có mốc Homography -> lưu mốc hiện tại gắn với 4 ô (không làm xê dịch vị trí Barie đang khóa!)
            with self._barrier_lock:
                g_cur = self.barrier_controller.get_geometry(STD_WIDTH, STD_HEIGHT, slots_pts=slot_pts_dict, ev_pts=ev_pts_dict)
                self.barrier_controller._update_slot_anchor_ref(slot_pts_dict, g_cur)
                self.barrier_config = dict(self.barrier_controller.config)
            self.save_barrier_config()
            return

        if (shift_px >= 5.0 or force_resnap) and frame_raw is not None:
            with self._barrier_lock:
                self.barrier_controller.reproject_and_resnap_to_slots(
                    frame_raw, slot_pts_dict, ev_pts_dict, auto_lock=True
                )
                self.barrier_config = dict(self.barrier_controller.config)
                self.latest_barrier_state = self.barrier_controller._build_idle_result()
            self.save_barrier_config()
            self._sync_barrier_lock_ui()
            print(f"[BARIE-SYNC] Tu dong chieu Homography & bam lai Barie theo 4 o moi (lech {shift_px:.1f}px)!")

    def _apply_auto_realigned_board(self, new_slots, new_ev, shift_px):
        """Áp dụng kết quả tự căn chỉnh toàn bộ 4 ô + 2 trụ EV + Barie khi phát hiện camera xê dịch."""
        for k, pts in (new_slots or {}).items():
            if k in self.slots and len(pts) == 4:
                self.slots[k]["points"] = order_quad_corners(pts, as_int=True)
        if new_ev:
            self._apply_detected_ev_chargers(new_ev, force=True)
        self.save_slots()
        self.save_ev_chargers()
        self.save_barrier_config()
        self._sync_barrier_lock_ui()
        self.lbl_ai_status.configure(
            text=f"● AI: Đã tự căn chỉnh lại (camera lệch {shift_px:.0f}px) — ĐÃ KHÓA",
            text_color="#10b981",
        )
        self.update_telemetry_cards()

    def lock_slots(self, auto=False):
        """Khóa cứng vị trí 4 ô đỗ và chuyển hoàn toàn sang chế độ giám sát xe (chỉ khóa khi đã thấy đối tượng)"""
        if not auto and self.is_connected and (not self.has_detected_target or not self.scene_has_parking_lot):
            self.show_toast(
                "Chưa Thấy Đối Tượng",
                "Camera hiện chưa nhìn thấy sa bàn 4 ô đỗ. Chỉ có thể khóa khi đã nhận diện thấy đối tượng!"
            )
            return
        self.is_slots_locked = True
        self.has_detected_target = True
        self.scene_has_parking_lot = True
        self._scene_initialized = True
        self._drift_confirm_streak = 0
        self._pending_drift_slots = None
        self._last_drift_check_mono = time.monotonic()
        self.save_slots()
        self.save_ev_chargers()
        self._sync_barrier_to_current_slots_if_needed(force_resnap=False)
        if hasattr(self, "btn_lock_toggle"):
            self.btn_lock_toggle.configure(
                text="VỊ TRÍ ĐÃ KHÓA (BẤM ĐỂ MỞ)",
                fg_color="#059669",
                hover_color="#047857"
            )
        self.lbl_ai_status.configure(
            text=f"● AI: ĐÃ KHÓA 4 Ô ĐỖ - ĐANG GIÁM SÁT XE",
            text_color="#10b981"
        )
        self.update_telemetry_cards()
        if not auto:
            self.show_toast(
                "Đã Khóa Vị Trí 4 Ô",
                "Vị trí 4 ô đỗ đã được cố định 100% (Khóa thủ công). Bắt đầu nhận diện xe vào đỗ & kiểm tra đỗ lệch!"
            )

    def unlock_slots(self):
        """Mở khóa để căn chỉnh lại vị trí 4 ô khi thay đổi góc camera hoặc di chuyển sa bàn"""
        self.is_slots_locked = False
        self.has_detected_target = False
        self.scene_has_parking_lot = False
        self._target_missing_streak = 0
        self.calib_stable_streak = 0
        self.prev_calib_slots = None
        self.calib_start_time = None
        self.calib_duration_target = 3.0
        self.calib_history_slots = []
        self.calib_history_ev = []
        if hasattr(self, "demo_overrides"):
            self.demo_overrides.clear()
        for k in self.slots:
            self.slots[k]["occupied"] = False
            self.slots[k]["alignment"] = "NONE"
            self.slots[k]["cable_state"] = "NONE"
            self.slots[k]["cable_connected"] = False
            self.slots[k]["cable_charger"] = None
            self.slots[k]["temp"] = 0.0
            self.slots[k]["status"] = "STANDBY"
        if hasattr(self, "state_stabilizer") and self.state_stabilizer is not None:
            with self._stabilizer_lock:
                self.state_stabilizer.reset()
        if hasattr(self, "cable_detector") and self.cable_detector is not None:
            self.cable_detector.reset_port_anchors()
        if hasattr(self, "_cable_osd_lock"):
            with self._cable_osd_lock:
                self.detected_cables_osd = {"plug_markers": [], "plug_labels": []}
        self.update_telemetry_cards()
        if hasattr(self, "btn_lock_toggle"):
            self.btn_lock_toggle.configure(
                text="KHÓA VỊ TRÍ 4 Ô NGAY",
                fg_color="#d97706",
                hover_color="#b45309"
            )
        self.lbl_ai_status.configure(
            text="● AI: Đang chờ thấy đối tượng sa bàn 4 ô để quét & khóa...",
            text_color="#f59e0b"
        )
        self.show_toast(
            "Mở Khóa Căn Chỉnh",
            "Đã mở khóa! Khi camera nhìn thấy đủ 4 ô sa bàn, hệ thống sẽ tự động quét ổn định 3s và khóa."
        )

    def toggle_lock_slots(self):
        if self.is_slots_locked:
            self.unlock_slots()
        else:
            self.lock_slots(auto=False)

    def _apply_occupancy_results(self, occ_res):
        """Cập nhật kết quả nhận diện đỗ xe & trạng thái kết nối đầu giắc sạc (chỉ chạy khi đã khóa vị trí)."""
        if not self.is_slots_locked:
            return
        changed = False
        demo_ovr = getattr(self, "demo_overrides", set())
        for slot_name, res in occ_res.items():
            if slot_name in self.slots:
                if slot_name in demo_ovr:
                    continue
                is_occ = res.get("occupied", False)
                align = res.get("alignment", "ALIGNED" if is_occ else "NONE")
                conf = res.get("confidence", 0.0)
                is_settling = res.get("settling", False)
                is_aligned = bool(is_occ) and (align == "ALIGNED")
                c_state = res.get("cable_state", "NONE") if is_aligned else "NONE"
                is_cable_conn = (c_state == "CONNECTED") and is_aligned
                cable_charger = res.get("cable_charger") if is_cable_conn else None

                old_occ = self.slots[slot_name].get("occupied")
                old_align = self.slots[slot_name].get("alignment")
                old_settling = self.slots[slot_name].get("settling", False)
                old_c_state = self.slots[slot_name].get("cable_state", "NONE")
                old_charger = self.slots[slot_name].get("cable_charger")

                self.slots[slot_name]["settling"] = is_settling
                self.slots[slot_name]["occupied"] = is_occ
                self.slots[slot_name]["alignment"] = align
                self.slots[slot_name]["car_confidence"] = conf
                new_car_box = res.get("car_box") if is_occ else None
                old_car_box = self.slots[slot_name].get("car_box")
                if new_car_box is not None and len(new_car_box) == 4 and old_car_box is not None and len(old_car_box) == 4:
                    a_new = np.asarray(new_car_box, dtype=np.float32)
                    a_old = np.asarray(old_car_box, dtype=np.float32)
                    mean_shift = float(np.mean(np.hypot(a_new[:, 0] - a_old[:, 0], a_new[:, 1] - a_old[:, 1])))
                    if mean_shift < 2.0:
                        new_car_box = old_car_box
                    elif mean_shift < 25.0:
                        new_car_box = np.round(0.72 * a_old + 0.28 * a_new).astype(int).tolist()
                self.slots[slot_name]["car_box"] = new_car_box
                new_car_quad = res.get("car_quad") if is_occ else None
                old_car_quad = self.slots[slot_name].get("car_quad")
                if new_car_quad is not None and len(new_car_quad) == 4 and old_car_quad is not None and len(old_car_quad) == 4:
                    q_new = np.asarray(new_car_quad, dtype=np.float32)
                    q_old = np.asarray(old_car_quad, dtype=np.float32)
                    q_shift = float(np.mean(np.hypot(q_new[:, 0] - q_old[:, 0], q_new[:, 1] - q_old[:, 1])))
                    if q_shift < 2.0:
                        new_car_quad = old_car_quad
                    elif q_shift < 28.0:
                        new_car_quad = np.round(0.72 * q_old + 0.28 * q_new).astype(int).tolist()
                self.slots[slot_name]["car_quad"] = new_car_quad
                new_det_score = float(res.get("det_score", conf)) if is_occ else 0.0
                old_det_score = float(self.slots[slot_name].get("car_det_score", 0.0))
                if is_occ and old_det_score > 0.0 and abs(new_det_score - old_det_score) < 0.18:
                    new_det_score = 0.78 * old_det_score + 0.22 * new_det_score
                self.slots[slot_name]["car_det_score"] = new_det_score
                new_car_bbox = res.get("car_bbox") if is_occ else None
                old_car_bbox = self.slots[slot_name].get("car_bbox")
                if new_car_bbox is not None and len(new_car_bbox) == 4 and old_car_bbox is not None and len(old_car_bbox) == 4:
                    b_new = np.asarray(new_car_bbox, dtype=np.float32)
                    b_old = np.asarray(old_car_bbox, dtype=np.float32)
                    b_shift = float(np.mean(np.abs(b_new - b_old)))
                    if b_shift < 2.0:
                        new_car_bbox = old_car_bbox
                    elif b_shift < 28.0:
                        new_car_bbox = np.round(0.72 * b_old + 0.28 * b_new).astype(int).tolist()
                self.slots[slot_name]["car_bbox"] = new_car_bbox
                self.slots[slot_name]["car_contour"] = (
                    (res.get("full_contour") if res.get("full_contour") is not None else res.get("contour"))
                    if is_occ else None
                )
                new_cent = res.get("centroid") if is_occ else None
                old_cent = self.slots[slot_name].get("car_centroid")
                if new_cent is not None and old_cent is not None:
                    d_c = float(np.hypot(new_cent[0] - old_cent[0], new_cent[1] - old_cent[1]))
                    if d_c < 2.0:
                        new_cent = old_cent
                    elif d_c < 25.0:
                        new_cent = [0.72 * old_cent[0] + 0.28 * new_cent[0], 0.72 * old_cent[1] + 0.28 * new_cent[1]]
                self.slots[slot_name]["car_centroid"] = new_cent
                self.slots[slot_name]["car_slot_iou"] = float(res.get("car_slot_iou", 0.0)) if is_occ else 0.0
                self.slots[slot_name]["car_in_slot_ratio"] = float(res.get("car_in_slot_ratio", 0.0)) if is_occ else 0.0
                self.slots[slot_name]["car_ang_dev"] = float(res.get("ang_dev", 0.0)) if is_occ else 0.0
                self.slots[slot_name]["cable_state"] = c_state
                self.slots[slot_name]["cable_connected"] = is_cable_conn
                self.slots[slot_name]["cable_charger"] = cable_charger

                # Chỉ chuyển trạng thái ĐÃ CẮM (PLUGGED) khi dây sạc xanh đã cắm vào xe đỗ đúng vị trí (chưa phải đang sạc điện!)
                current_status = self.slots[slot_name].get("status", "STANDBY")
                current_temp = self.slots[slot_name].get("temp", 0.0) or 0.0
                if current_status not in ["WARN_OVERHEAT", "DANGER_OVERHEAT", "CHARGING"]:
                    if is_occ and is_cable_conn and align == "ALIGNED":
                        self.slots[slot_name]["status"] = "PLUGGED"
                    elif current_temp <= 0.0:
                        self.slots[slot_name]["status"] = "STANDBY"
                        self.slots[slot_name]["temp"] = 0.0
                elif current_status == "CHARGING" and not (is_occ and is_cable_conn and align == "ALIGNED") and current_temp <= 0.0:
                    self.slots[slot_name]["status"] = "STANDBY"
                    self.slots[slot_name]["temp"] = 0.0

                if (
                    old_occ != is_occ
                    or old_align != align
                    or old_settling != is_settling
                    or old_c_state != c_state
                    or old_charger != cable_charger
                ):
                    changed = True

        if changed:
            self.update_telemetry_cards()

    def _get_board_axes(self):
        """Trả về hệ trục (right_vec, up_vec) của sa bàn từ 4 ô chữ P để chuẩn hóa 4 đỉnh EV ở mọi góc xoay 0°..360°."""
        try:
            if hasattr(self, "slots") and all(
                s in self.slots and len(self.slots[s].get("points", [])) == 4
                for s in ("Slot 1", "Slot 2", "Slot 3", "Slot 4")
            ):
                c1 = np.mean(np.array(self.slots["Slot 1"]["points"], dtype=np.float32), axis=0)
                c4 = np.mean(np.array(self.slots["Slot 4"]["points"], dtype=np.float32), axis=0)
                r_vec = c4 - c1
                rn = float(np.linalg.norm(r_vec))
                if rn > 10.0:
                    r_vec = r_vec / rn
                    u_vec = np.array([r_vec[1], -r_vec[0]], dtype=np.float32)
                    return r_vec, u_vec
        except Exception:
            pass
        return None, None

    def _apply_detected_ev_chargers(self, detected_ev, force: bool = False):
        if not hasattr(self, "ev_chargers") or not self.ev_chargers:
            self.ev_chargers = copy.deepcopy(DEFAULT_EV_CHARGERS)
        if not hasattr(self, "_ev_candidate_cache"):
            self._ev_candidate_cache = {}
            self._ev_candidate_count = {}
        r_vec_b, u_vec_b = self._get_board_axes()
        if not self.is_slots_locked and detected_ev:
            self.calib_history_ev.append(detected_ev)
            if len(self.calib_history_ev) > 15:
                self.calib_history_ev.pop(0)
        for k, new_pts in detected_ev.items():
            if len(new_pts) == 4:
                new_pts = order_quad_corners(new_pts, right_vec=r_vec_b, up_vec=u_vec_b, as_int=True)
            if force or k not in self.ev_chargers:
                self.ev_chargers[k] = {"points": new_pts, "status": "ONLINE"}
                self._ev_candidate_cache[k] = None
                self._ev_candidate_count[k] = 0
                continue
            old_pts = self.ev_chargers[k].get("points", [])
            if len(old_pts) == 4 and len(new_pts) == 4:
                old_pts = order_quad_corners(old_pts, right_vec=r_vec_b, up_vec=u_vec_b, as_int=True)
                dists = [np.hypot(old_pts[i][0] - new_pts[i][0], old_pts[i][1] - new_pts[i][1]) for i in range(4)]
                mean_dist = float(np.mean(dists))
                if mean_dist < 2.0:
                    self._ev_candidate_cache[k] = None
                    self._ev_candidate_count[k] = 0
                    continue
                elif mean_dist < 45.0:
                    smoothed = [
                        [
                            int(round(0.65 * old_pts[i][0] + 0.35 * new_pts[i][0])),
                            int(round(0.65 * old_pts[i][1] + 0.35 * new_pts[i][1])),
                        ]
                        for i in range(4)
                    ]
                    self.ev_chargers[k]["points"] = smoothed
                    self._ev_candidate_cache[k] = None
                    self._ev_candidate_count[k] = 0
                else:
                    # Bước nhảy lớn (>= 45px): yêu cầu 2 frame liên tiếp xác nhận giống nhau mới cập nhật (chống giật đột ngột)
                    prev_cand = self._ev_candidate_cache.get(k)
                    if prev_cand is not None and len(prev_cand) == 4:
                        cand_dist = float(np.mean([
                            np.hypot(prev_cand[i][0] - new_pts[i][0], prev_cand[i][1] - new_pts[i][1])
                            for i in range(4)
                        ]))
                        if cand_dist < 18.0:
                            self._ev_candidate_count[k] = self._ev_candidate_count.get(k, 0) + 1
                        else:
                            self._ev_candidate_cache[k] = new_pts
                            self._ev_candidate_count[k] = 1
                    else:
                        self._ev_candidate_cache[k] = new_pts
                        self._ev_candidate_count[k] = 1

                    if self._ev_candidate_count.get(k, 0) >= 2:
                        self.ev_chargers[k]["points"] = new_pts
                        self._ev_candidate_cache[k] = None
                        self._ev_candidate_count[k] = 0
            else:
                self.ev_chargers[k]["points"] = new_pts

    def _apply_detected_slots(self, detected, force: bool = False):
        for k in detected:
            if k in self.slots:
                raw_new_pts = detected[k]
                if len(raw_new_pts) == 4:
                    raw_new_pts = order_quad_corners(raw_new_pts, as_int=True)
                if force:
                    self.slots[k]["points"] = raw_new_pts
                    self._slot_candidate_cache[k] = None
                    self._slot_candidate_count[k] = 0
                    continue
                old_pts = self.slots[k]["points"]
                if len(old_pts) == 4 and len(raw_new_pts) == 4:
                    old_pts = order_quad_corners(old_pts, as_int=True)
                    self.slots[k]["points"] = old_pts
                    new_pts = raw_new_pts

                    dists = [np.hypot(old_pts[i][0] - new_pts[i][0], old_pts[i][1] - new_pts[i][1]) for i in range(4)]
                    mean_dist = float(np.mean(dists))

                    if mean_dist < 1.5:
                        continue
                    elif mean_dist < 55.0:
                        smoothed = []
                        for i in range(4):
                            sx = int(round(0.55 * old_pts[i][0] + 0.45 * new_pts[i][0]))
                            sy = int(round(0.55 * old_pts[i][1] + 0.45 * new_pts[i][1]))
                            smoothed.append([sx, sy])
                        self.slots[k]["points"] = smoothed
                        self._slot_candidate_cache[k] = None
                        self._slot_candidate_count[k] = 0
                    else:
                        prev_cand = self._slot_candidate_cache.get(k)
                        if prev_cand is not None and len(prev_cand) == 4:
                            cand_dist = float(np.mean([np.hypot(prev_cand[i][0] - new_pts[i][0], prev_cand[i][1] - new_pts[i][1]) for i in range(4)]))
                            if cand_dist < 20.0:
                                self._slot_candidate_count[k] = self._slot_candidate_count.get(k, 0) + 1
                            else:
                                self._slot_candidate_cache[k] = new_pts
                                self._slot_candidate_count[k] = 1
                        else:
                            self._slot_candidate_cache[k] = new_pts
                            self._slot_candidate_count[k] = 1

                        if self._slot_candidate_count.get(k, 0) >= 2:
                            self.slots[k]["points"] = new_pts
                            self._slot_candidate_cache[k] = None
                            self._slot_candidate_count[k] = 0
                else:
                    self.slots[k]["points"] = raw_new_pts
        self.lbl_ai_status.configure(text="● AI: Bám vạch sa bàn + EV Car ONNX", text_color="#10b981")

    def run_ai_auto_detect_now(self):
        """Kích hoạt AI quét và khóa ngay 4 ô chữ P + 2 trụ sạc EV trên luồng 1080p"""
        if self.current_raw_frame is None:
            messagebox.showwarning("Cảnh báo", "Vui lòng kết nối Camera trước khi kích hoạt AI.")
            return

        def _task():
            try:
                with self._raw_frame_lock:
                    if self.current_raw_frame is None:
                        return
                    frame_copy = self.current_raw_frame.copy()
                scene_ok, _ = check_parking_scene_visible(frame_copy, None)
                detected = (
                    auto_detect_parking_slots(frame_copy, allow_fallback=False)
                    if scene_ok else None
                )
                detected_ev = (
                    auto_detect_ev_chargers(frame_copy, detected, allow_fallback=False)
                    if (detected and len(detected) == 4 and self._is_ev_detection_enabled())
                    else None
                )
                if detected and len(detected) == 4:
                    def _update_ui():
                        for k in detected:
                            if k in self.slots:
                                pts = detected[k]
                                self.slots[k]["points"] = order_quad_corners(pts, as_int=True) if len(pts) == 4 else pts
                        if detected_ev:
                            self._apply_detected_ev_chargers(detected_ev, force=True)
                        self.has_detected_target = True
                        self.scene_has_parking_lot = True
                        self._scene_initialized = True
                        self.lock_slots(auto=False)
                        self.update_telemetry_cards()
                    self.after(0, _update_ui)
                else:
                    def _notify_retry():
                        self.lbl_ai_status.configure(
                            text="● AI: Chưa thấy trọn vẹn viền 4 ô - hãy để trống sa bàn rồi thử lại",
                            text_color="#f59e0b"
                        )
                        self.show_toast(
                            "Chưa Bao Trọn 4 Ô",
                            "AI đã tự loại bỏ khung hình bị khuất/không bám trọn viền 4 ô. Hãy giữ trống 4 ô chữ P và thử quét lại!"
                        )
                    self.after(0, _notify_retry)
            except Exception as e:
                self.after(0, lambda err=e: messagebox.showerror("Lỗi AI", f"Không thể nhận diện tự động: {err}"))

        self.lbl_ai_status.configure(text="● AI: Đang quét tìm 4 ô đỗ...", text_color="#f59e0b")
        threading.Thread(target=_task, daemon=True).start()

    def reset_to_default_slots(self):
        """Khôi phục tọa độ chuẩn mặc định và mở khóa để căn chỉnh lại"""
        self.slots = copy.deepcopy(DEFAULT_SLOTS)
        self.save_slots()
        self.unlock_slots()
        self.lbl_ai_status.configure(text="● AI: Đã khôi phục 4 ô chuẩn (Chưa khóa)", text_color="#38bdf8")
        self.show_toast("Khôi phục", "Đã nạp lại tọa độ chuẩn 1080p và mở khóa để camera tự động căn chỉnh lại!")
        self.update_telemetry_cards()

    def build_rtsp_url(self):
        mode = self.seg_source.get()
        if mode == "Webcam PC":
            return 0
        else:
            ip = self.entry_ip.get().strip()
            port = self.entry_port.get().strip() or "554"
            code = urllib.parse.quote(self.entry_code.get().strip(), safe="")
            return f"rtsp://admin:{code}@{ip}:{port}/h264/ch1/main"

    # ==================== THIẾT KẾ GIAO DIỆN CUSTOMTKINTER ====================
    def setup_ui(self):
        self.grid_rowconfigure(1, weight=1)
        self.grid_columnconfigure(0, weight=1)

        # 1. THANH HEADER
        self.setup_header()

        # 2. KHU VỰC NỘI DUNG CHÍNH (CỐ ĐỊNH KÍCH THƯỚC SIDEBAR ĐỂ KHÔNG BỊ CO GIÃN)
        self.content_frame = ctk.CTkFrame(self, fg_color="transparent")
        self.content_frame.grid(row=1, column=0, sticky="nsew", padx=14, pady=(0, 12))
        self.content_frame.grid_rowconfigure(0, weight=1)
        
        # Cột 0 (Video): Tự động giãn tối đa
        self.content_frame.grid_columnconfigure(0, weight=1)
        # Cột 1 (Sidebar): CỐ ĐỊNH CHÍNH XÁC 350px (Tuyệt đối không bị kéo giãn khi đổi tab)
        self.content_frame.grid_columnconfigure(1, weight=0, minsize=380)

        # Cột trái: Khung hiển thị Video + Thẻ trạng thái 4 ô đỗ
        self.setup_left_panel()

        # Cột phải: Bảng điều khiển Sidebar cố định kích thước
        self.setup_right_sidebar()

    def setup_header(self):
        self.header_frame = ctk.CTkFrame(self, height=58, corner_radius=0, fg_color=("#ffffff", "#18181b"))
        self.header_frame.grid(row=0, column=0, sticky="ew", padx=0, pady=(0, 8))
        self.header_frame.grid_columnconfigure(1, weight=1)

        # Logo & Tiêu đề
        brand_frame = ctk.CTkFrame(self.header_frame, fg_color="transparent")
        brand_frame.grid(row=0, column=0, padx=16, pady=8, sticky="w")

        title_lbl = ctk.CTkLabel(
            brand_frame,
            text="SMART EV PARKING & CHARGING SAFETY",
            font=ctk.CTkFont(size=15, weight="bold"),
            text_color=("#059669", "#22c55e")
        )
        title_lbl.pack(side="left", padx=(0, 8))

        # Trạng thái giữa Header
        status_center = ctk.CTkFrame(self.header_frame, fg_color="transparent")
        status_center.grid(row=0, column=1, padx=10, pady=8)

        self.lbl_clock = ctk.CTkLabel(
            status_center,
            text="--:--:--",
            font=ctk.CTkFont(size=13, weight="normal"),
            text_color=("#64748b", "#94a3b8")
        )
        self.lbl_clock.pack(side="left", padx=10)

        self.lbl_header_status = ctk.CTkLabel(
            status_center,
            text="● Chưa kết nối",
            font=ctk.CTkFont(size=13, weight="bold"),
            text_color="#ef4444"
        )
        self.lbl_header_status.pack(side="left", padx=10)

        # Nút tiện ích góc phải (Chuyển giao diện 1 chạm + Chụp ảnh + Thư mục)
        actions_frame = ctk.CTkFrame(self.header_frame, fg_color="transparent")
        actions_frame.grid(row=0, column=2, padx=16, pady=8, sticky="e")

        self._theme_mode = "Dark"
        self._icon_moon, self._icon_sun = self._create_theme_icons()
        self.btn_theme_toggle = ctk.CTkButton(
            actions_frame,
            text="",
            image=self._icon_moon,
            width=36,
            height=32,
            corner_radius=8,
            fg_color=("#e2e8f0", "#27272a"),
            hover_color=("#cbd5e1", "#3f3f46"),
            command=self.toggle_theme
        )
        self.btn_theme_toggle.pack(side="left", padx=4)

        btn_snap = ctk.CTkButton(
            actions_frame,
            text="Chụp ảnh",
            width=96,
            height=32,
            corner_radius=8,
            font=ctk.CTkFont(size=12, weight="bold"),
            fg_color="#0284c7",
            hover_color="#0369a1",
            command=self.take_snapshot
        )
        btn_snap.pack(side="left", padx=4)

        btn_folder = ctk.CTkButton(
            actions_frame,
            text="Thư mục",
            width=85,
            height=32,
            corner_radius=8,
            font=ctk.CTkFont(size=12, weight="bold"),
            fg_color=("#e2e8f0", "#27272a"),
            text_color=("#1e293b", "#e4e4e7"),
            hover_color=("#cbd5e1", "#3f3f46"),
            command=self.open_snapshot_dir
        )
        btn_folder.pack(side="left", padx=4)

    def setup_left_panel(self):
        left_container = ctk.CTkFrame(self.content_frame, fg_color="transparent")
        left_container.grid(row=0, column=0, sticky="nsew", padx=(0, 10), pady=0)
        left_container.grid_rowconfigure(0, weight=1)
        left_container.grid_columnconfigure(0, weight=1)

        # Card Video Player
        self.video_card = ctk.CTkFrame(
            left_container,
            corner_radius=12,
            fg_color=("#f8fafc", "#09090b"),
            border_width=1,
            border_color=("#e2e8f0", "#27272a")
        )
        self.video_card.grid(row=0, column=0, sticky="nsew", padx=0, pady=(0, 8))
        self.video_card.grid_rowconfigure(1, weight=1)
        self.video_card.grid_columnconfigure(0, weight=1)

        # Thanh tiêu đề trên video
        video_top_bar = ctk.CTkFrame(self.video_card, height=36, corner_radius=8, fg_color=("#f1f5f9", "#18181b"))
        video_top_bar.grid(row=0, column=0, sticky="ew", padx=8, pady=(8, 4))
        video_top_bar.grid_columnconfigure(0, weight=1)

        init_loc = self._get_active_location_tag()
        init_ip = self.config.get("camera_ip", "192.168.1.139")
        init_port = self.config.get("rtsp_port", 554)
        self.lbl_stream_info = ctk.CTkLabel(
            video_top_bar,
            text=f"[{init_loc}] rtsp://{init_ip}:{init_port}/h264/ch1/main (1080p)",
            font=ctk.CTkFont(size=12, weight="bold"),
            text_color=("#334155", "#94a3b8")
        )
        self.lbl_stream_info.pack(side="left", padx=10)

        self.lbl_res_pill = ctk.CTkLabel(
            video_top_bar,
            text="1920x1080 Full HD",
            font=ctk.CTkFont(size=11, weight="bold"),
            fg_color="#0369a1",
            text_color="#ffffff",
            corner_radius=6,
            padx=8,
            pady=1
        )
        self.lbl_res_pill.pack(side="right", padx=(4, 8), pady=3)

        self.lbl_fps_pill = ctk.CTkLabel(
            video_top_bar,
            text="FPS: 0.0",
            font=ctk.CTkFont(size=11, weight="bold"),
            fg_color=("#e2e8f0", "#27272a"),
            text_color=("#0f172a", "#38bdf8"),
            corner_radius=6,
            padx=8,
            pady=1
        )
        self.lbl_fps_pill.pack(side="right", padx=4, pady=3)

        # Canvas hiển thị Video (chuẩn 16:9, nền đen sâu) — hỗ trợ click 2 điểm vẽ vạch Barie trực tiếp
        self.video_canvas = tk.Canvas(self.video_card, bg="#020617", highlightthickness=0)
        self.video_canvas.grid(row=1, column=0, sticky="nsew", padx=8, pady=4)
        self.video_canvas.bind("<Button-1>", self._on_canvas_click)
        self.video_canvas.bind("<Motion>", self._on_canvas_motion)
        self.video_canvas.bind("<Button-3>", self._on_canvas_right_click)

        # Thanh trạng thái dưới video
        video_bot_bar = ctk.CTkFrame(self.video_card, height=32, corner_radius=8, fg_color=("#f1f5f9", "#18181b"))
        video_bot_bar.grid(row=2, column=0, sticky="ew", padx=8, pady=(4, 8))

        self.lbl_ai_status = ctk.CTkLabel(
            video_bot_bar,
            text="● AI: ĐÃ KHÓA 4 Ô ĐỖ - ĐANG GIÁM SÁT XE" if self.is_slots_locked else "● AI: Sẵn sàng tự động bám vạch 4 ô chữ P",
            font=ctk.CTkFont(size=12, weight="bold"),
            text_color="#10b981"
        )
        self.lbl_ai_status.pack(side="left", padx=10, pady=3)

        self.lbl_quality_note = ctk.CTkLabel(
            video_bot_bar,
            text="Zero-Touch Snap • Sai số viền < 5.5px",
            font=ctk.CTkFont(size=11),
            text_color=("#64748b", "#94a3b8")
        )
        self.lbl_quality_note.pack(side="right", padx=10, pady=3)

        # THANH XÁC THỰC CẢM BIẾN ESP32 <-> CAMERA AI (KHOẢNG CÁCH + NHIỆT ĐỘ + BÁO LỖI TỨC THÌ)
        self.esp_sensor_bar = ctk.CTkFrame(
            left_container,
            height=34,
            corner_radius=8,
            fg_color=("#fef3c7", "#292014"),
            border_width=1,
            border_color=("#f59e0b", "#78350f"),
        )
        self.esp_sensor_bar.grid(row=1, column=0, sticky="ew", padx=0, pady=(0, 6))
        self.lbl_esp_sensor_report = ctk.CTkLabel(
            self.esp_sensor_bar,
            text="CHƯA KẾT NỐI ESP32 (:18892) — Chưa nhận dữ liệu khoảng cách (HC-SR04) & nhiệt độ (DS18B20)",
            font=ctk.CTkFont(size=11, weight="bold"),
            text_color=("#b45309", "#fbbf24"),
            anchor="w",
        )
        self.lbl_esp_sensor_report.pack(fill="x", padx=10, pady=5)

        # 4 THẺ TELEMETRY TRẠNG THÁI Ô ĐỖ
        self.setup_telemetry_cards(left_container)

    def setup_telemetry_cards(self, parent):
        self.telemetry_frame = ctk.CTkFrame(parent, height=102, fg_color="transparent")
        self.telemetry_frame.grid(row=2, column=0, sticky="ew", padx=0, pady=0)
        for i in range(4):
            self.telemetry_frame.grid_columnconfigure(i, weight=1)

        self.slot_cards = {}
        slot_defaults = [
            ("Slot 1", "A01", "Trống", "--.-°C", "-- cm", "#94a3b8"),
            ("Slot 2", "A02", "Trống", "--.-°C", "-- cm", "#94a3b8"),
            ("Slot 3", "A03", "Trống", "--.-°C", "-- cm", "#94a3b8"),
            ("Slot 4", "A04", "Trống", "--.-°C", "-- cm", "#94a3b8"),
        ]

        for i, (name, slot_code, status_text, temp_str, dist_str, col) in enumerate(slot_defaults):
            card = ctk.CTkFrame(
                self.telemetry_frame,
                corner_radius=10,
                fg_color=("#ffffff", "#18181b"),
                border_width=1,
                border_color=("#e2e8f0", "#27272a")
            )
            card.grid(row=0, column=i, sticky="ew", padx=(0 if i == 0 else 6), pady=0)

            top_r = ctk.CTkFrame(card, fg_color="transparent")
            top_r.pack(fill="x", padx=10, pady=(6, 1))
            lbl_title = ctk.CTkLabel(
                top_r,
                text=f"{name} [P]",
                font=ctk.CTkFont(size=12, weight="bold"),
                text_color=col
            )
            lbl_title.pack(side="left")

            lbl_esp_tag = ctk.CTkLabel(
                top_r,
                text=f"{slot_code} • CHỜ ESP",
                font=ctk.CTkFont(size=10, weight="bold"),
                text_color="#94a3b8"
            )
            lbl_esp_tag.pack(side="right")

            lbl_status = ctk.CTkLabel(
                card,
                text=status_text,
                font=ctk.CTkFont(size=11),
                text_color=("#334155", "#cbd5e1")
            )
            lbl_status.pack(anchor="w", padx=10, pady=0)

            row_sens = ctk.CTkFrame(card, fg_color="transparent")
            row_sens.pack(fill="x", padx=10, pady=(2, 2))

            lbl_temp = ctk.CTkLabel(
                row_sens,
                text=temp_str,
                font=ctk.CTkFont(size=12, weight="bold"),
                text_color=col
            )
            lbl_temp.pack(side="left")

            lbl_dist = ctk.CTkLabel(
                row_sens,
                text=dist_str,
                font=ctk.CTkFont(size=12, weight="bold"),
                text_color=("#0284c7", "#38bdf8")
            )
            lbl_dist.pack(side="right")

            prog = ctk.CTkProgressBar(card, height=6, corner_radius=4, progress_color=col)
            prog.pack(fill="x", padx=10, pady=(2, 7))
            prog.set(0.0)

            self.slot_cards[name] = {
                "card": card,
                "lbl_title": lbl_title,
                "lbl_esp_tag": lbl_esp_tag,
                "lbl_status": lbl_status,
                "lbl_temp": lbl_temp,
                "lbl_dist": lbl_dist,
                "prog": prog
            }

    def update_telemetry_cards(self):
        camera_obstructed = (
            self.is_connected
            and self.is_slots_locked
            and (not getattr(self, "scene_has_parking_lot", False))
        )
        waiting_target = (
            self.is_connected
            and (not self.is_slots_locked)
            and (
                (not getattr(self, "has_detected_target", False))
                or (not getattr(self, "scene_has_parking_lot", False))
            )
        )
        for name, info in self.slots.items():
            if name in self.slot_cards:
                temp = info.get("temp", 30.0)
                status = info.get("status", "STANDBY")
                occupied = info.get("occupied", False)
                align = info.get("alignment", "NONE")
                c_state = info.get("cable_state", "CONNECTED" if info.get("cable_connected", False) else "NONE")
                cable_conn = (c_state == "CONNECTED") and occupied
                cable_in_slot = (c_state == "IN_SLOT_UNPLUGGED")
                cable_charger = info.get("cable_charger")
                ev_short = cable_charger[-4:] if cable_charger else "EV"

                is_settling = info.get("settling", False)
                if status == "DANGER_OVERHEAT" or (temp and temp >= 60.0):
                    col = "#ef4444"
                    txt = "Nguy hiểm cháy!"
                    temp_txt = f"{temp:.1f}°C"
                    prog_val = min(1.0, max(0.0, temp / 80.0))
                elif status == "WARN_OVERHEAT" or (temp and temp >= 40.0):
                    col = "#f59e0b"
                    txt = "Cảnh báo T°"
                    temp_txt = f"{temp:.1f}°C"
                    prog_val = min(1.0, max(0.0, temp / 80.0))
                elif camera_obstructed:
                    col = "#f59e0b"
                    txt = "Vật cản che khuất"
                    temp_txt = "--.-°C"
                    prog_val = 0.0
                elif waiting_target:
                    col = "#64748b"
                    txt = "Chờ thấy đối tượng..."
                    temp_txt = "--.-°C"
                    prog_val = 0.0
                elif status == "CHARGING":
                    col = "#10b981"
                    txt = f"Đang sạc ({ev_short})" if cable_conn else "Đang sạc: Chuẩn"
                    temp_txt = f"{temp:.1f}°C" if (temp and temp > 0) else "--.-°C"
                    prog_val = min(1.0, max(0.0, temp / 80.0)) if (temp and temp > 0) else 0.35
                elif status == "PLUGGED" or (occupied and align == "ALIGNED" and cable_conn):
                    col = "#10b981"
                    txt = f"Đã cắm dây ({ev_short})"
                    temp_txt = f"{temp:.1f}°C" if (temp and temp > 0) else "--.-°C"
                    prog_val = min(1.0, max(0.0, temp / 80.0)) if (temp and temp > 0) else 0.0
                elif is_settling:
                    col = "#94a3b8"
                    txt = "Trống"
                    temp_txt = "--.-°C"
                    prog_val = 0.0
                else:
                    if not occupied:
                        if cable_in_slot:
                            col = "#f59e0b"
                            txt = "Dây trong ô • Chưa kết nối"
                        else:
                            col = "#94a3b8"
                            txt = "Trống • Chưa đưa dây vào ô"
                        temp_txt = "--.-°C"
                        prog_val = 0.0
                    elif align == "MISALIGNED":
                        col = "#ef4444"
                        if cable_conn:
                            txt = f"Đỗ lệch • Đã kết nối dây ({ev_short})"
                        elif cable_in_slot:
                            txt = "Đỗ lệch • Dây trong ô chưa kết nối"
                        else:
                            txt = "Đỗ lệch • Chưa đưa dây vào ô"
                        temp_txt = f"{temp:.1f}°C" if (temp and temp > 0) else "--.-°C"
                        prog_val = min(1.0, max(0.0, temp / 80.0)) if (temp and temp > 0) else 0.0
                    elif align == "TILTED":
                        col = "#f59e0b"
                        if cable_conn:
                            txt = f"Đỗ chéo • Đã kết nối dây ({ev_short})"
                        elif cable_in_slot:
                            txt = "Đỗ chéo • Dây trong ô chưa kết nối"
                        else:
                            txt = "Đỗ chéo • Chưa đưa dây vào ô"
                        temp_txt = f"{temp:.1f}°C" if (temp and temp > 0) else "--.-°C"
                        prog_val = min(1.0, max(0.0, temp / 80.0)) if (temp and temp > 0) else 0.0
                    else:
                        if cable_in_slot:
                            col = "#38bdf8"
                            txt = "Dây đã vào ô • Chưa kết nối"
                        else:
                            col = "#10b981"
                            txt = "Đỗ đúng • Chưa đưa dây vào ô"
                        temp_txt = f"{temp:.1f}°C" if (temp and temp > 0) else "--.-°C"
                        prog_val = min(1.0, max(0.0, temp / 80.0)) if (temp and temp > 0) else 0.0

                widgets = self.slot_cards[name]
                slot_idx_num = name[-1] if name and name[-1].isdigit() else "1"
                slot_code = f"A0{slot_idx_num}"
                esp_live = self._is_esp_edge_fresh()
                esp_dist = info.get("esp_dist_cm")
                esp_ultra_ok = info.get("esp_ultra_ok")
                esp_temp_c = info.get("esp_temp_c")
                esp_temp_ok = info.get("esp_temp_ok")
                esp_temp_active = bool(info.get("esp_temp_active", False))

                # Hiển thị trực tiếp Nhiệt độ (DS18B20) + Khoảng cách (HC-SR04) từ bắt tay biên ESP32 <-> Camera
                has_sensor_fault = False
                if esp_live:
                    # 1. Nhiệt độ DS18B20
                    if esp_temp_ok is False:
                        temp_disp = "T: LỖI"
                        temp_col = "#ef4444"
                        has_sensor_fault = True
                    elif esp_temp_c is not None:
                        temp_disp = f"{esp_temp_c:.1f}°C"
                        temp_col = "#ef4444" if esp_temp_c >= 60.0 else ("#f59e0b" if esp_temp_c >= 40.0 else "#10b981")
                        prog_val = min(1.0, max(0.0, esp_temp_c / 80.0))
                    elif esp_temp_active:
                        temp_disp = "T: MẤT"
                        temp_col = "#ef4444"
                        has_sensor_fault = True
                    else:
                        temp_disp = "T: --"
                        temp_col = "#f59e0b"
                        has_sensor_fault = True

                    # 2. Khoảng cách HC-SR04 (phân biệt rõ LỖI PHẦN CỨNG vs NGOÀI PHẠM VI >200cm!)
                    esp_ultra_oor = bool(info.get("esp_ultra_oor", False))
                    if esp_ultra_ok is False or esp_dist is None or esp_dist <= 0.0:
                        dist_disp = "SA: LỖI"
                        dist_col = "#ef4444"
                        has_sensor_fault = True
                    elif esp_ultra_oor or esp_dist >= 199.5:
                        dist_disp = ">200cm"
                        dist_col = "#94a3b8"
                    else:
                        dist_disp = f"{esp_dist:.1f}cm"
                        dist_col = "#10b981" if esp_dist <= 5.0 else "#38bdf8"

                    esp_tag_txt = f"{slot_code} • LỖI CB!" if has_sensor_fault else f"{slot_code} • ESP OK"
                    esp_tag_col = "#ef4444" if has_sensor_fault else "#10b981"
                    border_col = ("#ef4444", "#dc2626") if has_sensor_fault else ("#e2e8f0", "#27272a")
                else:
                    temp_disp = temp_txt if temp_txt != "--.-°C" else "--.-°C"
                    temp_col = col
                    dist_disp = "-- cm"
                    dist_col = "#64748b"
                    esp_tag_txt = f"{slot_code} • CHỜ ESP"
                    esp_tag_col = "#f59e0b"
                    border_col = ("#e2e8f0", "#27272a")

                widgets["card"].configure(border_color=border_col)
                widgets["lbl_title"].configure(text_color=col)
                if "lbl_esp_tag" in widgets:
                    widgets["lbl_esp_tag"].configure(text=esp_tag_txt, text_color=esp_tag_col)
                widgets["lbl_status"].configure(text=txt)
                widgets["lbl_temp"].configure(text=temp_disp, text_color=temp_col)
                if "lbl_dist" in widgets:
                    widgets["lbl_dist"].configure(text=dist_disp, text_color=dist_col)
                widgets["prog"].configure(progress_color=temp_col if esp_live else col)
                widgets["prog"].set(prog_val)

        if getattr(self, "web_bridge", None) is not None and (
            self.is_connected
            or bool(getattr(self, "demo_overrides", None))
            or bool(getattr(self, "var_pccc", False))
        ):
            need_snap = any(
                bool(info.get("occupied", False))
                and str(info.get("alignment", "NONE") or "NONE").upper() in ("TILTED", "MISALIGNED")
                for info in self.slots.values()
            )
            live_cam_frame = None
            if need_snap and not camera_obstructed:
                with self._raw_frame_lock:
                    # Luôn lấy đúng khung hình sống đang ghi trực tiếp từ Camera RTSP (không trễ 1 frame OSD)
                    live_cam_frame = self.current_raw_frame if self.current_raw_frame is not None else self.current_osd_frame
            with self._barrier_lock:
                cur_barrier = dict(self.latest_barrier_state) if isinstance(self.latest_barrier_state, dict) else None
            self.web_bridge.publish(
                self.slots,
                is_locked=bool(self.is_slots_locked or getattr(self, "demo_overrides", None)),
                occluded=bool(camera_obstructed),
                pccc_alarm=bool(getattr(self, "var_pccc", False)),
                gate_occupied=bool(getattr(self, "gate_occupied", False)),
                live_frame=live_cam_frame,
                barrier_state=cur_barrier,
            )

    def _is_esp_edge_fresh(self) -> bool:
        last_rx = float(getattr(self, "_esp_last_rx_mono", 0.0) or 0.0)
        return (
            isinstance(getattr(self, "latest_esp_edge_data", None), dict)
            and last_rx > 0.0
            and (time.monotonic() - last_rx) <= 12.0
        )

    def _refresh_esp_sensor_diagnostics(self):
        """Xác thực khoảng cách (HC-SR04), nhiệt độ (DS18B20) & khí (MQ-135) từ ESP32 và báo cáo ngay mọi cảm biến lỗi/không trả về."""
        bar = getattr(self, "esp_sensor_bar", None)
        lbl = getattr(self, "lbl_esp_sensor_report", None)
        fresh = self._is_esp_edge_fresh()
        edge = getattr(getattr(self, "web_bridge", None), "edge_link", None)
        snap = edge.snapshot() if edge is not None else {}
        esp_ip = str(snap.get("espIp") or (self.latest_esp_edge_data or {}).get("localIp") or "").strip()
        rtt_ms = snap.get("lastRttMs")
        rtt_txt = f" • {rtt_ms:.1f}ms" if isinstance(rtt_ms, (int, float)) else ""

        if not fresh:
            msg = "CHƯA KẾT NỐI ESP32 (:18892) — Chưa nhận được dữ liệu khoảng cách (HC-SR04) & nhiệt độ (DS18B20)"
            self._esp_sensor_report = {"paired": False, "faults": ["Chưa kết nối ESP32"], "summary": msg}
            if bar is not None:
                bar.configure(fg_color=("#fef3c7", "#292014"), border_color=("#f59e0b", "#78350f"))
            if lbl is not None:
                lbl.configure(text=msg, text_color=("#b45309", "#fbbf24"))
            return

        esp_data = self.latest_esp_edge_data or {}
        faults = []
        ultra_ok_cnt = 0
        temp_ok_cnt = 0
        slot_pairs = [("Slot 1", "A01"), ("Slot 2", "A02"), ("Slot 3", "A03"), ("Slot 4", "A04")]

        for s_name, s_code in slot_pairs:
            s_info = self.slots.get(s_name, {})
            d_val = s_info.get("esp_dist_cm")
            u_ok = s_info.get("esp_ultra_ok")
            t_val = s_info.get("esp_temp_c")
            t_ok = s_info.get("esp_temp_ok")
            t_act = bool(s_info.get("esp_temp_active", False))

            if u_ok is False or d_val is None or d_val <= 0.0:
                faults.append(f"{s_code}: Lỗi phần cứng siêu âm (không phản hồi ECHO)")
            else:
                # Kể cả khi >200cm (ngoài phạm vi đo / ô trống thoáng) nhưng ultraOk=true -> cảm biến HOẠT ĐỘNG BÌNH THƯỜNG!
                ultra_ok_cnt += 1

            if t_ok is False:
                faults.append(f"{s_code}: Lỗi DS18B20")
            elif t_val is None:
                if t_act:
                    faults.append(f"{s_code}: Mất tín hiệu nhiệt độ")
                else:
                    faults.append(f"{s_code}: Chưa trả về T°C")
            else:
                temp_ok_cnt += 1

        gas_ok = esp_data.get("gas_ok", True) is not False
        gas_pct = esp_data.get("gas_pct")
        if (not gas_ok) or gas_pct is None:
            faults.append("MQ-135: Lỗi/không trả về khí gas")
            gas_txt = "MQ-135: LỖI"
        else:
            gas_txt = f"MQ-135: {gas_pct}%"

        act = esp_data.get("actuators") if isinstance(esp_data.get("actuators"), dict) else {}
        relay_txt = str(act.get("relay") or "--")
        gate_txt = str(act.get("gate") or "--")
        m_paired = esp_data.get("espNowMasterPaired")
        m_web = esp_data.get("espNowMasterWebOk")
        if m_paired is True:
            master_txt = "  •  ESP8266 Master: WEB-OK" if m_web else "  •  ESP8266 Master: ESP-NOW OK"
        elif m_paired is False:
            master_txt = "  •  ESP8266 Master: CHỜ"
        else:
            master_txt = ""

        if faults:
            preview = " | ".join(faults[:4])
            if len(faults) > 4:
                preview += f" (+{len(faults) - 4} lỗi)"
            msg = f"BÁO CÁO LỖI CẢM BIẾN ESP32 ({esp_ip}{rtt_txt}): {preview}{master_txt}"
            self._esp_sensor_report = {"paired": True, "faults": faults, "summary": msg}
            if bar is not None:
                bar.configure(fg_color=("#fee2e2", "#3b0a0a"), border_color=("#ef4444", "#dc2626"))
            if lbl is not None:
                lbl.configure(text=msg, text_color=("#b91c1c", "#fca5a5"))
            sig = "|".join(faults)
            now_m = time.monotonic()
            if sig != self._last_esp_fault_log_sig or (now_m - self._last_esp_fault_log_ts) >= 30.0:
                self._last_esp_fault_log_sig = sig
                self._last_esp_fault_log_ts = now_m
                print(f"[ESP32] [CANH BAO] Xac thuc cam bien phat hien loi ({esp_ip}): " + " ; ".join(faults))
        else:
            msg = (
                f"ESP32 ⇄ CAM OK ({esp_ip}{rtt_txt})  •  "
                f"Siêu âm: {ultra_ok_cnt}/4 OK  •  Nhiệt độ: {temp_ok_cnt}/4 OK  •  "
                f"{gas_txt}  •  Relay: {relay_txt}  •  Barie: {gate_txt}{master_txt}"
            )
            self._esp_sensor_report = {"paired": True, "faults": [], "summary": msg}
            if bar is not None:
                bar.configure(fg_color=("#dcfce7", "#052e16"), border_color=("#10b981", "#16a34a"))
            if lbl is not None:
                lbl.configure(text=msg, text_color=("#047857", "#86efac"))
            if self._last_esp_fault_log_sig != "OK":
                self._last_esp_fault_log_sig = "OK"
                self._last_esp_fault_log_ts = time.monotonic()
                print(f"[ESP32] Xac thuc cam bien thanh cong ({esp_ip}): 4/4 HC-SR04 + 4/4 DS18B20 + {gas_txt} OK!")

    def _tick_esp_sensor_freshness(self):
        if not getattr(self, "is_app_running", True):
            return
        prev_paired = bool((getattr(self, "_esp_sensor_report", None) or {}).get("paired", False))
        now_fresh = self._is_esp_edge_fresh()
        if prev_paired and not now_fresh:
            self._refresh_esp_sensor_diagnostics()
            self.update_telemetry_cards()
        self._safe_after(2000, self._tick_esp_sensor_freshness)

    def _on_esp_edge_status(self, paired: bool, esp_ip: str, rtt_ms, _msg: str):
        def _apply():
            lbl = getattr(self, "lbl_esp_edge_status", None)
            if lbl is None:
                return
            if paired and esp_ip:
                rtt_txt = f" · {rtt_ms:.1f} ms" if isinstance(rtt_ms, (int, float)) else ""
                prio = ""
                if isinstance(self.latest_esp_edge_data, dict):
                    p_lvl = str(self.latest_esp_edge_data.get("priorityLevel") or "").strip()
                    if p_lvl:
                        prio = f" [{p_lvl}]"
                lbl.configure(
                    text=f"ESP32 LAN: Đã kết nối {esp_ip}{rtt_txt}{prio}",
                    text_color="#10b981",
                )
            else:
                lbl.configure(
                    text="ESP32 LAN: Chưa kết nối (đang tìm :18892)...",
                    text_color=("#d97706", "#fbbf24"),
                )
            self._refresh_esp_sensor_diagnostics()
        self._safe_after(0, _apply)

    def _on_esp_edge_telemetry(self, esp_data: dict):
        if not isinstance(esp_data, dict):
            return
        data_copy = copy.deepcopy(esp_data)

        def _apply_telem():
            if not getattr(self, "is_app_running", True):
                return
            self.latest_esp_edge_data = data_copy
            self._esp_last_rx_mono = time.monotonic()
            changed = False
            # Cập nhật khoảng cách (HC-SR04) & nhiệt độ (DS18B20) trực tiếp từ gói bắt tay UDP của ESP32
            if not getattr(self, "demo_overrides", None):
                in_slots = data_copy.get("slots")
                if isinstance(in_slots, list):
                    id_map = {"A01": "Slot 1", "A02": "Slot 2", "A03": "Slot 3", "A04": "Slot 4"}
                    for idx, raw_s in enumerate(in_slots[:4]):
                        if not isinstance(raw_s, dict):
                            continue
                        slot_name = id_map.get(str(raw_s.get("id") or "").upper(), f"Slot {idx + 1}")
                        if slot_name not in self.slots:
                            continue
                        slot_obj = self.slots[slot_name]

                        # 1. Nhiệt độ DS18B20 + cờ lỗi tempOk
                        t_active = bool(raw_s.get("tempActive", False))
                        t_ok_raw = raw_s.get("tempOk")
                        t_ok = bool(t_ok_raw) if isinstance(t_ok_raw, bool) else None
                        t_val_raw = raw_s.get("tempC")
                        new_t_c = None
                        if t_val_raw is not None:
                            try:
                                new_t_c = round(float(t_val_raw), 1)
                            except (TypeError, ValueError):
                                new_t_c = None

                        # 2. Khoảng cách siêu âm HC-SR04 + cờ lỗi ultraOk + cờ ngoài phạm vi ultraOor
                        u_ok_raw = raw_s.get("ultraOk")
                        u_ok = bool(u_ok_raw) if isinstance(u_ok_raw, bool) else None
                        u_oor = bool(raw_s.get("ultraOor", False))
                        d_val_raw = raw_s.get("distCm")
                        new_dist = None
                        if d_val_raw is not None:
                            try:
                                new_dist = round(float(d_val_raw), 1)
                            except (TypeError, ValueError):
                                new_dist = None

                        new_temp_compat = new_t_c if (new_t_c is not None and t_ok is not False) else 0.0
                        if (
                            slot_obj.get("temp") != new_temp_compat
                            or slot_obj.get("esp_temp_c") != new_t_c
                            or slot_obj.get("esp_temp_ok") != t_ok
                            or slot_obj.get("esp_temp_active") != t_active
                            or slot_obj.get("esp_dist_cm") != new_dist
                            or slot_obj.get("esp_ultra_ok") != u_ok
                            or slot_obj.get("esp_ultra_oor") != u_oor
                        ):
                            slot_obj["temp"] = new_temp_compat
                            slot_obj["esp_temp_c"] = new_t_c
                            slot_obj["esp_temp_ok"] = t_ok
                            slot_obj["esp_temp_active"] = t_active
                            slot_obj["esp_dist_cm"] = new_dist
                            slot_obj["esp_ultra_ok"] = u_ok
                            slot_obj["esp_ultra_oor"] = u_oor
                            changed = True

            self._refresh_esp_sensor_diagnostics()
            if changed:
                self.update_telemetry_cards()

            now_m = time.monotonic()
            if now_m - getattr(self, "_last_esp_ui_ts", 0.0) >= 1.2:
                self._last_esp_ui_ts = now_m
                edge = getattr(getattr(self, "web_bridge", None), "edge_link", None)
                if edge is not None:
                    snap = edge.snapshot()
                    self._on_esp_edge_status(
                        bool(snap.get("paired")),
                        str(snap.get("espIp") or ""),
                        snap.get("lastRttMs"),
                        "",
                    )

        self._safe_after(0, _apply_telem)

    def _trigger_esp_edge_scan(self):
        self._sync_web_bridge_inputs()
        if getattr(self, "web_bridge", None) is not None:
            self.web_bridge.trigger_esp_discovery()
        if hasattr(self, "lbl_esp_edge_status"):
            self.lbl_esp_edge_status.configure(
                text="ESP32 LAN: Đang chủ động quét Wi-Fi (:18892)...",
                text_color=("#0284c7", "#38bdf8"),
            )

    # ==================== CỘT PHẢI: BẢNG ĐIỀU KHIỂN CỐ ĐỊNH KÍCH THƯỚC ====================
    def setup_right_sidebar(self):
        self.sidebar_card = ctk.CTkFrame(
            self.content_frame,
            width=380,
            corner_radius=12,
            fg_color=("#ffffff", "#18181b"),
            border_width=1,
            border_color=("#e2e8f0", "#27272a")
        )
        self.sidebar_card.grid(row=0, column=1, sticky="nsew", padx=0, pady=0)
        # Giữ kích thước cố định để chuyển đổi giữa 3 tab không bao giờ làm co giật canvas
        self.sidebar_card.grid_propagate(False)
        self.sidebar_card.grid_rowconfigure(0, weight=1)
        self.sidebar_card.grid_columnconfigure(0, weight=1)

        self.tabview = ctk.CTkTabview(self.sidebar_card, corner_radius=10, width=360)
        self.tabview.grid(row=0, column=0, sticky="nsew", padx=8, pady=6)

        tab_cfg = self.tabview.add("Cấu hình")
        tab_ai = self.tabview.add("Nhận diện")
        tab_sim = self.tabview.add("Mô phỏng")
        self.tabview._segmented_button.configure(font=ctk.CTkFont(size=12, weight="bold"))

        self.setup_tab_camera(tab_cfg)
        self.setup_tab_ai(tab_ai)
        self.setup_tab_simulation(tab_sim)

    def setup_tab_camera(self, tab):
        lbl_source = ctk.CTkLabel(tab, text="Nguồn phát Video:", font=ctk.CTkFont(size=12, weight="bold"))
        lbl_source.pack(anchor="w", pady=(4, 4))

        src_val = "EZVIZ RTSP" if self.config.get("source_mode", "rtsp") in ("rtsp", "EZVIZ RTSP", "EZVIZ RTSP (1080p)") else "Webcam PC"
        self.seg_source = ctk.CTkSegmentedButton(
            tab,
            values=["EZVIZ RTSP", "Webcam PC"],
            command=lambda _v: self._update_stream_info_label()
        )
        self.seg_source.set(src_val)
        self.seg_source.pack(fill="x", pady=(0, 8))

        lbl_prof = ctk.CTkLabel(tab, text="Chọn nhanh vị trí IP (Nhà / Trường):", font=ctk.CTkFont(size=12, weight="bold"))
        lbl_prof.pack(anchor="w", pady=(2, 4))

        self.seg_ip_profile = ctk.CTkSegmentedButton(
            tab,
            values=["Nhà", "Trường"],
            command=self.on_ip_profile_change
        )
        self.seg_ip_profile.set(self._profile_to_ui_label(self.config.get("active_ip_profile", "Nhà")))
        self.seg_ip_profile.pack(fill="x", pady=(0, 4))

        # Khu vực chọn tầng (chỉ mở ra khi chọn Trường)
        self.school_floor_frame = ctk.CTkFrame(tab, fg_color="transparent")
        lbl_floor = ctk.CTkLabel(
            self.school_floor_frame,
            text="Chọn tầng tại Trường:",
            font=ctk.CTkFont(size=11, weight="bold"),
            text_color=("#475569", "#cbd5e1")
        )
        lbl_floor.pack(anchor="w", pady=(0, 2))
        self.seg_school_floor = ctk.CTkSegmentedButton(
            self.school_floor_frame,
            values=list(DEFAULT_SCHOOL_FLOORS.keys()),
            font=ctk.CTkFont(size=11, weight="bold"),
            command=self.on_school_floor_change
        )
        self.seg_school_floor.set(self.config.get("school_floor", "Tầng 3"))
        self.seg_school_floor.pack(fill="x", pady=(0, 2))
        if self.config.get("active_ip_profile", "Nhà") == "Trường":
            self.school_floor_frame.pack(fill="x", pady=(2, 4))

        presets = self.config.get("ip_presets", DEFAULT_IP_PRESETS)
        floor_ips = self.config.get("school_floor_ips", DEFAULT_SCHOOL_FLOORS)
        init_fl = self.config.get("school_floor", "Tầng 3")
        init_fl_ip = floor_ips.get(init_fl, "") or "Chưa lưu (bấm Quét)"
        self.lbl_ip_presets_summary = ctk.CTkLabel(
            tab,
            text=f"Nhà: {presets.get('Nhà', '192.168.1.139')}  |  {init_fl}: {init_fl_ip}",
            font=ctk.CTkFont(size=11),
            text_color=("#475569", "#94a3b8")
        )
        self.lbl_ip_presets_summary.pack(anchor="w", pady=(0, 6))

        lbl_ip = ctk.CTkLabel(tab, text="Địa chỉ IP Camera (có thể sửa trực tiếp):", font=ctk.CTkFont(size=12))
        lbl_ip.pack(anchor="w", pady=(2, 2))

        ip_frame = ctk.CTkFrame(tab, fg_color="transparent")
        ip_frame.pack(fill="x", pady=(0, 8))

        self.entry_ip = ctk.CTkEntry(ip_frame, placeholder_text="Nhập IP hoặc bấm Quét", height=32)
        init_cam_ip = self.config.get("camera_ip", "")
        if init_cam_ip:
            self.entry_ip.insert(0, init_cam_ip)
        self.entry_ip.pack(side="left", fill="x", expand=True, padx=(0, 6))

        self.btn_scan_ip = ctk.CTkButton(
            ip_frame,
            text="Quét",
            width=74,
            height=32,
            fg_color=("#e2e8f0", "#27272a"),
            text_color=("#0f172a", "#f4f4f5"),
            hover_color=("#cbd5e1", "#3f3f46"),
            command=self.scan_camera_ip_async
        )
        self.btn_scan_ip.pack(side="right")

        lbl_port = ctk.CTkLabel(tab, text="Cổng RTSP (mặc định 554):", font=ctk.CTkFont(size=12))
        lbl_port.pack(anchor="w", pady=(2, 2))
        self.entry_port = ctk.CTkEntry(tab, placeholder_text="554", height=32)
        self.entry_port.insert(0, str(self.config.get("rtsp_port", 554)))
        self.entry_port.pack(fill="x", pady=(0, 8))

        lbl_code = ctk.CTkLabel(tab, text="Mã bảo mật (Verification Code):", font=ctk.CTkFont(size=12))
        lbl_code.pack(anchor="w", pady=(2, 2))

        code_frame = ctk.CTkFrame(tab, fg_color="transparent")
        code_frame.pack(fill="x", pady=(0, 10))

        self.entry_code = ctk.CTkEntry(code_frame, show="*", height=32)
        self.entry_code.insert(0, self.config.get("verify_code", ""))
        self.entry_code.pack(side="left", fill="x", expand=True, padx=(0, 6))

        self.btn_eye = ctk.CTkButton(
            code_frame,
            text="Hiện",
            width=48,
            height=32,
            fg_color=("#e2e8f0", "#27272a"),
            text_color=("#0f172a", "#f4f4f5"),
            command=self.toggle_password
        )
        self.btn_eye.pack(side="right")

        info_card = ctk.CTkFrame(tab, corner_radius=8, fg_color=("#f1f5f9", "#1e293b"))
        info_card.pack(fill="x", pady=(0, 10))

        ctk.CTkLabel(
            info_card,
            text="Kết nối trực tiếp ESP32 (Wi-Fi LAN):",
            font=ctk.CTkFont(size=11, weight="bold"),
            text_color=("#0f172a", "#e2e8f0"),
            justify="left"
        ).pack(anchor="w", padx=8, pady=(6, 2))

        esp_row = ctk.CTkFrame(info_card, fg_color="transparent")
        esp_row.pack(fill="x", padx=8, pady=(0, 4))

        self.entry_esp_ip = ctk.CTkEntry(esp_row, placeholder_text="IP ESP32 (trống = Tự quét Wi-Fi)", height=28)
        self.entry_esp_ip.insert(0, str(self.config.get("esp_lan_ip", "") or ""))
        self.entry_esp_ip.pack(side="left", fill="x", expand=True, padx=(0, 4))

        self.btn_scan_esp = ctk.CTkButton(
            esp_row,
            text="Quét",
            width=66,
            height=28,
            fg_color=("#0284c7", "#0369a1"),
            hover_color=("#0369a1", "#075985"),
            command=self._trigger_esp_edge_scan
        )
        self.btn_scan_esp.pack(side="right")

        self.lbl_esp_edge_status = ctk.CTkLabel(
            info_card,
            text="ESP32 LAN: Chưa kết nối (đang tìm :18892)...",
            font=ctk.CTkFont(size=11),
            text_color=("#d97706", "#fbbf24"),
            justify="left"
        )
        self.lbl_esp_edge_status.pack(anchor="w", padx=8, pady=(0, 2))

        ctk.CTkLabel(
            info_card,
            text="Chỉ gửi ảnh JPEG P2 khi có xe đỗ lệch · Trạng thái do ESP32 đẩy lên Web",
            font=ctk.CTkFont(size=10),
            text_color=("#64748b", "#94a3b8"),
            justify="left"
        ).pack(anchor="w", padx=8, pady=(0, 6))

        self.btn_connect = ctk.CTkButton(
            tab,
            text="KẾT NỐI CAMERA 1080P",
            height=40,
            font=ctk.CTkFont(size=13, weight="bold"),
            fg_color="#059669",
            hover_color="#047857",
            command=self.toggle_connection
        )
        self.btn_connect.pack(fill="x", pady=(0, 8))

        btn_save = ctk.CTkButton(
            tab,
            text="Lưu cấu hình",
            height=32,
            fg_color=("#e2e8f0", "#27272a"),
            text_color=("#0f172a", "#f4f4f5"),
            hover_color=("#cbd5e1", "#3f3f46"),
            command=self.save_config
        )
        btn_save.pack(fill="x")

    def setup_tab_ai(self, tab):
        lbl_ai_sec = ctk.CTkLabel(
            tab,
            text="Định vị & Khóa Vị Trí 4 Ô Chữ P:",
            font=ctk.CTkFont(size=13, weight="bold"),
            text_color=("#0284c7", "#38bdf8")
        )
        lbl_ai_sec.pack(anchor="w", pady=(6, 8))

        # NÚT YÊU CẦU TRỌNG TÂM: "Nhận diện lại vị trí"
        self.btn_recalibrate = ctk.CTkButton(
            tab,
            text="Nhận diện lại vị trí",
            height=40,
            font=ctk.CTkFont(size=13, weight="bold"),
            fg_color="#7c3aed",
            hover_color="#6d28d9",
            command=self.recalibrate_slots
        )
        self.btn_recalibrate.pack(fill="x", pady=(0, 6))

        # Nút Khóa / Mở khóa thủ công
        self.btn_lock_toggle = ctk.CTkButton(
            tab,
            text="VỊ TRÍ ĐÃ KHÓA (BẤM ĐỂ MỞ)" if self.is_slots_locked else "KHÓA VỊ TRÍ 4 Ô NGAY",
            height=34,
            font=ctk.CTkFont(size=12, weight="bold"),
            fg_color="#059669" if self.is_slots_locked else "#d97706",
            hover_color="#047857" if self.is_slots_locked else "#b45309",
            command=self.toggle_lock_slots
        )
        self.btn_lock_toggle.pack(fill="x", pady=(0, 6))

        self.switch_auto_lock = ctk.CTkSwitch(
            tab,
            text="Tự động khóa khi góc máy ổn định (6 frame)",
            font=ctk.CTkFont(size=11),
            progress_color="#10b981"
        )
        if self.config.get("auto_lock", True):
            self.switch_auto_lock.select()
        self.switch_auto_lock.pack(anchor="w", pady=(0, 6))

        btn_reset_slots = ctk.CTkButton(
            tab,
            text="Khôi phục tọa độ chuẩn sa bàn",
            height=30,
            font=ctk.CTkFont(size=11),
            fg_color=("#e2e8f0", "#27272a"),
            text_color=("#0f172a", "#f4f4f5"),
            hover_color=("#cbd5e1", "#3f3f46"),
            command=self.reset_to_default_slots
        )
        btn_reset_slots.pack(fill="x", pady=(0, 8))

        self.switch_osd = ctk.CTkSwitch(
            tab,
            text="Hiển thị OSD viền đa giác ô sạc",
            font=ctk.CTkFont(size=12),
            progress_color="#10b981"
        )
        if self.config.get("enable_osd", True):
            self.switch_osd.select()
        self.switch_osd.pack(anchor="w", pady=(0, 6))

        self.switch_show_cable_wire = ctk.CTkSwitch(
            tab,
            text="Hiển thị dây sạc",
            font=ctk.CTkFont(size=11),
            progress_color="#10b981"
        )
        if self.config.get("show_cable_wire", False):
            self.switch_show_cable_wire.select()
        self.switch_show_cable_wire.pack(anchor="w", pady=(0, 6))

        self.switch_show_car_detect = ctk.CTkSwitch(
            tab,
            text="Hiển thị nhận diện xe",
            font=ctk.CTkFont(size=11),
            progress_color="#10b981"
        )
        if self.config.get("show_car_detect", False):
            self.switch_show_car_detect.select()
        self.switch_show_car_detect.pack(anchor="w", pady=(0, 6))

        self.switch_show_charging_port = ctk.CTkSwitch(
            tab,
            text="Hiển thị cổng sạc",
            font=ctk.CTkFont(size=11),
            progress_color="#10b981"
        )
        if self.config.get("show_charging_port", True):
            self.switch_show_charging_port.select()
        self.switch_show_charging_port.pack(anchor="w", pady=(0, 6))

        self.switch_show_ev_chargers = ctk.CTkSwitch(
            tab,
            text="Nhận diện trụ sạc EV",
            font=ctk.CTkFont(size=11),
            progress_color="#10b981",
            command=self._toggle_ev_chargers,
        )
        if self.config.get("show_ev_chargers", True):
            self.switch_show_ev_chargers.select()
        self.switch_show_ev_chargers.pack(anchor="w", pady=(0, 8))

        # ==================== BARIE TỰ ĐỘNG 2 CHIỀU (VẼ VẠCH TRỰC TIẾP) ====================
        lbl_bar_sec = ctk.CTkLabel(
            tab,
            text="Barie Tự Động 2 Chiều (Trước / Sau):",
            font=ctk.CTkFont(size=12, weight="bold"),
            text_color=("#0284c7", "#38bdf8"),
        )
        lbl_bar_sec.pack(anchor="w", pady=(6, 4))

        self.switch_auto_barrier = ctk.CTkSwitch(
            tab,
            text="Nhận diện Trước/Sau & Barie tự động",
            font=ctk.CTkFont(size=11),
            progress_color="#10b981",
            command=self._toggle_auto_barrier,
        )
        if self.barrier_config.get("enabled", True):
            self.switch_auto_barrier.select()
        self.switch_auto_barrier.pack(anchor="w", pady=(0, 6))

        bar_btn_row = ctk.CTkFrame(tab, fg_color="transparent")
        bar_btn_row.pack(fill="x", pady=(0, 4))
        bar_btn_row.grid_columnconfigure(0, weight=1)
        bar_btn_row.grid_columnconfigure(1, weight=1)

        self.btn_draw_barrier = ctk.CTkButton(
            bar_btn_row,
            text="Vẽ vạch Barie (2 điểm)",
            height=28,
            font=ctk.CTkFont(size=11, weight="bold"),
            fg_color="#0284c7",
            hover_color="#0369a1",
            command=self._toggle_barrier_draw_mode,
        )
        self.btn_draw_barrier.grid(row=0, column=0, sticky="ew", padx=(0, 3))

        self.btn_flip_barrier = ctk.CTkButton(
            bar_btn_row,
            text="⇄ Đảo Trước / Sau",
            height=28,
            font=ctk.CTkFont(size=11, weight="bold"),
            fg_color=("#e2e8f0", "#27272a"),
            text_color=("#0f172a", "#f4f4f5"),
            hover_color=("#cbd5e1", "#3f3f46"),
            command=self._flip_barrier_side,
        )
        self.btn_flip_barrier.grid(row=0, column=1, sticky="ew", padx=(3, 0))

        self.btn_snap_barrier_zones = ctk.CTkButton(
            tab,
            text="Quét 2 ô Trước / Sau (giữ nguyên Barie)",
            height=28,
            font=ctk.CTkFont(size=11, weight="bold"),
            fg_color="#0f766e",
            hover_color="#115e59",
            command=self._auto_snap_barrier_zones,
        )
        self.btn_snap_barrier_zones.pack(fill="x", pady=(0, 4))

        self.btn_lock_barrier = ctk.CTkButton(
            tab,
            text="KHÓA VỊ TRÍ BARIE CỐ ĐỊNH",
            height=29,
            font=ctk.CTkFont(size=11, weight="bold"),
            fg_color="#d97706",
            hover_color="#b45309",
            command=self._toggle_lock_barrier,
        )
        self.btn_lock_barrier.pack(fill="x", pady=(0, 4))

        self.lbl_barrier_status = ctk.CTkLabel(
            tab,
            text="Barie: ĐÓNG • Sẵn sàng (2 chiều + Chặn khi đầy 4/4)",
            font=ctk.CTkFont(size=10, weight="bold"),
            text_color=("#475569", "#94a3b8"),
            anchor="w",
            justify="left",
            wraplength=270,
        )
        self.lbl_barrier_status.pack(fill="x", pady=(2, 6))
        self._sync_barrier_lock_ui()

    def _is_barrier_locked(self) -> bool:
        if self.barrier_controller is not None:
            return bool(self.barrier_controller.is_locked())
        return bool(self.barrier_config.get("locked", False))

    def _sync_barrier_lock_ui(self):
        locked = self._is_barrier_locked()
        if hasattr(self, "btn_lock_barrier"):
            if locked:
                self.btn_lock_barrier.configure(
                    text="BARIE ĐÃ KHÓA CỐ ĐỊNH (BẤM ĐỂ MỞ)",
                    fg_color="#059669",
                    hover_color="#047857",
                )
            else:
                self.btn_lock_barrier.configure(
                    text="KHÓA VỊ TRÍ BARIE CỐ ĐỊNH",
                    fg_color="#d97706",
                    hover_color="#b45309",
                )
        # Luôn cho phép vẽ lại riêng đường vạch Barie (chỉ đổi P1->P2, giữ nguyên 100% 2 ô Trước/Sau đã xác định!)
        if hasattr(self, "btn_draw_barrier"):
            self.btn_draw_barrier.configure(state="normal")
        if hasattr(self, "btn_flip_barrier"):
            self.btn_flip_barrier.configure(state="disabled" if locked else "normal")

    def _auto_snap_barrier_zones(self):
        """Tự động nhận diện 2 ô vẽ TRƯỚC / SAU ở hai bên vạch Barie hiện tại (giữ nguyên P1->P2 & không chạm 4 ô đỗ)."""
        if self.barrier_controller is None:
            return
        with self._raw_frame_lock:
            frame_raw = self.current_raw_frame.copy() if self.current_raw_frame is not None else None
        if frame_raw is None:
            if hasattr(self, "lbl_barrier_status"):
                self.lbl_barrier_status.configure(
                    text="Chưa có khung hình từ Camera để quét 2 ô Trước / Sau!",
                    text_color="#f59e0b",
                )
            return
        slot_pts_dict = {
            k: v.get("points", []) for k, v in (getattr(self, "slots", None) or {}).items() if len(v.get("points", [])) == 4
        }
        ev_pts_dict = {
            k: v.get("points", []) for k, v in (getattr(self, "ev_chargers", None) or {}).items() if len(v.get("points", [])) >= 4
        }
        with self._barrier_lock:
            anchor = self.barrier_controller.config.get("slot_anchor_ref")
            ref_slots = anchor.get("slots") if isinstance(anchor, dict) else None
            shift_px = self._compute_slots_mean_shift(ref_slots, slot_pts_dict) if (isinstance(ref_slots, dict) and len(slot_pts_dict) == 4) else 0.0
            if shift_px >= 6.0 and len(slot_pts_dict) == 4:
                snap_res = self.barrier_controller.reproject_and_resnap_to_slots(
                    frame_raw, slot_pts_dict, ev_pts_dict, auto_lock=True
                )
            else:
                snap_res = self.barrier_controller.auto_detect_barrier_zones(
                    frame_raw, slot_pts_dict, ev_pts_dict, auto_lock=True
                )
            self.barrier_config = dict(self.barrier_controller.config)
            self.latest_barrier_state = self.barrier_controller._build_idle_result()
        self.save_barrier_config()
        self._sync_barrier_lock_ui()
        if hasattr(self, "lbl_barrier_status"):
            fb = "OK" if snap_res.get("found_before") else "mặc định"
            fa = "OK" if snap_res.get("found_after") else "mặc định"
            self.lbl_barrier_status.configure(
                text=f"Đã nhận diện & KHÓA 2 ô Trước ({fb}) / Sau ({fa}) — giữ nguyên vạch Barie!",
                text_color="#10b981",
            )

    def _toggle_lock_barrier(self):
        """Khóa / mở khóa vị trí Barie ĐỘC LẬP 100% — không ảnh hưởng khóa 4 ô đỗ hay 2 trụ EV."""
        if self.barrier_controller is None:
            return
        if self._is_barrier_locked():
            with self._barrier_lock:
                self.barrier_config = self.barrier_controller.unlock_barrier()
            self.save_barrier_config()
            self._sync_barrier_lock_ui()
            if hasattr(self, "lbl_barrier_status"):
                self.lbl_barrier_status.configure(
                    text="Đã mở khóa Barie — có thể vẽ lại vạch hoặc đảo Trước/Sau (4 ô đỗ & EV giữ nguyên).",
                    text_color="#f59e0b",
                )
        else:
            if self._barrier_draw_mode:
                self._toggle_barrier_draw_mode()
            slot_pts_dict = {
                k: v.get("points", []) for k, v in (getattr(self, "slots", None) or {}).items() if len(v.get("points", [])) == 4
            }
            ev_pts_dict = {
                k: v.get("points", []) for k, v in (getattr(self, "ev_chargers", None) or {}).items() if len(v.get("points", [])) >= 4
            }
            with self._barrier_lock:
                self.barrier_config = self.barrier_controller.lock_barrier(
                    1920, 1080, slots_pts=slot_pts_dict, ev_pts=ev_pts_dict
                )
            self.save_barrier_config()
            self._sync_barrier_lock_ui()
            if hasattr(self, "lbl_barrier_status"):
                self.lbl_barrier_status.configure(
                    text="Đã KHÓA cố định vị trí Barie độc lập (không bị dịch chuyển khi chỉnh 4 ô đỗ hoặc EV).",
                    text_color="#10b981",
                )

    def _is_ev_detection_enabled(self) -> bool:
        if hasattr(self, "switch_show_ev_chargers"):
            try:
                return bool(self.switch_show_ev_chargers.get())
            except Exception:
                pass
        return bool(self.config.get("show_ev_chargers", True))

    def _toggle_ev_chargers(self):
        enabled = self._is_ev_detection_enabled()
        self.config["show_ev_chargers"] = enabled
        try:
            self._write_split_configs()
        except Exception:
            pass
        # Nếu vừa bật lại & đang có khung hình trực tiếp -> quét nhanh lại 2 trụ EV cho khít tức thì
        if enabled:
            def _rescan_ev():
                try:
                    with self._raw_frame_lock:
                        frame_copy = self.current_raw_frame.copy() if self.current_raw_frame is not None else None
                    if frame_copy is None:
                        return
                    slot_pts = {
                        k: v.get("points", []) for k, v in (getattr(self, "slots", None) or {}).items()
                        if len(v.get("points", [])) == 4
                    }
                    det_ev = auto_detect_ev_chargers(frame_copy, slot_pts if len(slot_pts) == 4 else None, allow_fallback=False)
                    if det_ev:
                        self.after(0, lambda dev=det_ev: (self._apply_detected_ev_chargers(dev, force=True), self.save_ev_chargers()))
                except Exception:
                    pass
            threading.Thread(target=_rescan_ev, daemon=True).start()

    def _toggle_auto_barrier(self):
        enabled = bool(self.switch_auto_barrier.get()) if hasattr(self, "switch_auto_barrier") else True
        if self.barrier_controller is not None:
            with self._barrier_lock:
                self.barrier_controller.update_config({"enabled": enabled})
                self.latest_barrier_state = self.barrier_controller._build_idle_result()
        self.barrier_config["enabled"] = enabled
        self.save_barrier_config()
        self._update_barrier_status_label(self.latest_barrier_state)

    def _toggle_barrier_draw_mode(self):
        if self._barrier_draw_mode:
            self._barrier_draw_mode = False
            self._barrier_draw_pts = []
            self._barrier_hover_pt = None
            if hasattr(self, "btn_draw_barrier"):
                self.btn_draw_barrier.configure(text="Vẽ vạch Barie (2 điểm)", fg_color="#0284c7")
            if hasattr(self, "video_canvas"):
                self.video_canvas.configure(cursor="")
            return
        self._barrier_draw_mode = True
        self._barrier_draw_pts = []
        self._barrier_hover_pt = None
        if hasattr(self, "btn_draw_barrier"):
            self.btn_draw_barrier.configure(text="Hủy vẽ (Click 2 điểm)", fg_color="#dc2626")
        if hasattr(self, "video_canvas"):
            self.video_canvas.configure(cursor="crosshair")
        if hasattr(self, "lbl_barrier_status"):
            self.lbl_barrier_status.configure(
                text="Click P1 rồi P2 để cập nhật riêng vạch Barie (2 ô Trước/Sau đã định vị được giữ nguyên 100%).",
                text_color="#38bdf8",
            )

    def _flip_barrier_side(self):
        if self._is_barrier_locked():
            if hasattr(self, "lbl_barrier_status"):
                self.lbl_barrier_status.configure(
                    text="Barie đang KHÓA cố định — hãy bấm nút Mở khóa Barie trước khi đảo chiều!",
                    text_color="#f59e0b",
                )
            return
        if self.barrier_controller is not None:
            with self._barrier_lock:
                self.barrier_config = self.barrier_controller.flip_barrier_direction()
                self.latest_barrier_state = self.barrier_controller._build_idle_result()
            self.save_barrier_config()
            if hasattr(self, "lbl_barrier_status"):
                self.lbl_barrier_status.configure(
                    text="⇄ Đã đảo hướng TRƯỚC BARIE (Vào) ↔ SAU BARIE (Ra) và lưu cấu hình.",
                    text_color="#38bdf8",
                )

    def _canvas_to_frame_1080p(self, cx: int, cy: int):
        geom = getattr(self, "_canvas_render_geom", None)
        if not geom:
            return None
        x_center, y_center, new_w, new_h, img_w, img_h = geom
        if new_w <= 1 or new_h <= 1:
            return None
        x0 = x_center - new_w / 2.0
        y0 = y_center - new_h / 2.0
        if cx < x0 or cx > (x0 + new_w) or cy < y0 or cy > (y0 + new_h):
            return None
        fx = int(round((cx - x0) * (1920.0 / float(new_w))))
        fy = int(round((cy - y0) * (1080.0 / float(new_h))))
        return [max(0, min(1919, fx)), max(0, min(1079, fy))]

    def _on_canvas_click(self, event):
        if not self._barrier_draw_mode:
            return
        pt = self._canvas_to_frame_1080p(event.x, event.y)
        if pt is None:
            return
        if len(self._barrier_draw_pts) == 0:
            self._barrier_draw_pts = [pt]
            self._barrier_hover_pt = pt
            if hasattr(self, "lbl_barrier_status"):
                self.lbl_barrier_status.configure(
                    text=f"Đã chọn P1={pt}. Click điểm thứ 2 (P2) để hoàn tất vạch Barie...",
                    text_color="#f59e0b",
                )
        else:
            p1 = self._barrier_draw_pts[0]
            p2 = pt
            dist = float(np.hypot(p2[0] - p1[0], p2[1] - p1[1]))
            if dist < 25.0:
                if hasattr(self, "lbl_barrier_status"):
                    self.lbl_barrier_status.configure(
                        text="Vạch Barie quá ngắn (< 25px), hãy click điểm P2 xa hơn!",
                        text_color="#ef4444",
                    )
                return
            if self.barrier_controller is not None:
                slot_pts_dict = {
                    k: v.get("points", []) for k, v in (getattr(self, "slots", None) or {}).items() if len(v.get("points", [])) == 4
                }
                ev_pts_dict = {
                    k: v.get("points", []) for k, v in (getattr(self, "ev_chargers", None) or {}).items() if len(v.get("points", [])) >= 4
                }
                with self._barrier_lock:
                    self.barrier_config = self.barrier_controller.set_barrier_line(
                        p1,
                        p2,
                        enabled=True,
                        force=True,
                        slots_pts=slot_pts_dict,
                        ev_pts=ev_pts_dict,
                    )
                    self.latest_barrier_state = self.barrier_controller._build_idle_result()
                self.save_barrier_config()
                self._sync_barrier_lock_ui()
            if hasattr(self, "switch_auto_barrier"):
                self.switch_auto_barrier.select()
            self._barrier_draw_mode = False
            self._barrier_draw_pts = []
            self._barrier_hover_pt = None
            if hasattr(self, "btn_draw_barrier"):
                self.btn_draw_barrier.configure(text="Vẽ vạch Barie (2 điểm)", fg_color="#0284c7")
            if hasattr(self, "video_canvas"):
                self.video_canvas.configure(cursor="")
            if hasattr(self, "lbl_barrier_status"):
                self.lbl_barrier_status.configure(
                    text=f"Đã cập nhật riêng vạch Barie P1={p1} → P2={p2} (giữ nguyên 2 ô Trước/Sau).",
                    text_color="#10b981",
                )

    def _on_canvas_motion(self, event):
        if not self._barrier_draw_mode or len(self._barrier_draw_pts) != 1:
            return
        pt = self._canvas_to_frame_1080p(event.x, event.y)
        if pt is not None:
            self._barrier_hover_pt = pt

    def _on_canvas_right_click(self, _event):
        if self._barrier_draw_mode:
            self._toggle_barrier_draw_mode()
            if hasattr(self, "lbl_barrier_status"):
                self.lbl_barrier_status.configure(
                    text="Đã hủy chế độ vẽ vạch Barie.",
                    text_color=("#475569", "#94a3b8"),
                )

    def _update_barrier_status_label(self, b_state):
        if not hasattr(self, "lbl_barrier_status") or self._barrier_draw_mode:
            return
        if not isinstance(b_state, dict) or not b_state.get("enabled", False):
            self.lbl_barrier_status.configure(
                text="Barie tự động: ĐANG TẮT",
                text_color=("#64748b", "#94a3b8"),
            )
            return
        code = str(b_state.get("statusCode", "IDLE_CLOSED"))
        txt = str(b_state.get("statusText", "BARIE DONG"))
        if code == "LOT_FULL_DENIED":
            col = "#ef4444"
            prefix = "Barie:"
        elif code in ("OPEN_ENTRY", "OPEN_EXIT", "HOLD_UNDER_BARRIER", "EMERGENCY_OPEN"):
            col = "#10b981"
            prefix = "Barie:"
        elif code == "CLOSING_SOON":
            col = "#f59e0b"
            prefix = "Barie:"
        else:
            col = "#94a3b8"
            prefix = "Barie:"
        self.lbl_barrier_status.configure(text=f"{prefix} {txt}", text_color=col)

    def setup_tab_simulation(self, tab):
        lbl_pccc_sec = ctk.CTkLabel(
            tab,
            text="Mô phỏng An toàn & PCCC:",
            font=ctk.CTkFont(size=13, weight="bold"),
            text_color=("#d97706", "#f59e0b")
        )
        lbl_pccc_sec.pack(anchor="w", pady=(6, 8))

        demo_target_hdr = ctk.CTkFrame(tab, fg_color="transparent")
        demo_target_hdr.pack(fill="x", pady=(0, 4))

        ctk.CTkLabel(
            demo_target_hdr,
            text="Chọn ô mô phỏng:",
            font=ctk.CTkFont(size=11, weight="bold"),
            text_color=("#475569", "#cbd5e1")
        ).pack(side="left")

        btn_demo_reset = ctk.CTkButton(
            demo_target_hdr,
            text="Thoát mô phỏng",
            width=118,
            height=24,
            font=ctk.CTkFont(size=10, weight="bold"),
            fg_color=("#e2e8f0", "#27272a"),
            text_color=("#0f172a", "#f4f4f5"),
            hover_color=("#cbd5e1", "#3f3f46"),
            command=self.clear_demo_overrides
        )
        btn_demo_reset.pack(side="right")

        self.seg_demo_slot = ctk.CTkSegmentedButton(
            tab,
            values=["Tất cả", "Ô 1", "Ô 2", "Ô 3", "Ô 4"],
            font=ctk.CTkFont(size=11, weight="bold")
        )
        self.seg_demo_slot.set("Ô 1")
        self.seg_demo_slot.pack(fill="x", pady=(0, 8))

        lbl_mode_align = ctk.CTkLabel(tab, text="1. Kiểm tra vị trí đỗ xe:", font=ctk.CTkFont(size=12, weight="bold"))
        lbl_mode_align.pack(anchor="w", pady=(4, 4))

        frame_align = ctk.CTkFrame(tab, fg_color="transparent")
        frame_align.pack(fill="x", pady=(0, 8))
        frame_align.grid_columnconfigure((0, 1, 2, 3), weight=1)

        btn_empty = ctk.CTkButton(
            frame_align,
            text="Trống",
            height=30,
            font=ctk.CTkFont(size=11),
            fg_color="#374151",
            hover_color="#4b5563",
            command=lambda: self.set_demo_state("EMPTY")
        )
        btn_empty.grid(row=0, column=0, padx=1, sticky="ew")

        btn_aligned = ctk.CTkButton(
            frame_align,
            text="Đỗ đúng",
            height=30,
            font=ctk.CTkFont(size=11),
            fg_color="#059669",
            hover_color="#047857",
            command=lambda: self.set_demo_state("ALIGNED")
        )
        btn_aligned.grid(row=0, column=1, padx=1, sticky="ew")

        btn_tilted = ctk.CTkButton(
            frame_align,
            text="Đỗ chéo",
            height=30,
            font=ctk.CTkFont(size=11),
            fg_color="#d97706",
            hover_color="#b45309",
            command=lambda: self.set_demo_state("TILTED")
        )
        btn_tilted.grid(row=0, column=2, padx=1, sticky="ew")

        btn_misaligned = ctk.CTkButton(
            frame_align,
            text="Đỗ lệch",
            height=30,
            font=ctk.CTkFont(size=11),
            fg_color="#dc2626",
            hover_color="#b91c1c",
            command=lambda: self.set_demo_state("MISALIGNED")
        )
        btn_misaligned.grid(row=0, column=3, padx=1, sticky="ew")

        lbl_mode_thermal = ctk.CTkLabel(tab, text="2. Giám sát an toàn PCCC khi sạc:", font=ctk.CTkFont(size=12, weight="bold"))
        lbl_mode_thermal.pack(anchor="w", pady=(4, 4))

        preset_frame = ctk.CTkFrame(tab, fg_color="transparent")
        preset_frame.pack(fill="x", pady=(0, 10))
        preset_frame.grid_columnconfigure((0, 1, 2), weight=1)

        btn_n = ctk.CTkButton(
            preset_frame,
            text="Bình thường",
            height=28,
            font=ctk.CTkFont(size=11),
            fg_color="#059669",
            hover_color="#047857",
            command=lambda: self.set_demo_state("NORMAL")
        )
        btn_n.grid(row=0, column=0, padx=(0, 2), sticky="ew")

        btn_w = ctk.CTkButton(
            preset_frame,
            text="Cảnh báo T°",
            height=28,
            font=ctk.CTkFont(size=11),
            fg_color="#d97706",
            hover_color="#b45309",
            command=lambda: self.set_demo_state("WARN")
        )
        btn_w.grid(row=0, column=1, padx=2, sticky="ew")

        btn_d = ctk.CTkButton(
            preset_frame,
            text="Nguy cơ cháy",
            height=28,
            font=ctk.CTkFont(size=11),
            fg_color="#dc2626",
            hover_color="#b91c1c",
            command=lambda: self.set_demo_state("DANGER")
        )
        btn_d.grid(row=0, column=2, padx=(2, 0), sticky="ew")

        self.var_pccc = False
        self.btn_pccc = ctk.CTkButton(
            tab,
            text="BÁO ĐỘNG PCCC (CHÁY KHẨN CẤP)",
            height=40,
            font=ctk.CTkFont(size=12, weight="bold"),
            fg_color="#991b1b",
            hover_color="#b91c1c",
            command=self.toggle_pccc
        )
        self.btn_pccc.pack(fill="x", pady=(4, 0))

    @staticmethod
    def _create_theme_icons():
        """Tạo cặp icon Mặt Trăng (Dark) và Mặt Trời (Light) sắc nét khử răng cưa 4x bằng Pillow."""
        sz = 72
        # 1. Icon Mặt Trăng lưỡi liềm (cho chế độ Dark)
        moon = Image.new("RGBA", (sz, sz), (0, 0, 0, 0))
        dm = ImageDraw.Draw(moon)
        dm.ellipse((12, 12, 60, 60), fill=(250, 204, 21, 255))
        dm.ellipse((24, 8, 66, 50), fill=(0, 0, 0, 0))
        moon = moon.resize((18, 18), Image.Resampling.LANCZOS)

        # 2. Icon Mặt Trời có tia sáng (cho chế độ Light)
        sun = Image.new("RGBA", (sz, sz), (0, 0, 0, 0))
        ds = ImageDraw.Draw(sun)
        cx, cy = sz // 2, sz // 2
        ds.ellipse((cx - 13, cy - 13, cx + 13, cy + 13), fill=(245, 158, 11, 255))
        for deg in range(0, 360, 45):
            rad = np.deg2rad(deg)
            x1 = cx + int(round(20 * np.cos(rad)))
            y1 = cy + int(round(20 * np.sin(rad)))
            x2 = cx + int(round(29 * np.cos(rad)))
            y2 = cy + int(round(29 * np.sin(rad)))
            ds.line((x1, y1, x2, y2), fill=(245, 158, 11, 255), width=5)
        sun = sun.resize((18, 18), Image.Resampling.LANCZOS)

        return (
            ctk.CTkImage(light_image=moon, dark_image=moon, size=(18, 18)),
            ctk.CTkImage(light_image=sun, dark_image=sun, size=(18, 18)),
        )

    def toggle_theme(self):
        """Bấm 1 chạm để chuyển đổi qua lại giữa giao diện Tối (Dark) và Sáng (Light)."""
        self._theme_mode = "Light" if self._theme_mode == "Dark" else "Dark"
        ctk.set_appearance_mode(self._theme_mode)
        if hasattr(self, "btn_theme_toggle"):
            self.btn_theme_toggle.configure(
                image=self._icon_sun if self._theme_mode == "Light" else self._icon_moon
            )

    def change_theme(self, mode):
        self._theme_mode = mode if mode in ("Dark", "Light") else "Dark"
        ctk.set_appearance_mode(mode)
        if hasattr(self, "btn_theme_toggle"):
            self.btn_theme_toggle.configure(
                image=self._icon_sun if self._theme_mode == "Light" else self._icon_moon
            )

    def toggle_password(self):
        if self.entry_code.cget("show") == "*":
            self.entry_code.configure(show="")
            self.btn_eye.configure(text="Ẩn")
        else:
            self.entry_code.configure(show="*")
            self.btn_eye.configure(text="Hiện")

    # ==================== ĐIỀU KHIỂN LUỒNG VIDEO & KẾT NỐI ====================
    def _set_connection_controls_locked(self, locked: bool):
        """Khóa toàn bộ nút chọn Nhà/Trường/Tầng và ô IP khi đang kết nối camera để chống bấm nhầm làm rớt luồng."""
        st = "disabled" if locked else "normal"
        for attr in (
            "seg_source",
            "seg_ip_profile",
            "seg_school_floor",
            "entry_ip",
            "btn_scan_ip",
            "entry_port",
            "entry_code",
        ):
            w = getattr(self, attr, None)
            if w is not None:
                try:
                    w.configure(state=st)
                except Exception:
                    pass

    def toggle_connection(self):
        if self.is_connected:
            self.disconnect_camera()
        else:
            self.connect_camera()

    def connect_camera(self):
        if getattr(self, "_is_connecting", False):
            return
        is_rtsp = self.seg_source.get() != "Webcam PC"
        ip_cur = self.entry_ip.get().strip() if is_rtsp else ""
        port_str = (self.entry_port.get().strip() or "554") if is_rtsp else "554"
        code_str = self.entry_code.get().strip() if is_rtsp else ""

        self._is_connecting = True
        self._set_connection_controls_locked(True)
        if ip_cur:
            self._sync_active_profile_ip()
            self._persist_config_silent()
        src_initial = self.build_rtsp_url() if (not is_rtsp or ip_cur) else ""
        self.btn_connect.configure(text="ĐANG KẾT NỐI 1080P...", fg_color="#d97706", state="disabled")
        self.lbl_header_status.configure(text="● Đang mở luồng 1080p...", text_color="#fbbf24")

        def _tcp_rtsp_ok(host: str, port_val: int, timeout_s: float = 1.2) -> bool:
            if not host:
                return False
            try:
                with socket.create_connection((host, port_val), timeout=timeout_s):
                    return True
            except OSError:
                return False

        def _open_stream(target_src):
            st = VideoStreamThread(target_src)
            st.start()
            start_t = time.time()
            while time.time() - start_t < 5.0:
                ret, frame = st.read()
                if ret and frame is not None:
                    return st, True
                time.sleep(0.1)
            st.stop()
            return None, False

        def _connect_worker():
            try:
                target_src = src_initial
                used_ip = ip_cur
                try:
                    port_int = int(port_str)
                except ValueError:
                    port_int = 554

                # Nếu IP cũ bị DHCP đổi (không nối được TCP 554 hoặc để trống) -> tự quét SADP theo MAC cố định!
                encoded_code = urllib.parse.quote(code_str, safe="")
                if is_rtsp and (not used_ip or not _tcp_rtsp_ok(used_ip, port_int, timeout_s=1.2)):
                    self._safe_after(0, lambda: self.lbl_header_status.configure(
                        text="● IP DHCP thay đổi — đang tự quét MAC camera...",
                        text_color="#38bdf8",
                    ))
                    found_ip, _model = discover_ezviz_camera_ip(timeout=2.2, rtsp_port=port_int)
                    if found_ip:
                        used_ip = found_ip
                        target_src = f"rtsp://admin:{encoded_code}@{found_ip}:{port_int}/h264/ch1/main"
                        self._safe_after(0, lambda f_ip=found_ip: self._apply_discovered_camera_ip(f_ip))

                if is_rtsp and not used_ip:
                    self._safe_after(0, lambda: self._on_connect_fail(
                        "Không quét thấy camera EZVIZ trên mạng Wi-Fi hiện tại. Hãy kiểm tra camera đã vào cùng Wi-Fi."
                    ))
                    return

                st, connected = _open_stream(target_src)
                if not connected and is_rtsp:
                    # Thử quét lại SADP 1 lần nếu IP cũ có thiết bị khác giữ cổng 554 nhưng sai RTSP
                    found_ip, _model = discover_ezviz_camera_ip(timeout=2.0, rtsp_port=port_int)
                    if found_ip and found_ip != used_ip:
                        used_ip = found_ip
                        target_src = f"rtsp://admin:{encoded_code}@{found_ip}:{port_int}/h264/ch1/main"
                        self._safe_after(0, lambda f_ip=found_ip: self._apply_discovered_camera_ip(f_ip))
                        st, connected = _open_stream(target_src)

                if connected and st is not None:
                    self.stream_thread = st
                    self.is_connected = True
                    self._safe_after(0, self._on_connect_success)
                else:
                    self.stream_thread = None
                    self._safe_after(0, lambda: self._on_connect_fail(
                        f"Không nhận được luồng 1080p từ {used_ip}:{port_int}. Vui lòng kiểm tra IP và mã xác thực."
                    ))
            except Exception as e:
                self._safe_after(0, lambda err=str(e): self._on_connect_fail(err))

        threading.Thread(target=_connect_worker, daemon=True).start()

    def _on_connect_success(self):
        self._is_connecting = False
        self._set_connection_controls_locked(True)
        self.btn_connect.configure(text="NGẮT KẾT NỐI", fg_color="#dc2626", hover_color="#b91c1c", state="normal")
        self.lbl_header_status.configure(text="● TRỰC TIẾP 1080P", text_color="#10b981")

    def _on_connect_fail(self, err_msg):
        self._is_connecting = False
        self.is_connected = False
        self._set_connection_controls_locked(False)
        self.btn_connect.configure(text="KẾT NỐI CAMERA 1080P", fg_color="#059669", hover_color="#047857", state="normal")
        self.lbl_header_status.configure(text="● Kết nối thất bại", text_color="#ef4444")
        messagebox.showerror("Thông báo kết nối", err_msg)

    def disconnect_camera(self):
        self._is_connecting = False
        if self.stream_thread:
            self.stream_thread.stop()
            self.stream_thread = None
        self.is_connected = False
        self._set_connection_controls_locked(False)
        self._last_rendered_frame_id = -1
        self._last_fps_str = ""
        self._last_res_str = ""
        self.cached_img_tk = None
        with self._raw_frame_lock:
            self.current_raw_frame = None
            self.current_osd_frame = None
        if getattr(self, "barrier_controller", None) is not None:
            with self._barrier_lock:
                self.barrier_controller.reset_tracking()
                self.latest_barrier_state = None
        self.btn_connect.configure(text="KẾT NỐI CAMERA 1080P", fg_color="#059669", hover_color="#047857", state="normal")
        self.lbl_header_status.configure(text="● Chưa kết nối", text_color="#ef4444")
        self.lbl_fps_pill.configure(text="FPS: 0.0")
        self.video_canvas.delete("all")
        self.canvas_img_id = None

    def toggle_pccc(self):
        self.var_pccc = not self.var_pccc
        if self.var_pccc:
            self.btn_pccc.configure(text="TẮT BÁO ĐỘNG PCCC", fg_color="#b91c1c", hover_color="#dc2626")
        else:
            self.btn_pccc.configure(text="BÁO ĐỘNG PCCC (CHÁY KHẨN CẤP)", fg_color="#991b1b", hover_color="#b91c1c")
        # Đẩy ngay trạng thái PCCC sang Hub / EMQX / ESP32 bất kể xe đang đứng yên hay chưa bật camera
        try:
            self.update_telemetry_cards()
        except Exception:
            pass

    def _get_selected_demo_slots(self):
        """Trả về danh sách các ô mục tiêu đang chọn để mô phỏng (1 ô cụ thể hoặc cả 4 ô)."""
        sel = self.seg_demo_slot.get() if hasattr(self, "seg_demo_slot") else "Tất cả"
        mapping = {
            "Ô 1": ["Slot 1"],
            "Ô 2": ["Slot 2"],
            "Ô 3": ["Slot 3"],
            "Ô 4": ["Slot 4"],
        }
        return [s for s in mapping.get(sel, list(self.slots.keys())) if s in self.slots]

    def clear_demo_overrides(self):
        """Tắt toàn bộ trạng thái mô phỏng thủ công và trả quyền cập nhật về AI camera thực."""
        self.var_pccc = False
        if hasattr(self, "btn_pccc"):
            self.btn_pccc.configure(text="BÁO ĐỘNG PCCC (CHÁY KHẨN CẤP)", fg_color="#991b1b")
        self.demo_overrides.clear()
        for k in self.slots:
            self.slots[k]["occupied"] = False
            self.slots[k]["alignment"] = "NONE"
            self.slots[k]["status"] = "STANDBY"
            self.slots[k]["temp"] = 0.0
            self.slots[k]["cable_state"] = "NONE"
            self.slots[k]["cable_connected"] = False
            self.slots[k]["cable_charger"] = None
            self.slots[k]["settling"] = False
        if hasattr(self, "state_stabilizer") and self.state_stabilizer is not None:
            with self._stabilizer_lock:
                self.state_stabilizer.reset()
        self.update_telemetry_cards()

    def set_demo_state(self, mode):
        self.var_pccc = False
        self.btn_pccc.configure(text="BÁO ĐỘNG PCCC (CHÁY KHẨN CẤP)", fg_color="#991b1b")

        target_slots = self._get_selected_demo_slots()
        for k in target_slots:
            self.demo_overrides.add(k)
            self.slots[k]["settling"] = False
            self.slots[k]["cable_state"] = "NONE"
            self.slots[k]["cable_connected"] = False
            self.slots[k]["cable_charger"] = None

            if mode == "EMPTY":
                # 1. Trống: Nét đứt màu trắng
                self.slots[k]["occupied"] = False
                self.slots[k]["alignment"] = "NONE"
                self.slots[k]["status"] = "STANDBY"
                self.slots[k]["temp"] = 0.0
            elif mode == "ALIGNED":
                # 2. Xe đỗ đúng vị trí: Nét đứt màu xanh lá
                self.slots[k]["occupied"] = True
                self.slots[k]["alignment"] = "ALIGNED"
                self.slots[k]["status"] = "STANDBY"
                self.slots[k]["temp"] = 30.2
            elif mode == "TILTED":
                # 3. Xe đỗ chéo: Nét đứt màu vàng
                self.slots[k]["occupied"] = True
                self.slots[k]["alignment"] = "TILTED"
                self.slots[k]["status"] = "STANDBY"
                self.slots[k]["temp"] = 30.5
            elif mode == "MISALIGNED":
                # 4. Xe đỗ lệch vạch: Nét đứt màu đỏ
                self.slots[k]["occupied"] = True
                self.slots[k]["alignment"] = "MISALIGNED"
                self.slots[k]["status"] = "STANDBY"
                self.slots[k]["temp"] = 30.5
            elif mode == "NORMAL":
                # 5. Đang sạc bình thường: Nét liền xanh lá
                self.slots[k]["occupied"] = True
                self.slots[k]["alignment"] = "ALIGNED"
                self.slots[k]["temp"] = 32.0
                self.slots[k]["status"] = "CHARGING"
                self.slots[k]["cable_state"] = "CONNECTED"
                self.slots[k]["cable_connected"] = True
                self.slots[k]["cable_charger"] = "Trụ sạc EV 1" if k in ("Slot 1", "Slot 2") else "Trụ sạc EV 2"
            elif mode == "WARN":
                # 6. Cảnh báo nhiệt độ: Nét liền vàng cam
                self.slots[k]["occupied"] = True
                self.slots[k]["alignment"] = "ALIGNED"
                self.slots[k]["temp"] = 48.5
                self.slots[k]["status"] = "WARN_OVERHEAT"
                self.slots[k]["cable_state"] = "CONNECTED"
                self.slots[k]["cable_connected"] = True
                self.slots[k]["cable_charger"] = "Trụ sạc EV 1" if k in ("Slot 1", "Slot 2") else "Trụ sạc EV 2"
            elif mode == "DANGER":
                # 7. Nguy cơ cháy nổ: Nét liền đỏ
                self.slots[k]["occupied"] = True
                self.slots[k]["alignment"] = "ALIGNED"
                self.slots[k]["temp"] = 65.2
                self.slots[k]["status"] = "DANGER_OVERHEAT"
                self.slots[k]["cable_state"] = "CONNECTED"
                self.slots[k]["cable_connected"] = True
                self.slots[k]["cable_charger"] = "Trụ sạc EV 1" if k in ("Slot 1", "Slot 2") else "Trụ sạc EV 2"

        self.update_telemetry_cards()

    # ==================== VẼ ĐÈ OSD ĐA GIÁC (POLYGON) BÁM SÁT 1080P ====================
    def apply_osd(self, frame):
        h_frame, w_frame = frame.shape[:2]
        self.raw_w = w_frame
        self.raw_h = h_frame
        blink = (int(time.time() * 3) % 2 == 0)

        # 1. Báo động cháy PCCC cấp 3
        if self.var_pccc:
            if blink:
                cv2.rectangle(frame, (8, 8), (w_frame - 8, h_frame - 8), (0, 0, 255), 14)
                overlay = frame.copy()
                cv2.rectangle(overlay, (0, 0), (w_frame, 110), (0, 0, 200), -1)
                cv2.addWeighted(overlay, 0.7, frame, 0.3, 0, frame)
                cv2.putText(frame, "[CANH BAO PCCC: NGUY CO CHAY NO PIN EV]",
                            (40, 75), cv2.FONT_HERSHEY_SIMPLEX, 1.5, (255, 255, 255), 3)
            return frame

        scale_x = w_frame / 1920.0
        scale_y = h_frame / 1080.0

        # 2. Xử lý khi camera chưa thấy đối tượng (chưa khóa) HOẶC bị vật cản che khuất (đã khóa)
        if self.is_connected:
            has_visible_target = (
                bool(getattr(self, "scene_has_parking_lot", False))
                if self.is_slots_locked
                else bool(getattr(self, "has_detected_target", False) and getattr(self, "scene_has_parking_lot", False))
            )
            if not has_visible_target:
                font = cv2.FONT_HERSHEY_SIMPLEX
                if self.is_slots_locked:
                    # Trường hợp 3 (Đã khóa đang giám sát mà bị che): Phát CẢNH BÁO VẬT CẢN CHE KHUẤT
                    border_col = (0, 140, 255) if blink else (0, 80, 220)
                    border_thk = max(6, int(round(10 * scale_x)))
                    cv2.rectangle(frame, (5, 5), (w_frame - 5, h_frame - 5), border_col, border_thk)

                    banner_h = max(64, int(round(88 * scale_y)))
                    banner_roi = frame[0:banner_h, 0:w_frame]
                    banner_overlay = np.full_like(banner_roi, (0, 95, 220))
                    cv2.addWeighted(banner_overlay, 0.78, banner_roi, 0.22, 0, banner_roi)

                    warn_txt = "[CANH BAO: VAT CAN CHE KHUAT CAMERA! VUI LONG KIEM TRA TAM NHIN]"
                    w_scale = 1.05 * scale_x
                    w_thk = max(2, int(round(3 * scale_x)))
                    (tw, th), _ = cv2.getTextSize(warn_txt, font, w_scale, w_thk)
                    tx = max(20, (w_frame - tw) // 2)
                    ty = (banner_h + th) // 2
                    cv2.putText(frame, warn_txt, (tx, ty), font, w_scale, (255, 255, 255), w_thk, cv2.LINE_AA)

                    pill_txt = "[CANH BAO: VAT CAN CHE KHUAT]"
                    pill_col = (0, 165, 255)
                else:
                    # Chưa khóa, chưa thấy sa bàn 4 ô -> Chờ đối tượng, không vẽ khung giả
                    pill_txt = "[CHO DOI TUONG: CHUA THAY SA BAN 4 O]"
                    pill_col = (0, 200, 255)

                f_scale = 0.62 * scale_x
                (lw, lh), _ = cv2.getTextSize(pill_txt, font, f_scale, 2)
                px1 = max(12, w_frame - lw - 38)
                py1 = max(12, h_frame - lh - 38)
                px2 = min(w_frame - 12, w_frame - 16)
                py2 = min(h_frame - 12, h_frame - 14)
                cv2.rectangle(frame, (px1, py1), (px2, py2), (20, 24, 33), -1)
                cv2.rectangle(frame, (px1, py1), (px2, py2), pill_col, 1, cv2.LINE_AA)
                cv2.putText(
                    frame, pill_txt, (px1 + 10, py2 - 8),
                    font, f_scale, pill_col, 2, cv2.LINE_AA
                )
                return frame

        badges = []

        for slot_name, info in self.slots.items():
            pts = info["points"]
            scaled_pts = []
            for p in pts:
                px = max(0, min(w_frame - 1, int(round(p[0] * scale_x))))
                py = max(0, min(h_frame - 1, int(round(p[1] * scale_y))))
                scaled_pts.append([px, py])
            np_pts = np.array(scaled_pts, dtype=np.int32).reshape((-1, 1, 2))

            temp = info.get("temp", 30.0)
            status = info.get("status", "STANDBY")
            occupied = info.get("occupied", False)
            align = info.get("alignment", "NONE")
            c_state = info.get("cable_state", "CONNECTED" if info.get("cable_connected", False) else "NONE")
            cable_conn = (c_state == "CONNECTED") and occupied
            cable_in_slot = (c_state == "IN_SLOT_UNPLUGGED")
            cable_charger = info.get("cable_charger")
            ev_short = to_ascii_osd(cable_charger[-4:]) if cable_charger else "EV"

            # ----------------------------------------------------
            # PHÂN LOẠI TRẠNG THÁI HIỂN THỊ OSD (3 TRẠNG THÁI DÂY SẠC):
            # - Đã kết nối dây (EV <-> Xe) / PCCC khi sạc: NÉT LIỀN
            # - Dây đã đưa vào ô nhưng chưa kết nối / Chưa đưa dây vào ô: NÉT ĐỨT
            # ----------------------------------------------------
            if status == "DANGER_OVERHEAT" or temp >= 60.0:
                is_dashed = False
                color = (0, 0, 255) if blink else (100, 100, 255)
                status_txt = "NGUY HIEM CHAY NO!"
                border_thick = 4
                fill_color = (0, 0, 200)
                fill_alpha = 0.25
            elif status == "WARN_OVERHEAT" or temp >= 40.0:
                is_dashed = False
                color = (0, 165, 255)  # Vàng cam
                status_txt = "CANH BAO NHIET DO"
                border_thick = 3
                fill_color = (0, 140, 255)
                fill_alpha = 0.18
            elif status == "CHARGING":
                is_dashed = False
                color = (0, 255, 0)  # Xanh lá nét liền
                status_txt = f"DANG SAC ({ev_short})" if cable_conn else "DANG SAC: AN TOAN"
                border_thick = 3
                fill_color = (0, 200, 0)
                fill_alpha = 0.15
            elif status == "PLUGGED" or (occupied and align == "ALIGNED" and cable_conn):
                is_dashed = False
                color = (0, 255, 160)  # Xanh ngọc nét liền: đã cắm dây (chưa sạc)
                status_txt = f"DA CAM DAY ({ev_short})"
                border_thick = 3
                fill_color = (0, 220, 140)
                fill_alpha = 0.14
            else:
                # Trạng thái vị trí đỗ xe (NÉT ĐỨT)
                is_dashed = True
                if not occupied:
                    if cable_in_slot:
                        color = (0, 215, 255)
                        status_txt = "DAY TRONG O - CHUA KET NOI"
                        border_thick = 2
                        fill_color = (0, 180, 255)
                        fill_alpha = 0.08
                    else:
                        color = (255, 255, 255)
                        status_txt = "Trong"
                        border_thick = 2
                        fill_color = None
                        fill_alpha = 0.0
                elif align == "MISALIGNED":
                    color = (0, 0, 255)
                    if cable_conn:
                        status_txt = f"DO LECH - DA KET NOI DAY ({ev_short})"
                    elif cable_in_slot:
                        status_txt = "DO LECH - DAY CHUA KET NOI"
                    else:
                        status_txt = "DO LECH VACH!"
                    border_thick = 3
                    fill_color = (0, 0, 220)
                    fill_alpha = 0.14
                elif align == "TILTED":
                    color = (0, 215, 255)
                    if cable_conn:
                        status_txt = f"DO CHEO - DA KET NOI DAY ({ev_short})"
                    elif cable_in_slot:
                        status_txt = "DO CHEO - DAY CHUA KET NOI"
                    else:
                        status_txt = "DO CHEO - CAN CHINH THANG"
                    border_thick = 3
                    fill_color = (0, 215, 255)
                    fill_alpha = 0.14
                else:
                    if cable_in_slot:
                        color = (255, 215, 0)  # Xanh lam sáng: dây đã đưa vào ô nhưng chưa kết nối
                        status_txt = "DAY TRONG O - CHUA KET NOI"
                        border_thick = 3
                        fill_color = (255, 200, 0)
                        fill_alpha = 0.14
                    else:
                        color = (0, 255, 0)
                        status_txt = "DO DUNG - CHUA CO DAY"
                        border_thick = 3
                        fill_color = (0, 220, 0)
                        fill_alpha = 0.14

            # Phủ màu mờ cục bộ theo bbox của từng ô (tránh copy/addWeighted toàn ảnh 1080p!)
            if fill_color is not None and fill_alpha > 0:
                rx, ry, rw, rh = cv2.boundingRect(np_pts)
                rx2 = min(w_frame, rx + rw)
                ry2 = min(h_frame, ry + rh)
                if rx2 > rx and ry2 > ry:
                    roi = frame[ry:ry2, rx:rx2]
                    roi_overlay = roi.copy()
                    cv2.fillPoly(roi_overlay, [np_pts - [rx, ry]], fill_color)
                    cv2.addWeighted(roi_overlay, fill_alpha, roi, 1.0 - fill_alpha, 0, roi)

            # Vẽ viền đa giác: Nét đứt hoặc Nét liền
            if is_dashed:
                draw_dashed_polygon(frame, scaled_pts, color, thickness=border_thick, dash_len=14, gap_len=8)
            else:
                cv2.polylines(frame, [np_pts], True, color, border_thick, cv2.LINE_AA)

            # Đặt nhãn dán (badge) ở PHÍA DƯỚI ô nhận diện (căn theo tâm cạnh đáy & chống đè chữ)
            pts_sorted_y = sorted(scaled_pts, key=lambda p: p[1])
            bot_pts = pts_sorted_y[-2:] if len(pts_sorted_y) >= 2 else scaled_pts
            cx = int(np.mean([p[0] for p in bot_pts]))
            max_y = max([p[1] for p in scaled_pts])
            if is_dashed or not occupied or temp is None or temp <= 0:
                badge_txt = f"{slot_name}: [{status_txt}]"
            else:
                badge_txt = f"{slot_name}: {temp:.1f}C [{status_txt}]"
            font = cv2.FONT_HERSHEY_SIMPLEX
            font_scale = 0.52 * scale_x
            thickness = 2
            (tw, th), _ = cv2.getTextSize(badge_txt, font, font_scale, thickness)

            bx1 = max(5, min(w_frame - tw - 21, cx - tw // 2 - 8))
            by1 = max(5, min(h_frame - th - 15, max_y + 8))
            bx2 = bx1 + tw + 16
            by2 = by1 + th + 10

            # Dòng cảm biến ESP32 (Khoảng cách HC-SR04 + Nhiệt độ DS18B20) ngay dưới nhãn từng ô để xác thực trực quan
            esp_live_osd = self._is_esp_edge_fresh()
            sub_txt = ""
            sub_col = (200, 220, 240)
            if esp_live_osd:
                e_d = info.get("esp_dist_cm")
                e_uok = info.get("esp_ultra_ok")
                e_uoor = bool(info.get("esp_ultra_oor", False))
                e_t = info.get("esp_temp_c")
                e_tok = info.get("esp_temp_ok")
                d_bad = (e_uok is False) or (e_d is None) or (e_d <= 0.0)
                t_bad = (e_tok is False) or (e_t is None)
                d_part = "SA:LOI!" if d_bad else (">200cm" if (e_uoor or e_d >= 199.5) else f"{e_d:.1f}cm")
                t_part = "T:LOI!" if (e_tok is False) else ("T:--!" if e_t is None else f"{e_t:.1f}C")
                sub_txt = f"ESP {d_part} | {t_part}"
                sub_col = (60, 60, 255) if (d_bad or t_bad) else (120, 255, 160)

            badges.append({
                "txt": badge_txt, "col": color, "rect": [bx1, by1, bx2, by2],
                "font": font, "scale": font_scale, "thk": thickness, "cx": cx, "by2": by2,
                "th": th, "sub_txt": sub_txt, "sub_col": sub_col,
            })

        # Chống đè chữ: Nếu 2 nhãn dán gần nhau, so le nhẹ xuống phía dưới theo trục Y (không đè ngược lên ô)
        for i in range(len(badges)):
            b1 = badges[i]
            for j in range(i + 1, len(badges)):
                b2 = badges[j]
                if abs(b1["cx"] - b2["cx"]) < (b1["rect"][2] - b1["rect"][0] + b2["rect"][2] - b2["rect"][0]) // 2 + 8:
                    if abs(b1["rect"][1] - b2["rect"][1]) < 28:
                        diff = 28 - abs(b1["rect"][1] - b2["rect"][1])
                        b2["rect"][1] = min(h_frame - b2["th"] - 15, b2["rect"][1] + diff)
                        b2["rect"][3] = b2["rect"][1] + (b2["th"] + 10)
                        b2["by2"] = b2["rect"][3]

        for b in badges:
            bx1, by1, bx2, by2 = b["rect"]
            cv2.rectangle(frame, (bx1, by1), (bx2, by2), (20, 24, 33), -1)
            cv2.rectangle(frame, (bx1, by1), (bx2, by2), b["col"], 1, cv2.LINE_AA)
            cv2.putText(frame, b["txt"], (bx1 + 8, b["by2"] - 5), b["font"], b["scale"], (255, 255, 255), b["thk"], cv2.LINE_AA)
            sub_t = b.get("sub_txt")
            if sub_t:
                s_scale = max(0.38, 0.43 * scale_x)
                (stw, sth), _ = cv2.getTextSize(sub_t, b["font"], s_scale, 1)
                sx1 = max(5, min(w_frame - stw - 14, b["cx"] - stw // 2 - 6))
                sy1 = min(h_frame - sth - 8, by2 + 2)
                sx2 = sx1 + stw + 12
                sy2 = sy1 + sth + 6
                cv2.rectangle(frame, (sx1, sy1), (sx2, sy2), (12, 18, 30), -1)
                cv2.rectangle(frame, (sx1, sy1), (sx2, sy2), b["sub_col"], 1, cv2.LINE_AA)
                cv2.putText(frame, sub_t, (sx1 + 6, sy2 - 3), b["font"], s_scale, b["sub_col"], 1, cv2.LINE_AA)


        # ==================== VẼ 2 TRỤ SẠC EV: NÉT LIỀN MÀU XANH DƯƠNG (BẬT/TẮT THEO Ý MUỐN) ====================
        if self._is_ev_detection_enabled() and hasattr(self, "ev_chargers") and self.ev_chargers:
            blue_color = (255, 120, 0)  # BGR: Xanh dương chuẩn (Dodger Blue)
            border_thick = max(2, int(round(2.5 * scale_x)))
            for ev_name, ev_info in self.ev_chargers.items():
                pts = ev_info.get("points", [])
                if len(pts) >= 4:
                    scaled_ev_pts = []
                    for p in pts:
                        px = max(0, min(w_frame - 1, int(round(p[0] * scale_x))))
                        py = max(0, min(h_frame - 1, int(round(p[1] * scale_y))))
                        scaled_ev_pts.append([px, py])
                    np_ev_pts = np.array(scaled_ev_pts, dtype=np.int32).reshape((-1, 1, 2))

                    # 1. Nét liền màu xanh dương theo yêu cầu người dùng
                    cv2.polylines(frame, [np_ev_pts], isClosed=True, color=blue_color,
                                  thickness=border_thick, lineType=cv2.LINE_AA)

                    # 2. Badge định danh trụ sạc EV đặt ở PHÍA DƯỚI khung trụ sạc (tránh đè nhãn các ô đỗ phía trên)
                    ev_cx = int(np.mean([p[0] for p in scaled_ev_pts]))
                    ev_max_y = max([p[1] for p in scaled_ev_pts])
                    ev_badge_txt = f"[{to_ascii_osd(ev_name)}]"
                    font = cv2.FONT_HERSHEY_SIMPLEX
                    font_scale = 0.50 * scale_x
                    thickness = 2
                    (tw, th), _ = cv2.getTextSize(ev_badge_txt, font, font_scale, thickness)
                    bx1 = max(5, min(w_frame - tw - 21, ev_cx - tw // 2 - 8))
                    by1 = max(5, min(h_frame - th - 13, ev_max_y + 8))
                    bx2 = bx1 + tw + 16
                    by2 = by1 + th + 8
                    cv2.rectangle(frame, (bx1, by1), (bx2, by2), (20, 24, 33), -1)
                    cv2.rectangle(frame, (bx1, by1), (bx2, by2), blue_color, 1, cv2.LINE_AA)
                    cv2.putText(frame, ev_badge_txt, (bx1 + 8, by2 - 5), font, font_scale,
                                (255, 255, 255), thickness, cv2.LINE_AA)

        # ==================== HIỂN THỊ KHUNG NHẬN DIỆN XE (CHỈ HIỆN KHI BẬT CÔNG TẮC SAU KHI KHÓA Ô) ====================
        show_car_detect = (
            self.is_slots_locked
            and hasattr(self, "switch_show_car_detect")
            and bool(self.switch_show_car_detect.get())
        )
        if show_car_detect:
            font_car = cv2.FONT_HERSHEY_SIMPLEX
            yolo_box_color = (255, 190, 0)  # Xanh cyan-blue sắc nét chuẩn YOLO (BGR)
            for slot_name, info in self.slots.items():
                if not info.get("occupied", False):
                    continue
                det_sc = float(info.get("car_det_score", 0.0))
                if det_sc <= 0.0:
                    det_sc = float(info.get("car_confidence", 0.0))

                # Vẽ tứ giác 4 góc phối cảnh 3D (BEV Homography) ôm khít toàn bộ thân xe ở cả 4 ô đỗ
                c_quad = info.get("car_quad")
                thk_b = max(2, int(round(2.5 * scale_x)))
                if c_quad is not None and len(c_quad) == 4:
                    sc_quad = np.array(
                        [
                            [
                                max(2, min(w_frame - 3, int(round(p[0] * scale_x)))),
                                max(2, min(h_frame - 3, int(round(p[1] * scale_y)))),
                            ]
                            for p in c_quad
                        ],
                        dtype=np.int32,
                    )
                    cv2.polylines(frame, [sc_quad.reshape((-1, 1, 2))], True, (16, 20, 28), thk_b + 2, cv2.LINE_AA)
                    cv2.polylines(frame, [sc_quad.reshape((-1, 1, 2))], True, yolo_box_color, thk_b, cv2.LINE_AA)
                    lbl_anchor_x = int(sc_quad[0, 0])
                    lbl_anchor_y = int(min(sc_quad[0, 1], sc_quad[1, 1]))
                else:
                    c_bbox = info.get("car_bbox")
                    if c_bbox is None or len(c_bbox) != 4:
                        continue
                    bx1 = max(2, min(w_frame - 3, int(round(c_bbox[0] * scale_x))))
                    by1 = max(2, min(h_frame - 3, int(round(c_bbox[1] * scale_y))))
                    bx2 = max(bx1 + 6, min(w_frame - 2, int(round(c_bbox[2] * scale_x))))
                    by2 = max(by1 + 6, min(h_frame - 2, int(round(c_bbox[3] * scale_y))))
                    cv2.rectangle(frame, (bx1, by1), (bx2, by2), (16, 20, 28), thk_b + 2, cv2.LINE_AA)
                    cv2.rectangle(frame, (bx1, by1), (bx2, by2), yolo_box_color, thk_b, cv2.LINE_AA)
                    lbl_anchor_x, lbl_anchor_y = bx1, by1

                # Nhãn nền đặc đặt gọn ngay góc trên-trái kèm điểm đánh giá trung thực kiểu YOLO (car 0.91)
                car_tag = f"car {det_sc:.2f}" if det_sc > 0 else "car"
                f_car = max(0.42, 0.50 * scale_x)
                thk_t = max(1, int(round(1.6 * scale_x)))
                (ctw, cth), _ = cv2.getTextSize(car_tag, font_car, f_car, thk_t)
                pad_x = max(5, int(round(6 * scale_x)))
                pad_y = max(4, int(round(5 * scale_y)))
                lbl_x1 = max(2, min(w_frame - ctw - 2 * pad_x - 2, lbl_anchor_x))
                lbl_x2 = min(w_frame - 2, lbl_x1 + ctw + 2 * pad_x)
                lbl_y2 = lbl_anchor_y
                lbl_y1 = lbl_y2 - (cth + 2 * pad_y)
                if lbl_y1 < 2:
                    lbl_y1 = lbl_anchor_y
                    lbl_y2 = min(h_frame - 2, lbl_anchor_y + cth + 2 * pad_y)
                cv2.rectangle(frame, (lbl_x1, lbl_y1), (lbl_x2, lbl_y2), yolo_box_color, -1)
                cv2.putText(
                    frame,
                    car_tag,
                    (lbl_x1 + pad_x, lbl_y2 - pad_y),
                    font_car,
                    f_car,
                    (15, 20, 28),
                    thk_t,
                    cv2.LINE_AA,
                )

        # ==================== NHẬN DIỆN SÚNG SẠC (ĐẦU MÀU ĐEN DÂY XANH) + CỔNG SẠC (ĐẦU ĐEN TRÊN XE) ====================
        if self.is_slots_locked and hasattr(self, "_cable_osd_lock"):
            with self._cable_osd_lock:
                plug_markers = list(self.detected_cables_osd.get("plug_markers", []))
                port_markers = list(self.detected_cables_osd.get("port_markers", []))
                conn_lines = list(self.detected_cables_osd.get("connected", []))
                in_slot_lines = list(self.detected_cables_osd.get("in_slot_unplugged", []))
                out_lines = list(self.detected_cables_osd.get("outside_unplugged", []))

            # 1. Đường dây sạc (chạy ngầm - chỉ vẽ khi người dùng BẬT công tắc 'Hiển thị đường dây sạc')
            show_wire = hasattr(self, "switch_show_cable_wire") and bool(self.switch_show_cable_wire.get())
            if show_wire:
                def _scale_pls(pls):
                    if abs(scale_x - 1.0) < 1e-3 and abs(scale_y - 1.0) < 1e-3:
                        return pls
                    return [np.round(p.astype(np.float32) * [scale_x, scale_y]).astype(np.int32) for p in pls]

                if conn_lines:
                    thk_c = max(2, int(round(3.0 * scale_x)))
                    s_pls = _scale_pls(conn_lines)
                    cv2.polylines(frame, s_pls, isClosed=False, color=(12, 22, 20), thickness=thk_c + 2, lineType=cv2.LINE_AA)
                    cv2.polylines(frame, s_pls, isClosed=False, color=(0, 255, 180), thickness=thk_c, lineType=cv2.LINE_AA)
                if in_slot_lines:
                    thk_u = max(2, int(round(2.5 * scale_x)))
                    s_pls = _scale_pls(in_slot_lines)
                    cv2.polylines(frame, s_pls, isClosed=False, color=(18, 22, 28), thickness=thk_u + 2, lineType=cv2.LINE_AA)
                    cv2.polylines(frame, s_pls, isClosed=False, color=(0, 215, 255), thickness=thk_u, lineType=cv2.LINE_AA)
                if out_lines:
                    thk_o = max(2, int(round(2.5 * scale_x)))
                    s_pls = _scale_pls(out_lines)
                    cv2.polylines(frame, s_pls, isClosed=False, color=(18, 22, 28), thickness=thk_o + 2, lineType=cv2.LINE_AA)
                    cv2.polylines(frame, s_pls, isClosed=False, color=(0, 140, 255), thickness=thk_o, lineType=cv2.LINE_AA)

            # 2. Hiển thị CỔNG SẠC CHỈ khi xe đã vào chuồng đỗ đúng (ngoài phạm vi chuồng chỉ nhận diện xe!)
            show_port = (
                not hasattr(self, "switch_show_charging_port")
                or bool(self.switch_show_charging_port.get())
            )
            for pm in (port_markers if show_port else []):
                pm_slot = pm.get("slot")
                if pm_slot and pm_slot in self.slots:
                    s_info = self.slots[pm_slot]
                    if (not s_info.get("occupied", False)) or s_info.get("alignment", "NONE") != "ALIGNED":
                        continue
                p_pt = pm.get("port_point")
                p_bbox = pm.get("port_bbox")
                p_poly = pm.get("port_poly")
                p_state = pm.get("state", "READY")
                if p_pt is None or p_bbox is None or len(p_bbox) != 4:
                    continue
                p_col = (0, 255, 160) if p_state == "CONNECTED" else (255, 110, 235)
                p_lbl = "[CONG SAC: DA CAM]" if p_state == "CONNECTED" else "[CONG SAC]"

                px1 = max(2, min(w_frame - 3, int(round(p_bbox[0] * scale_x))))
                py1 = max(2, min(h_frame - 3, int(round(p_bbox[1] * scale_y))))
                px2 = max(px1 + 10, min(w_frame - 2, int(round(p_bbox[2] * scale_x))))
                py2 = max(py1 + 6, min(h_frame - 2, int(round(p_bbox[3] * scale_y))))
                ppx = max(6, min(w_frame - 6, int(round(p_pt[0] * scale_x))))
                ppy = max(6, min(h_frame - 6, int(round(p_pt[1] * scale_y))))

                thk_p = max(2, int(round(2.0 * scale_x)))
                if p_poly is not None and len(p_poly) == 4:
                    sc_poly = np.array(
                        [[max(2, min(w_frame - 2, int(round(pt_v[0] * scale_x)))),
                          max(2, min(h_frame - 2, int(round(pt_v[1] * scale_y))))] for pt_v in p_poly],
                        dtype=np.int32,
                    ).reshape((-1, 1, 2))
                    cv2.polylines(frame, [sc_poly], True, (15, 20, 25), thk_p + 2, cv2.LINE_AA)
                    cv2.polylines(frame, [sc_poly], True, p_col, thk_p, cv2.LINE_AA)
                else:
                    cv2.rectangle(frame, (px1, py1), (px2, py2), (15, 20, 25), thk_p + 2, cv2.LINE_AA)
                    cv2.rectangle(frame, (px1, py1), (px2, py2), p_col, thk_p, cv2.LINE_AA)
                cv2.circle(frame, (ppx, ppy), max(3, int(round(4.0 * scale_x))), p_col, -1, cv2.LINE_AA)

                # Đặt nhãn gọn ngay dưới cổng sạc (tránh đè nhãn SUNG SAC phía trên)
                f_sp = 0.38 * scale_x
                (ptw, pth), _ = cv2.getTextSize(p_lbl, cv2.FONT_HERSHEY_SIMPLEX, f_sp, 1)
                ptx = max(6, min(w_frame - ptw - 10, ppx - ptw // 2))
                pty = min(h_frame - 8, py2 + pth + 8)
                cv2.rectangle(frame, (ptx - 4, pty - pth - 4), (ptx + ptw + 4, pty + 3), (20, 24, 33), -1)
                cv2.rectangle(frame, (ptx - 4, pty - pth - 4), (ptx + ptw + 4, pty + 3), p_col, 1, cv2.LINE_AA)
                cv2.putText(frame, p_lbl, (ptx, pty), cv2.FONT_HERSHEY_SIMPLEX, f_sp, p_col, 1, cv2.LINE_AA)

            # 3. Quy tắc 5A: CHỈ hiển thị SÚNG SẠC khi đã đưa vào ô xe đỗ đúng (bỏ hiển thị súng nằm ngoài ô)
            for mk in plug_markers:
                m_state = mk.get("state", "OUTSIDE")
                if m_state not in ("CONNECTED", "IN_SLOT_UNPLUGGED"):
                    continue
                pt = mk.get("plug_point")
                bbox = mk.get("plug_bbox")
                chg = mk.get("charger")
                if pt is None:
                    continue

                px = max(10, min(w_frame - 10, int(round(pt[0] * scale_x))))
                py = max(10, min(h_frame - 10, int(round(pt[1] * scale_y))))
                ev_tag = to_ascii_osd(chg[-4:]) if chg else "EV"

                if m_state == "CONNECTED":
                    col = (0, 255, 160)   # Xanh ngọc sáng: Đầu kim biến mất + dây cố định -> Đã cắm khít
                    lbl = f"[SUNG SAC: DA CAM {ev_tag}]"
                else:
                    col = (0, 215, 255)   # Vàng: Súng sạc đã vào ô nhưng chưa cắm khít / còn thấy đầu kim
                    lbl = "[SUNG SAC: CHUA CAM (LO KIM)]" if mk.get("pin_visible", False) else "[SUNG SAC: CHUA CAM]"

                # Vẽ khung góc định vị (corner-bracket box) gọn gàng ôm khít ĐẦU MÀU ĐEN (SÚNG SẠC)
                if bbox is not None and len(bbox) == 4:
                    x1 = max(2, min(w_frame - 3, int(round(bbox[0] * scale_x))))
                    y1 = max(2, min(h_frame - 3, int(round(bbox[1] * scale_y))))
                    x2 = max(x1 + 12, min(w_frame - 2, int(round(bbox[2] * scale_x))))
                    y2 = max(y1 + 12, min(h_frame - 2, int(round(bbox[3] * scale_y))))
                    clen = max(7, min(14, (x2 - x1) // 3, (y2 - y1) // 3))
                    thk = max(2, int(round(2.5 * scale_x)))
                    for (ax, ay, bx_c, by_c, cx_c, cy_c) in [
                        (x1, y1 + clen, x1, y1, x1 + clen, y1),
                        (x2 - clen, y1, x2, y1, x2, y1 + clen),
                        (x1, y2 - clen, x1, y2, x1 + clen, y2),
                        (x2 - clen, y2, x2, y2, x2, y2 - clen),
                    ]:
                        pts_c = np.array([[ax, ay], [bx_c, by_c], [cx_c, cy_c]], dtype=np.int32).reshape(-1, 1, 2)
                        cv2.polylines(frame, [pts_c], False, (15, 20, 25), thk + 2, cv2.LINE_AA)
                        cv2.polylines(frame, [pts_c], False, col, thk, cv2.LINE_AA)
                    anchor_y = y1
                else:
                    anchor_y = py - 12

                # Chấm tâm chính xác trên súng sạc màu đen
                r_dot = max(4, int(round(5.5 * scale_x)))
                cv2.circle(frame, (px, py), r_dot + 2, (15, 20, 25), -1, cv2.LINE_AA)
                cv2.circle(frame, (px, py), r_dot, col, -1, cv2.LINE_AA)

                # Nhãn gọn ngay phía trên súng sạc
                f_sc = 0.42 * scale_x
                (utw, uth), _ = cv2.getTextSize(lbl, cv2.FONT_HERSHEY_SIMPLEX, f_sc, 1)
                tx = max(6, min(w_frame - utw - 10, px - utw // 2))
                ty = max(uth + 10, anchor_y - 6)
                cv2.rectangle(frame, (tx - 5, ty - uth - 5), (tx + utw + 5, ty + 4), (20, 24, 33), -1)
                cv2.rectangle(frame, (tx - 5, ty - uth - 5), (tx + utw + 5, ty + 4), col, 1, cv2.LINE_AA)
                cv2.putText(frame, lbl, (tx, ty), cv2.FONT_HERSHEY_SIMPLEX, f_sc, col, 1, cv2.LINE_AA)

        # Nhãn trạng thái Khóa / Căn chỉnh khung ô đỗ
        # ==================== VẼ VẠCH BARIE + 3 VÙNG TRƯỚC/DƯỚI/SAU + XE TỰ DO ====================
        self._draw_barrier_osd(frame, scale_x, scale_y)

        if getattr(self, "is_slots_locked", False):
            lock_txt = "[LOCKED: DA KHOA 4 O - GIAM SAT XE]"
            lock_col = (0, 230, 0)
        else:
            streak = getattr(self, "calib_stable_streak", 0)
            target_dur = getattr(self, "calib_duration_target", 3.0)
            start_t = getattr(self, "calib_start_time", None)
            if start_t is not None:
                rem_sec = max(0.0, target_dur - (time.time() - start_t))
                lock_txt = f"[QUET ON DINH: {rem_sec:.1f}s / {int(target_dur)}s (STABLE: {streak}F)]"
            else:
                lock_txt = f"[QUET ON DINH: {int(target_dur)}s CON LAI (STABLE: {streak}F)]"
            lock_col = (0, 180, 255)

        (lw, lh), _ = cv2.getTextSize(lock_txt, cv2.FONT_HERSHEY_SIMPLEX, 0.65 * scale_x, 2)
        cv2.putText(frame, lock_txt, (w_frame - lw - 25, h_frame - 25),
                    cv2.FONT_HERSHEY_SIMPLEX, 0.65 * scale_x, lock_col, 2, cv2.LINE_AA)

        return frame

    def _draw_barrier_osd(self, frame, scale_x: float, scale_y: float):
        """Vẽ trực quan vạch Barie (P1->P2), 3 vùng Trước/Dưới/Sau, xe tự do và chế độ vẽ tương tác."""
        h_frame, w_frame = frame.shape[:2]
        font = cv2.FONT_HERSHEY_SIMPLEX

        # 1. Hiển thị hướng dẫn & đường xem trước khi người dùng đang click chọn 2 điểm P1 -> P2
        if getattr(self, "_barrier_draw_mode", False):
            banner = "[VE VACH BARIE] Click 2 diem P1 -> P2 tren video | Chuot phai de huy"
            (bw, bh), _ = cv2.getTextSize(banner, font, 0.62 * scale_x, 2)
            bx1 = max(10, (w_frame - bw) // 2 - 14)
            cv2.rectangle(frame, (bx1, 14), (bx1 + bw + 28, 14 + bh + 18), (15, 23, 42), -1)
            cv2.rectangle(frame, (bx1, 14), (bx1 + bw + 28, 14 + bh + 18), (255, 190, 0), 2, cv2.LINE_AA)
            cv2.putText(frame, banner, (bx1 + 14, 14 + bh + 8), font, 0.62 * scale_x, (255, 235, 140), 2, cv2.LINE_AA)
            if len(self._barrier_draw_pts) == 1:
                p1 = self._barrier_draw_pts[0]
                s1 = (int(round(p1[0] * scale_x)), int(round(p1[1] * scale_y)))
                cv2.circle(frame, s1, 7, (0, 220, 255), -1, cv2.LINE_AA)
                if self._barrier_hover_pt is not None:
                    hp = self._barrier_hover_pt
                    s2 = (int(round(hp[0] * scale_x)), int(round(hp[1] * scale_y)))
                    cv2.line(frame, s1, s2, (0, 220, 255), 3, cv2.LINE_AA)
                    cv2.circle(frame, s2, 6, (0, 255, 128), -1, cv2.LINE_AA)

        ctrl = getattr(self, "barrier_controller", None)
        if ctrl is None:
            return

        slot_pts_dict = {
            k: v.get("points", []) for k, v in (getattr(self, "slots", None) or {}).items() if len(v.get("points", [])) == 4
        }
        ev_pts_dict = {
            k: v.get("points", []) for k, v in (getattr(self, "ev_chargers", None) or {}).items() if len(v.get("points", [])) >= 4
        }
        with self._barrier_lock:
            if not bool(ctrl.config.get("enabled", True)):
                return
            b_state = dict(self.latest_barrier_state) if isinstance(self.latest_barrier_state, dict) else {}
            geom = ctrl.get_geometry(1920, 1080, slots_pts=slot_pts_dict, ev_pts=ev_pts_dict)
        if geom is None:
            return

        def _scale_poly(poly):
            return np.array(
                [[max(0, min(w_frame - 1, int(round(p[0] * scale_x)))), max(0, min(h_frame - 1, int(round(p[1] * scale_y))))] for p in poly],
                dtype=np.int32,
            )

        before_p = _scale_poly(geom["before_poly"])
        under_p = _scale_poly(geom["under_poly"])
        after_p = _scale_poly(geom["after_poly"])

        # Phủ mờ cục bộ rất nhẹ cho 3 vùng nối liền nhau (SAU <-> VÙNG VÀNG GIỮA <-> TRƯỚC)
        for poly_arr, tint, alpha in (
            (before_p, (255, 200, 0), 0.11),   # Cyan nhạt: TRƯỚC BARIE (Vào)
            (under_p, (0, 175, 255), 0.17),    # Vàng/Cam: Vùng an toàn GIỮA nối liền 2 ô Trước & Sau
            (after_p, (255, 110, 60), 0.11),   # Xanh dương nhạt: SAU BARIE (Ra)
        ):
            rx, ry, rw, rh = cv2.boundingRect(poly_arr)
            rx2, ry2 = min(w_frame, rx + rw), min(h_frame, ry + rh)
            if rx2 > rx and ry2 > ry:
                sub = frame[ry:ry2, rx:rx2]
                ov = sub.copy()
                cv2.fillPoly(ov, [poly_arr - [rx, ry]], tint)
                cv2.addWeighted(ov, alpha, sub, 1.0 - alpha, 0, sub)

        draw_dashed_polygon(frame, under_p.tolist(), (0, 195, 255), thickness=2, dash_len=10, gap_len=6)
        draw_dashed_polygon(frame, before_p.tolist(), (255, 210, 0), thickness=2, dash_len=12, gap_len=7)
        draw_dashed_polygon(frame, after_p.tolist(), (255, 140, 80), thickness=2, dash_len=12, gap_len=7)

        # Vẽ vạch Barie chính P1 -> P2 theo màu trạng thái + đối chiếu thị giác thanh barie thực tế
        gate_cmd = str(b_state.get("gateCommand", "CLOSED")).upper()
        status_code = str(b_state.get("statusCode", "IDLE_CLOSED"))
        arm_vis = str(b_state.get("armVisualState", "CALIBRATING")).upper()
        arm_verified = bool(b_state.get("armVerified", False))
        arm_mismatch = bool(b_state.get("armMismatch", False))
        arm_st_txt = to_ascii_osd(b_state.get("armStatusText", ""))
        if arm_mismatch:
            bar_col = (0, 60, 255)
        elif status_code == "LOT_FULL_DENIED":
            bar_col = (0, 0, 255)
        elif status_code == "HOLD_UNDER_BARRIER":
            bar_col = (0, 215, 255)
        elif gate_cmd == "OPEN":
            bar_col = (0, 240, 80)
        else:
            bar_col = (60, 70, 255)

        p1_s = (int(round(float(geom["p1"][0]) * scale_x)), int(round(float(geom["p1"][1]) * scale_y)))
        p2_s = (int(round(float(geom["p2"][0]) * scale_x)), int(round(float(geom["p2"][1]) * scale_y)))
        line_thk = max(3, int(round(4.0 * scale_x)))
        if arm_vis == "OPEN" and not arm_mismatch:
            # Thanh barie thực tế đã nhấc lên khỏi vạch -> vẽ nét đứt xanh lá cho thấy lối mở thông thoáng
            draw_dashed_polygon(frame, [list(p1_s), list(p2_s)], bar_col, thickness=line_thk, dash_len=14, gap_len=10)
        else:
            cv2.line(frame, p1_s, p2_s, bar_col, line_thk, cv2.LINE_AA)
        cv2.circle(frame, p1_s, 5, (255, 255, 255), -1, cv2.LINE_AA)
        cv2.circle(frame, p2_s, 5, (255, 255, 255), -1, cv2.LINE_AA)

        # Mũi tên chỉ hướng VÀO bãi (TRƯỚC -> SAU) song song chiều xe chạy & nhãn 2 phía sắc nét
        mid_b = np.array([(p1_s[0] + p2_s[0]) * 0.5, (p1_s[1] + p2_s[1]) * 0.5], dtype=np.float32)
        d_vec = geom.get("drive_dir", geom["n_in"])
        n_s = np.array([float(d_vec[0]) * scale_x, float(d_vec[1]) * scale_y], dtype=np.float32)
        n_norm = float(np.linalg.norm(n_s)) + 1e-6
        n_u = n_s / n_norm
        arr_a = (int(round(mid_b[0] - 28 * scale_x * n_u[0])), int(round(mid_b[1] - 28 * scale_y * n_u[1])))
        arr_b = (int(round(mid_b[0] + 28 * scale_x * n_u[0])), int(round(mid_b[1] + 28 * scale_y * n_u[1])))
        cv2.arrowedLine(frame, arr_a, arr_b, (255, 255, 255), 2, cv2.LINE_AA, tipLength=0.35)

        def _draw_zone_tag(poly_pts, label_txt, fg_col):
            cx = int(round(float(np.mean(poly_pts[:, 0]))))
            # Đặt nhãn ở mép dưới bên trong từng ô để KHÔNG BAO GIỜ đụng chữ BARIE phía trên hoặc logo EZVIZ!
            cy = int(round(float(np.max(poly_pts[:, 1])) - 10 * scale_y))
            (lw, lh), _ = cv2.getTextSize(label_txt, font, 0.44 * scale_x, 1)
            lx = max(6, min(w_frame - lw - 10, cx - lw // 2))
            ly = max(lh + 12, min(h_frame - 8, cy))
            cv2.rectangle(frame, (lx - 5, ly - lh - 4), (lx + lw + 5, ly + 4), (15, 23, 42), -1)
            cv2.putText(frame, label_txt, (lx, ly), font, 0.44 * scale_x, fg_col, 1, cv2.LINE_AA)

        _draw_zone_tag(before_p, "TRUOC (VAO)", (255, 230, 100))
        _draw_zone_tag(after_p, "SAU (RA)", (255, 185, 120))

        # Vẽ từng xe tự do được phát hiện trong hành lang Barie & làn đường phía trước (ngoài chuồng -> CHỈ nhận diện xe!)
        zone_short = {
            "BEFORE_BARRIER": "TRUOC BARIE",
            "UNDER_BARRIER": "DUOI CAN!",
            "AFTER_BARRIER": "SAU BARIE",
            "FRONT_LANE": "PHIA TRUOC",
        }
        zone_col = {
            "BEFORE_BARRIER": (255, 220, 0),
            "UNDER_BARRIER": (0, 215, 255),
            "AFTER_BARRIER": (80, 240, 120),
            "FRONT_LANE": (255, 195, 40),
        }
        for car in b_state.get("cars", []):
            bpts = car.get("boxPts")
            if bpts and len(bpts) == 4:
                c_poly = _scale_poly(bpts)
                z = str(car.get("zone", "NONE"))
                if z not in ("BEFORE_BARRIER", "UNDER_BARRIER", "AFTER_BARRIER"):
                    continue
                ccol = zone_col.get(z, (0, 255, 255))
                cv2.polylines(frame, [c_poly], True, ccol, 2, cv2.LINE_AA)
                lbl = f"XE: {zone_short.get(z, z)}"
                (tw, th), _ = cv2.getTextSize(lbl, font, 0.45 * scale_x, 1)
                tx = max(4, min(w_frame - tw - 10, int(np.min(c_poly[:, 0]))))
                ty = max(th + 10, int(np.min(c_poly[:, 1])) - 6)
                cv2.rectangle(frame, (tx - 3, ty - th - 4), (tx + tw + 4, ty + 3), (15, 23, 42), -1)
                cv2.putText(frame, lbl, (tx, ty), font, 0.45 * scale_x, ccol, 1, cv2.LINE_AA)

        # Nhãn trạng thái Barie ngay phía trên vạch P1..P2 (kèm huy hiệu KHOA + đối chiếu thanh barie thực tế)
        lock_tag = " | KHOA" if ctrl.is_locked() else ""
        if arm_mismatch:
            arm_tag = f" | {arm_st_txt or 'LECH/KET BARIE!'}"
        elif arm_verified:
            arm_tag = " | CAN: KHOP"
        elif arm_vis == "OCCLUDED":
            arm_tag = " | CAN: BI CHE"
        elif arm_vis == "MOVING":
            arm_tag = " | CAN: DANG XOAY"
        else:
            arm_tag = ""
        st_txt = f"BARIE [{gate_cmd}{lock_tag}{arm_tag}]: {to_ascii_osd(b_state.get('statusText', 'CHO XE'))}"
        (stw, sth), _ = cv2.getTextSize(st_txt, font, 0.48 * scale_x, 2)
        sx = max(6, min(w_frame - stw - 18, int(mid_b[0] - stw * 0.5)))
        sy = max(sth + 14, min(p1_s[1], p2_s[1]) - 10)
        bg_col = (20, 20, 95) if arm_mismatch else (15, 23, 42)
        txt_col = (140, 235, 255) if arm_mismatch else (255, 255, 255)
        cv2.rectangle(frame, (sx - 6, sy - sth - 6), (sx + stw + 8, sy + 5), bg_col, -1)
        cv2.rectangle(frame, (sx - 6, sy - sth - 6), (sx + stw + 8, sy + 5), bar_col, 2 if arm_mismatch else 1, cv2.LINE_AA)
        cv2.putText(frame, st_txt, (sx, sy), font, 0.48 * scale_x, txt_col, 2, cv2.LINE_AA)

    # ==================== RENDER VIDEO SIÊU MƯỢT (ANTI-TEARING / ZERO-FLICKER) ====================
    def update_video_canvas(self):
        now_str = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        if now_str != self._last_clock_str:
            self._last_clock_str = now_str
            self.lbl_clock.configure(text=now_str)

        if self.is_connected and self.stream_thread:
            ret, frame, fid = self.stream_thread.read_if_new(self._last_rendered_frame_id)
            if ret and frame is not None:
                self._last_rendered_frame_id = fid
                with self._raw_frame_lock:
                    self.current_raw_frame = frame.copy()

                fps_str = f"FPS: {self.stream_thread.fps:.1f}"
                if fps_str != self._last_fps_str:
                    self._last_fps_str = fps_str
                    self.lbl_fps_pill.configure(text=fps_str)

                h, w = frame.shape[:2]
                res_str = f"{w}x{h} Full HD"
                if res_str != self._last_res_str:
                    self._last_res_str = res_str
                    self.lbl_res_pill.configure(text=res_str)

                if self.switch_osd.get():
                    frame = self.apply_osd(frame)
                with self._raw_frame_lock:
                    self.current_osd_frame = frame

                canvas_w = self.video_canvas.winfo_width()
                canvas_h = self.video_canvas.winfo_height()

                if canvas_w > 10 and canvas_h > 10:
                    # Giữ tỷ lệ khung hình 16:9 nghiêm ngặt và thu nhỏ TRƯỚC khi đổi BGR->RGB (nhanh hơn ~4x)
                    scale = min(canvas_w / float(w), canvas_h / float(h))
                    new_w = max(1, int(w * scale))
                    new_h = max(1, int(h * scale))

                    x_center = canvas_w // 2
                    y_center = canvas_h // 2
                    self._canvas_render_geom = (x_center, y_center, new_w, new_h, w, h)

                    resized_bgr = cv2.resize(frame, (new_w, new_h), interpolation=cv2.INTER_LINEAR)
                    resized_rgb = cv2.cvtColor(resized_bgr, cv2.COLOR_BGR2RGB)
                    img_pil = Image.fromarray(resized_rgb)
                    self.cached_img_tk = ImageTk.PhotoImage(image=img_pil)

                    if self.canvas_img_id is None:
                        self.canvas_img_id = self.video_canvas.create_image(
                            x_center, y_center, image=self.cached_img_tk, anchor=tk.CENTER
                        )
                    else:
                        self.video_canvas.coords(self.canvas_img_id, x_center, y_center)
                        self.video_canvas.itemconfig(self.canvas_img_id, image=self.cached_img_tk)

        self.after(15, self.update_video_canvas)

    def take_snapshot(self):
        with self._raw_frame_lock:
            if self.current_raw_frame is None:
                messagebox.showwarning("Cảnh báo", "Chưa có luồng camera để chụp ảnh.")
                return
            save_frame = self.current_raw_frame.copy()

        filename = f"snapshot_1080p_{datetime.now().strftime('%Y%m%d_%H%M%S')}.jpg"
        filepath = os.path.join(SNAPSHOT_DIR, filename)

        if self.switch_osd.get():
            save_frame = self.apply_osd(save_frame)

        cv2.imwrite(filepath, save_frame, [cv2.IMWRITE_JPEG_QUALITY, 98])
        self.show_toast("Đã chụp ảnh 1080p", f"Đã lưu ảnh Full HD 1080p vào:\n{filename}")

    def open_snapshot_dir(self):
        if sys.platform == "win32":
            os.startfile(SNAPSHOT_DIR)
        else:
            messagebox.showinfo("Thư mục", SNAPSHOT_DIR)

    def show_toast(self, title, msg):
        messagebox.showinfo(title, msg)


def main():
    app = SmartEVParkingApp()

    def on_closing():
        app.is_app_running = False
        if getattr(app, "web_bridge", None) is not None:
            app.web_bridge.stop()
        if app.stream_thread:
            app.stream_thread.stop()
        ai_t = getattr(app, "_ai_thread", None)
        if ai_t is not None and ai_t.is_alive():
            ai_t.join(timeout=1.5)
        app.destroy()

    app.protocol("WM_DELETE_WINDOW", on_closing)
    if "--auto-connect" in sys.argv:
        app.after(600, app.connect_camera)
    app.mainloop()


if __name__ == "__main__":
    main()
