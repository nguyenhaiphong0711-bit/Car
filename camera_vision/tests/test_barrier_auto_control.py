#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Kiểm thử tự động toàn diện cho Mô-đun Nhận diện Xe Tự Do & Điều khiển Barie Tự động 2 Chiều:
1. Chiều VÀO (BEFORE -> UNDER -> AFTER -> tự ĐÓNG, không mở ngược)
2. Chặn chiều VÀO khi bãi đầy 4/4 (LOT_FULL_DENIED)
3. Chiều RA (AFTER -> UNDER -> BEFORE -> tự ĐÓNG) VẪN MỞ ngay cả khi bãi 4/4
4. Đảo hướng vạch Barie (flip_barrier_direction) & P0 PCCC luôn cưỡng bức MỞ
5. Miễn nhiễm vật thể thừa trên ảnh 1080p thực tế (súng bắn keo, bàn gỗ, cánh tay, 4 xe đã đỗ trong ô)
6. Tích hợp End-to-End WebBridge -> SepcsFusionHub MQTT control + ưu tiên điều khiển tay từ Web
7. Kiểm tra ngân sách độ trễ (< 2ms khi đứng yên nhờ Reducto Diff Gate, < 15ms khi có xe)
"""

import json
import sys
import time
import unittest
from pathlib import Path
from typing import Any, Dict, List, Tuple

import cv2
import numpy as np

BASE_DIR = Path(__file__).resolve().parent.parent
PROJECT_DIR = BASE_DIR.parent
sys.path.insert(0, str(BASE_DIR))
sys.path.insert(0, str(PROJECT_DIR / "cloud_hub"))

from core.barrier_detector import BarrierAutoController
from core.car_detector import EVCarDetector
from core.web_bridge import build_camera_payload, _payload_signature
from sepcs_cloud_hub import SepcsFusionHub


class _DummyMqtt:
    def __init__(self) -> None:
        self.connected = True
        self.published: List[Tuple[str, Any]] = []

    def publish(self, topic: str, payload: Any, qos: int = 0, retain: bool = False) -> bool:
        self.published.append((topic, payload))
        return True


class TestTwoWayBarrierAutoControl(unittest.TestCase):
    @classmethod
    def setUpClass(cls) -> None:
        bench_dir = BASE_DIR / "output" / "benchmark_data"
        gt = json.loads((bench_dir / "ground_truth_formex.json").read_text(encoding="utf-8"))
        cls.empty_img = cv2.imread(str(bench_dir / gt["empty_frame"]))
        cls.cars_img = cv2.imread(str(bench_dir / gt["cars_frame"]))
        assert cls.empty_img is not None and cls.cars_img is not None

        cls.slots_empty = {k: [[int(p[0]), int(p[1])] for p in v] for k, v in gt["empty_slots"].items()}
        cls.slots_cars = {k: [[int(p[0]), int(p[1])] for p in v] for k, v in gt["cars_slots"].items()}
        cls.ev_pts = {k: [[int(p[0]), int(p[1])] for p in v] for k, v in gt["empty_ev_chargers"].items()}
        cls.car_detector = EVCarDetector()

        # Cắt mẫu xe thật từ Slot 1 trên ảnh formex_4cars_1080p.jpg để dán di chuyển tự do trên làn đường!
        pts1 = np.array(cls.slots_cars["Slot 1"], dtype=np.int32)
        bx, by, bw, bh = cv2.boundingRect(pts1)
        # Cắt vùng lõi chứa thân xe vàng đồng (tránh viền ô)
        cls.real_car_patch = cls.cars_img[by + 30:by + bh - 45, bx + 65:bx + bw - 65].copy()
        # Xoay 90° để xe nằm ngang di chuyển trái <-> phải trên làn đường phía trên 4 ô đỗ
        cls.real_car_horiz = cv2.rotate(cls.real_car_patch, cv2.ROTATE_90_CLOCKWISE)

    def _make_controller(self, p1=None, p2=None, flip_side: bool = False) -> BarrierAutoController:
        return BarrierAutoController(
            car_detector=self.car_detector,
            config={
                "enabled": True,
                "p1": p1 or [700, 100],
                "p2": p2 or [700, 300],
                "flip_side": flip_side,  # P1(700,100)->P2(700,300): n_in=(+1,0) => Trái=BEFORE, Phải=AFTER
                "before_depth_px": 290,
                "after_depth_px": 290,
                "under_half_width_px": 45,
                "close_delay_sec": 0.6,
                "empty_close_delay_sec": 1.0,
                "max_slots": 4,
            },
            confirm_frames=2,
        )

    def _paste_car_at(self, base_img: np.ndarray, cx: int, cy: int) -> np.ndarray:
        frame = base_img.copy()
        ch, cw = self.real_car_horiz.shape[:2]
        x1 = max(0, cx - cw // 2)
        y1 = max(0, cy - ch // 2)
        x2 = min(frame.shape[1], x1 + cw)
        y2 = min(frame.shape[0], y1 + ch)
        frame[y1:y2, x1:x2] = self.real_car_horiz[:y2 - y1, :x2 - x1]
        return frame

    def test_01_real_images_clutter_and_parked_cars_zero_false_open(self):
        """Ảnh 1080p thực tế (súng keo, bàn gỗ, cánh tay, 4 xe đã đỗ trong ô) KHÔNG kích hoạt mở Barie giả."""
        ctrl = self._make_controller(p1=[700, 100], p2=[700, 300])
        t = 10.0
        for img, sl in ((self.empty_img, self.slots_empty), (self.cars_img, self.slots_cars)):
            for _ in range(4):
                t += 0.05
                out = ctrl.update(img, sl, self.ev_pts, occupied_slots_count=0, now=t)
                self.assertEqual(out["gateCommand"], "CLOSED")
                self.assertEqual(len(out["cars"]), 0, f"Không được báo nhầm xe từ vật thể thừa/xe trong ô: {out['cars']}")

    def test_02_entry_passage_opens_holds_under_and_auto_closes_without_reopen(self):
        """Chiều VÀO (BEFORE -> UNDER -> AFTER): tự MỞ, giữ MỞ dưới cần, qua hẳn AFTER thì tự ĐÓNG không mở ngược."""
        ctrl = self._make_controller(p1=[700, 100], p2=[700, 300])
        t = 20.0

        # 1) Xe vào vùng TRƯỚC BARIE (x=490 -> mũi xe ~600 < 700-45) -> 2 frame xác nhận -> OPEN_ENTRY
        for _ in range(3):
            t += 0.05
            f = self._paste_car_at(self.empty_img, 490, 200)
            out = ctrl.update(f, self.slots_empty, self.ev_pts, occupied_slots_count=2, now=t)
        self.assertEqual(out["carZone"], "BEFORE_BARRIER")
        self.assertEqual(out["gateCommand"], "OPEN")
        self.assertEqual(out["statusCode"], "OPEN_ENTRY")
        self.assertEqual(out["direction"], "ENTRY")

        # 2) Xe tiến vào DƯỚI CẦN BARIE (x=640, 700, 760) -> PHẢI GIỮ MỞ AN TOÀN (HOLD_UNDER_BARRIER)
        for x_pos in (640, 700, 760):
            t += 0.05
            f = self._paste_car_at(self.empty_img, x_pos, 200)
            out = ctrl.update(f, self.slots_empty, self.ev_pts, occupied_slots_count=2, now=t)
            self.assertEqual(out["carZone"], "UNDER_BARRIER")
            self.assertEqual(out["gateCommand"], "OPEN")
            self.assertEqual(out["statusCode"], "HOLD_UNDER_BARRIER")

        # 3) Xe đi hẳn sang vùng SAU BARIE (x=910 -> đuôi xe ~800 > 700+45) -> đánh dấu passed=True, KHÔNG mở ngược chiều ra!
        f_after = self._paste_car_at(self.empty_img, 910, 200)
        for _ in range(4):
            t += 0.05
            out = ctrl.update(f_after, self.slots_empty, self.ev_pts, occupied_slots_count=2, now=t)
        self.assertEqual(out["carZone"], "AFTER_BARRIER")
        self.assertTrue(out["cars"][0]["passed"], "Xe đi từ BEFORE sang AFTER phải được đánh dấu passed=True")
        self.assertEqual(out["statusCode"], "CLOSING_SOON")

        # 4) Chờ đủ close_delay_sec (0.6s) -> Tự động ĐÓNG BARIE dù xe vẫn nằm ở vùng AFTER!
        t += 0.65
        out = ctrl.update(f_after, self.slots_empty, self.ev_pts, occupied_slots_count=2, now=t)
        self.assertEqual(out["gateCommand"], "CLOSED")
        self.assertEqual(out["statusCode"], "AUTO_CLOSED_PASSED")

    def test_03_lot_full_blocks_entry_but_still_allows_exit(self):
        """Khi bãi ĐẦY 4/4 ô: TỪ CHỐI mở xe chiều VÀO (BEFORE), nhưng VẪN TỰ ĐỘNG MỞ xe chiều RA (AFTER)."""
        # A) Xe chiều VÀO khi bãi đầy 4/4 -> LOT_FULL_DENIED & CLOSED
        ctrl_in = self._make_controller(p1=[700, 100], p2=[700, 300])
        t = 50.0
        for _ in range(3):
            t += 0.05
            f = self._paste_car_at(self.empty_img, 490, 200)
            out_in = ctrl_in.update(f, self.slots_empty, self.ev_pts, occupied_slots_count=4, now=t)
        self.assertEqual(out_in["carZone"], "BEFORE_BARRIER")
        self.assertEqual(out_in["gateCommand"], "CLOSED")
        self.assertTrue(out_in["lotFullDenied"])
        self.assertEqual(out_in["statusCode"], "LOT_FULL_DENIED")

        # B) Xe chiều RA từ vùng SAU BARIE (x=910) khi bãi đầy 4/4 -> VẪN MỞ (OPEN_EXIT)!
        ctrl_out = self._make_controller(p1=[700, 100], p2=[700, 300])
        t = 80.0
        for _ in range(3):
            t += 0.05
            f = self._paste_car_at(self.empty_img, 910, 200)
            out_ex = ctrl_out.update(f, self.slots_empty, self.ev_pts, occupied_slots_count=4, now=t)
        self.assertEqual(out_ex["carZone"], "AFTER_BARRIER")
        self.assertEqual(out_ex["gateCommand"], "OPEN")
        self.assertFalse(out_ex["lotFullDenied"])
        self.assertEqual(out_ex["statusCode"], "OPEN_EXIT")
        self.assertEqual(out_ex["direction"], "EXIT")

        # C) Xe đi qua DƯỚI CẦN (790 -> 700 -> 610) -> ra hẳn TRƯỚC BARIE (x=490) -> đánh dấu passed=True & tự ĐÓNG sau 0.6s!
        for x_step in (790, 700, 610):
            t += 0.05
            ctrl_out.update(self._paste_car_at(self.empty_img, x_step, 200), self.slots_empty, self.ev_pts, occupied_slots_count=4, now=t)
        f_out = self._paste_car_at(self.empty_img, 490, 200)
        t += 0.05
        out_ex = ctrl_out.update(f_out, self.slots_empty, self.ev_pts, occupied_slots_count=4, now=t)
        self.assertTrue(out_ex["cars"][0]["passed"])
        t += 0.70
        out_ex = ctrl_out.update(f_out, self.slots_empty, self.ev_pts, occupied_slots_count=4, now=t)
        self.assertEqual(out_ex["gateCommand"], "CLOSED")

    def test_04_flip_direction_and_p0_emergency_override(self):
        """Đảo chiều Trước/Sau hoạt động chuẩn & P0 PCCC luôn cưỡng bức MỞ thoát hiểm."""
        ctrl = self._make_controller(p1=[700, 100], p2=[700, 300], flip_side=False)
        ctrl.flip_barrier_direction()
        t = 120.0
        # Sau khi đảo chiều: bên phải (x=910) trở thành BEFORE_BARRIER!
        for _ in range(3):
            t += 0.05
            out = ctrl.update(self._paste_car_at(self.empty_img, 910, 200), self.slots_empty, self.ev_pts, occupied_slots_count=0, now=t)
        self.assertEqual(out["carZone"], "BEFORE_BARRIER")
        self.assertEqual(out["statusCode"], "OPEN_ENTRY")

        # P0 PCCC -> luôn MỞ kể cả khi không có xe & bãi đầy
        t += 0.05
        out_p0 = ctrl.update(self.empty_img, self.slots_empty, self.ev_pts, occupied_slots_count=4, pccc_alarm=True, now=t)
        self.assertEqual(out_p0["gateCommand"], "OPEN")
        self.assertEqual(out_p0["statusCode"], "EMERGENCY_OPEN")

    def test_05_web_bridge_and_cloud_hub_auto_gate_with_manual_override(self):
        """Kiểm tra đồng bộ Camera -> WebBridge -> SepcsFusionHub MQTT /control + bảo vệ lệnh điều khiển tay."""
        hub = SepcsFusionHub()
        hub.mqtt = _DummyMqtt()

        slots_dummy = {f"Slot {i}": {"occupied": False, "alignment": "NONE"} for i in range(1, 5)}
        b_open = {
            "enabled": True, "gateCommand": "OPEN", "statusCode": "OPEN_ENTRY",
            "statusText": "XE TRUOC BARIE - MO", "direction": "ENTRY", "carZone": "BEFORE_BARRIER",
            "lotFullDenied": False, "beforeCount": 1, "underCount": 0, "afterCount": 0,
        }
        p_open = build_camera_payload(slots_dummy, barrier_state=b_open)
        self.assertTrue(p_open["gateOccupied"])
        self.assertEqual(p_open["barrier"]["gateCommand"], "OPEN")

        b_closed = dict(b_open, gateCommand="CLOSED", statusCode="AUTO_CLOSED_PASSED", beforeCount=0)
        p_closed = build_camera_payload(slots_dummy, barrier_state=b_closed)
        self.assertNotEqual(_payload_signature(p_open), _payload_signature(p_closed))

        # 1) Hub nhận barrier OPEN -> gửi MQTT {"gate": "OPEN", "source": "camera-auto-barrier"} sang ESP32
        hub.ingest_camera(p_open)
        gate_msgs = [p for tpc, p in hub.mqtt.published if tpc.endswith("/control") and "gate" in p]
        self.assertEqual(len(gate_msgs), 1)
        self.assertEqual(gate_msgs[0]["gate"], "OPEN")
        self.assertEqual(gate_msgs[0]["source"], "camera-auto-barrier")

        # 2) Gửi lặp cùng trạng thái OPEN -> KHÔNG spam MQTT!
        hub.ingest_camera(p_open)
        gate_msgs = [p for tpc, p in hub.mqtt.published if tpc.endswith("/control") and "gate" in p]
        self.assertEqual(len(gate_msgs), 1)

        # 3) Người dùng bấm ĐÓNG thủ công trên Web -> ưu tiên tay trong 20s, auto-barrier không ghi đè!
        hub.handle_mqtt_message("sepcs/v1/lot1/control", b'{"gate":"CLOSED"}')
        hub.ingest_camera(p_open)
        gate_msgs = [p for tpc, p in hub.mqtt.published if tpc.endswith("/control") and "gate" in p]
        self.assertEqual(len(gate_msgs), 1, "Trong thời gian ưu tiên lệnh tay Web, auto-barrier không được ghi đè")

        # 4) Bật lại chế độ AUTO -> nhận lệnh tự động bình thường
        hub.handle_mqtt_message("sepcs/v1/lot1/control", b'{"gateMode":"AUTO"}')
        hub.ingest_camera(p_open)
        gate_msgs = [p for tpc, p in hub.mqtt.published if tpc.endswith("/control") and "gate" in p]
        self.assertEqual(len(gate_msgs), 2)
        self.assertEqual(gate_msgs[-1]["gate"], "OPEN")

    def test_06_barrier_latency_budget_idle_and_active(self):
        """Ngân sách tốc độ: < 2.5ms khi cổng đứng yên (Reducto Diff Gate) & < 18ms khi có xe di chuyển."""
        ctrl = self._make_controller(p1=[700, 100], p2=[700, 300])
        # Warm-up
        ctrl.update(self.empty_img, self.slots_empty, self.ev_pts, now=1.0)

        t_idle = []
        ts = 1.0
        for _ in range(30):
            ts += 0.02
            t0 = time.perf_counter()
            out = ctrl.update(self.empty_img, self.slots_empty, self.ev_pts, now=ts)
            t_idle.append((time.perf_counter() - t0) * 1000.0)
        idle_mean = float(np.mean(t_idle))

        f_car = self._paste_car_at(self.empty_img, 490, 200)
        t_act = []
        for _ in range(15):
            ts += 0.05
            t0 = time.perf_counter()
            ctrl.update(f_car, self.slots_empty, self.ev_pts, now=ts, force_full=True)
            t_act.append((time.perf_counter() - t0) * 1000.0)
        act_mean = float(np.mean(t_act))

        print(f"\n[Barrier Latency] Idle (Diff Gate): {idle_mean:.2f} ms/frame | Active Car: {act_mean:.2f} ms/frame")
        self.assertLess(idle_mean, 2.5, f"Idle barrier quá chậm: {idle_mean:.2f}ms")
        self.assertLess(act_mean, 18.0, f"Active barrier quá chậm: {act_mean:.2f}ms")

    def test_07_independent_barrier_lock_frozen_geometry(self):
        """Khóa Barie độc lập: đóng băng nguyên tọa độ khi đổi/xóa ô đỗ & chặn vẽ/đảo chiều khi đang khóa."""
        ctrl = self._make_controller(p1=[285, 247], p2=[326, 39])
        ctrl.lock_barrier(1920, 1080, slots_pts=self.slots_empty, ev_pts=self.ev_pts)
        self.assertTrue(ctrl.is_locked())

        g_locked = ctrl.get_geometry(1920, 1080, slots_pts=self.slots_empty, ev_pts=self.ev_pts)
        # Khi mở khóa / quét lại 4 ô đỗ (slots_pts rỗng hoặc bị xê dịch), vị trí Barie ĐÃ KHÓA phải giữ nguyên 100%!
        g_no_slots = ctrl.get_geometry(1920, 1080, slots_pts={}, ev_pts={})
        self.assertEqual(g_locked["before_poly"], g_no_slots["before_poly"])
        self.assertEqual(g_locked["under_poly"], g_no_slots["under_poly"])
        self.assertEqual(g_locked["after_poly"], g_no_slots["after_poly"])

        # Khi đang khóa, mọi lệnh vẽ đè / đảo chiều vô ý phải bị chặn
        ctrl.set_barrier_line([100, 100], [100, 300])
        ctrl.flip_barrier_direction()
        self.assertEqual(ctrl.config["p1"], [285, 247])
        self.assertFalse(ctrl.config["flip_side"])

        # Mở khóa -> chỉnh lại bình thường
        ctrl.unlock_barrier()
        self.assertFalse(ctrl.is_locked())
        ctrl.flip_barrier_direction()
        self.assertTrue(ctrl.config["flip_side"])

    def test_08_kalman_1d_rejects_jitter_and_prevents_barrier_chatter(self):
        """Kalman 1D chống rung: xe rung vị trí + bị cần barie che 3 frame + xung nhảy giả 1 frame KHÔNG làm Barie đóng/mở lung tung."""
        ctrl = self._make_controller(p1=[700, 100], p2=[700, 300])
        t = 200.0
        # 1) Xe dừng ở BEFORE_BARRIER -> mở Barie ổn định
        for _ in range(3):
            t += 0.06
            out = ctrl.update(self._paste_car_at(self.empty_img, 490, 200), self.slots_empty, self.ev_pts, now=t)
        self.assertEqual(out["gateCommand"], "OPEN")
        self.assertTrue(out["kalmanEnabled"])

        # 2) Gây nhiễu: rung vị trí qua lại + mất hình 3 khung (cần barie che) + rung tiếp -> PHẢI GIỮ MỞ LIÊN TỤC (0 lần nhảy!)
        transitions = 0
        prev_cmd = out["gateCommand"]
        noisy_seq = [
            self._paste_car_at(self.empty_img, 505, 202),
            self._paste_car_at(self.empty_img, 478, 198),
            self.empty_img,  # Cần barie/bóng che 1
            self.empty_img,  # Cần barie/bóng che 2
            self.empty_img,  # Cần barie/bóng che 3
            self._paste_car_at(self.empty_img, 512, 201),
            self._paste_car_at(self.empty_img, 488, 199),
        ]
        for frame in noisy_seq:
            t += 0.06
            out = ctrl.update(frame, self.slots_empty, self.ev_pts, now=t, force_full=True)
            if out["gateCommand"] != prev_cmd:
                transitions += 1
                prev_cmd = out["gateCommand"]
            self.assertEqual(out["gateCommand"], "OPEN", f"Barie bị đóng giả khi có nhiễu/che khuất: {out['statusCode']}")
        self.assertEqual(transitions, 0, "Kalman 1D phải loại bỏ 100% rung/nhảy trạng thái Barie!")

    def test_09_hand_occlusion_exit_keeps_track_id_1_and_never_reopens(self):
        """Chiều RA (SAU -> TRƯỚC): tay người che mất xe 18 frame (~1.1s) lúc đẩy qua barie -> GIỮ ĐÚNG ID #1, KHÔNG tách #2, tự ĐÓNG & KHÔNG mở ngược!"""
        ctrl = self._make_controller(p1=[700, 100], p2=[700, 300])
        t = 300.0

        # 1) Xe #1 đứng ở SAU BARIE (x=910) -> tự mở chiều RA (OPEN_EXIT)
        for _ in range(3):
            t += 0.06
            out = ctrl.update(self._paste_car_at(self.empty_img, 910, 200), self.slots_empty, self.ev_pts, occupied_slots_count=2, now=t)
        self.assertEqual(out["gateCommand"], "OPEN")
        self.assertEqual(out["statusCode"], "OPEN_EXIT")
        self.assertEqual(out["cars"][0]["id"], 1)

        # 2) Tay người đưa vào che kín xe 18 frame (~1.08s) trong lúc đẩy xe từ SAU sang TRƯỚC!
        for _ in range(18):
            t += 0.06
            ctrl.update(self.empty_img, self.slots_empty, self.ev_pts, occupied_slots_count=2, now=t, force_full=True)

        # 3) Rút tay ra: xe xuất hiện ở TRƯỚC BARIE (x=490) -> PHẢI khôi phục đúng ID #1 (KHÔNG thành #2!), passed=True & ĐÓNG KHÔNG mở ngược!
        f_before = self._paste_car_at(self.empty_img, 490, 200)
        for _ in range(4):
            t += 0.06
            out = ctrl.update(f_before, self.slots_empty, self.ev_pts, occupied_slots_count=2, now=t, force_full=True)
        self.assertEqual(len(out["cars"]), 1)
        self.assertEqual(out["cars"][0]["id"], 1, f"Bị tách thành ID mới khi tay che: {out['cars']}")
        self.assertTrue(out["cars"][0]["passed"], "Xe RA bị tay che sang BEFORE phải được chốt passed=True")

        # Chờ qua close_delay -> PHẢI ĐÓNG và GIỮ ĐÓNG dù xe vẫn đứng ở BEFORE!
        for _ in range(12):
            t += 0.10
            out = ctrl.update(f_before, self.slots_empty, self.ev_pts, occupied_slots_count=2, now=t, force_full=True)
        self.assertEqual(out["gateCommand"], "CLOSED", "Xe đã RA xong tuyệt đối không được mở ngược lại!")

    def test_10_hand_occlusion_entry_observes_until_parked_and_never_reopens(self):
        """Chiều VÀO (TRƯỚC -> SAU -> vào ô sạc): tay che qua barie giữ nguyên ID #1, tự ĐÓNG & quan sát đến khi vào ô sạc (không mở ngược)."""
        ctrl = self._make_controller(p1=[700, 100], p2=[700, 300])
        t = 400.0

        # 1) Xe #1 ở TRƯỚC BARIE (x=490) -> tự mở chiều VÀO (OPEN_ENTRY)
        for _ in range(3):
            t += 0.06
            out = ctrl.update(self._paste_car_at(self.empty_img, 490, 200), self.slots_empty, self.ev_pts, occupied_slots_count=1, now=t)
        self.assertEqual(out["gateCommand"], "OPEN")
        self.assertEqual(out["statusCode"], "OPEN_ENTRY")
        self.assertEqual(out["cars"][0]["id"], 1)

        # 2) Tay che 16 frame (~0.96s) khi đẩy xe sang SAU BARIE
        for _ in range(16):
            t += 0.06
            ctrl.update(self.empty_img, self.slots_empty, self.ev_pts, occupied_slots_count=1, now=t, force_full=True)

        # 3) Rút tay ra: xe ở SAU BARIE (x=910) -> vẫn là ID #1, passed=True -> tự ĐÓNG & quan sát chờ vào trạm sạc!
        f_after = self._paste_car_at(self.empty_img, 910, 200)
        for _ in range(14):
            t += 0.10
            out = ctrl.update(f_after, self.slots_empty, self.ev_pts, occupied_slots_count=1, now=t, force_full=True)
        self.assertEqual(out["gateCommand"], "CLOSED", "Xe đã VÀO sau barie phải ĐÓNG và không mở ngược!")
        self.assertEqual(out["cars"][0]["id"], 1)
        self.assertTrue(out["cars"][0]["passed"])

        # 4) Xe vào hẳn ô sạc (occupied_slots_count tăng 1 -> 2, hành lang trống) -> kết thúc quan sát!
        for _ in range(4):
            t += 0.10
            out = ctrl.update(self.empty_img, self.slots_empty, self.ev_pts, occupied_slots_count=2, now=t, force_full=True)
        self.assertEqual(out["gateCommand"], "CLOSED")
        self.assertEqual(out["statusCode"], "IDLE_CLOSED")

        # 5) Sau đó 1 xe khác từ ô sạc lùi ra SAU BARIE (t=+6s) -> PHẢI mở bình thường cho chiều RA (OPEN_EXIT)!
        t += 6.0
        for _ in range(3):
            t += 0.06
            out = ctrl.update(f_after, self.slots_empty, self.ev_pts, occupied_slots_count=1, now=t, force_full=True)
        self.assertEqual(out["gateCommand"], "OPEN")
        self.assertEqual(out["statusCode"], "OPEN_EXIT")

    def test_11_rejects_non_car_clutter_hands_pens_shadows(self):
        """Loại bỏ sạch đối tượng không phải xe: bút/que mảnh, bóng đổ phẳng, bàn tay màu da & vật nhỏ."""
        ctrl = self._make_controller(p1=[700, 100], p2=[700, 300])
        t = 500.0
        clutter_cases = []

        # 1) Bút / thanh mảnh dài (aspect > 3.15) đặt ở TRƯỚC BARIE
        f_pen = self.empty_img.copy()
        cv2.rectangle(f_pen, (450, 185), (610, 210), (35, 35, 160), -1)
        clutter_cases.append(("pen/stick", f_pen))

        # 2) Bóng đổ xám phẳng không có chi tiết xe
        f_shadow = self.empty_img.copy()
        cv2.rectangle(f_shadow, (440, 140), (570, 250), (138, 138, 138), -1)
        clutter_cases.append(("flat_shadow", f_shadow))

        # 3) Bàn tay / cánh tay màu da thò từ mép trên vào vùng TRƯỚC BARIE
        f_hand = self.empty_img.copy()
        cv2.rectangle(f_hand, (450, 0), (575, 225), (140, 175, 215), -1)
        clutter_cases.append(("skin_hand", f_hand))

        # 4) Vật nhỏ thừa (< 5000 px²)
        f_small = self.empty_img.copy()
        cv2.rectangle(f_small, (490, 175), (545, 225), (25, 25, 25), -1)
        clutter_cases.append(("small_debris", f_small))

        for name, frame in clutter_cases:
            ctrl.reset_tracking()
            for _ in range(4):
                t += 0.06
                out = ctrl.update(frame, self.slots_empty, self.ev_pts, occupied_slots_count=0, now=t, force_full=True)
            self.assertEqual(out["gateCommand"], "CLOSED", f"Mở Barie nhầm do vật thể thừa '{name}': {out['cars']}")
            self.assertEqual(len(out["cars"]), 0, f"Nhận diện nhầm vật thể thừa '{name}' thành xe: {out['cars']}")

    def test_12_visual_barrier_arm_closed_loop_verification(self):
        """Bám & đối chiếu thanh barie vật lý trên Camera: khớp CLOSED/OPEN, báo kẹt khi lệch, tạm dừng khi bị xe che."""
        ctrl = self._make_controller(p1=[700, 100], p2=[700, 300])
        t = 600.0

        # Khung nền có thanh barie ĐÓNG (vạch trắng đậm + viền bóng dọc đúng P1->P2)
        f_closed = self.empty_img.copy()
        cv2.line(f_closed, (693, 105), (693, 295), (60, 60, 60), 4)
        cv2.line(f_closed, (700, 105), (700, 295), (245, 245, 245), 9)
        cv2.line(f_closed, (707, 105), (707, 295), (70, 70, 70), 4)

        # Khung khi thanh barie ĐÃ MỞ (thanh trắng nhấc đi, lộ khe tối phía dưới)
        f_open = self.empty_img.copy()
        cv2.line(f_open, (700, 105), (700, 295), (75, 75, 75), 16)

        # 1) Học nền CLOSED -> tự xác nhận CLOSED & KHOP
        for _ in range(3):
            t += 0.1
            out = ctrl.update(f_closed, self.slots_empty, self.ev_pts, now=t, esp_gate_state="CLOSED")
        self.assertEqual(out["armVisualState"], "CLOSED")
        self.assertTrue(out["armVerified"])
        self.assertFalse(out["armMismatch"])

        # 2) ESP32 báo OPEN và thanh barie thực tế nhấc lên -> KHOP OPEN
        for _ in range(15):
            t += 0.15
            out = ctrl.update(f_open, self.slots_empty, self.ev_pts, now=t, esp_gate_state="OPEN")
        self.assertEqual(out["armVisualState"], "OPEN")
        self.assertTrue(out["armVerified"])
        self.assertFalse(out["armMismatch"])

        # 3) ESP32 báo CLOSED nhưng thanh barie vẫn kẹt ở trên (f_open) > 3s -> BÁO LỆCH / CHƯA HẠ!
        for _ in range(25):
            t += 0.15
            out = ctrl.update(f_open, self.slots_empty, self.ev_pts, now=t, esp_gate_state="CLOSED")
        self.assertEqual(out["armVisualState"], "OPEN")
        self.assertFalse(out["armVerified"])
        self.assertTrue(out["armMismatch"])
        self.assertIn("CHUA HA", out["armStatusText"])

        # 4) Xe đang nằm DƯỚI CẦN -> chuyển sang OCCLUDED và tuyệt đối KHÔNG báo lỗi kẹt giả!
        f_under = self._paste_car_at(f_open, 700, 200)
        for _ in range(4):
            t += 0.10
            out = ctrl.update(f_under, self.slots_empty, self.ev_pts, now=t, force_full=True, esp_gate_state="OPEN")
        self.assertEqual(out["armVisualState"], "OCCLUDED")
        self.assertFalse(out["armMismatch"])

    def test_13_reverse_draw_and_corrupted_overlap_never_stack_zones(self):
        """Vẽ vạch Barie ngược đầu (trên->dưới) giữ nguyên hướng mũi tên; 2 ô Trước/Sau tuyệt đối không bao giờ xếp chồng cùng 1 bên."""
        ctrl = self._make_controller(p1=[220, 260], p2=[280, 10], flip_side=True)
        g0 = ctrl.get_geometry(1920, 1080, slots_pts=self.slots_empty, ev_pts=self.ev_pts)
        self.assertGreater(float(g0["drive_dir"][0]), 0.5, "Ban đầu mũi tên hướng sang phải (+X)")

        # Người dùng vẽ lại vạch từ TRÊN xuống DƯỚI -> set_barrier_line PHẢI giữ nguyên hướng +X, không đảo ngược!
        ctrl.set_barrier_line([285, 5], [222, 265], force=True, slots_pts=self.slots_empty, ev_pts=self.ev_pts)
        g1 = ctrl.get_geometry(1920, 1080, slots_pts=self.slots_empty, ev_pts=self.ev_pts)
        self.assertGreater(float(g1["drive_dir"][0]), 0.5, "Vẽ ngược đầu P1/P2 không được đảo hướng mũi tên!")

        # Giả lập cấu hình lỗi đặt cả custom_before_poly và custom_after_poly ở cùng bên PHẢI -> get_geometry tự loại ô sai phía!
        right_box = [[500, 260], [560, 10], [355, 20], [305, 260]]
        ctrl.config["custom_before_poly"] = [list(pt) for pt in right_box]
        ctrl.config["custom_after_poly"] = [list(pt) for pt in right_box]
        ctrl._geom_key = None
        ctrl._geom = None
        g2 = ctrl.get_geometry(1920, 1080, slots_pts=self.slots_empty, ev_pts=self.ev_pts)
        b_cx = float(np.mean([p[0] for p in g2["before_poly"]]))
        a_cx = float(np.mean([p[0] for p in g2["after_poly"]]))
        p_cx = 0.5 * (float(g2["p1"][0]) + float(g2["p2"][0]))
        self.assertLess(b_cx, p_cx - 15.0, "Ô TRƯỚC phải nằm hẳn bên trái vạch barie!")
        self.assertGreater(a_cx, p_cx + 15.0, "Ô SAU phải nằm hẳn bên phải vạch barie!")

    def test_14_stationary_car_after_exit_and_entry_never_reopens_after_long_wait(self):
        """Xe đi từ SAU -> TRƯỚC (hoặc TRƯỚC -> SAU) rồi đứng yên rất lâu (>120s) tuyệt đối KHÔNG được tự mở lại Barie."""
        ctrl = self._make_controller(p1=[700, 100], p2=[700, 300])
        t = 600.0
        f_after = self._paste_car_at(self.empty_img, 910, 200)
        f_before = self._paste_car_at(self.empty_img, 490, 200)

        # 1) Xe ở SAU BARIE (RA) -> mở Barie
        for _ in range(3):
            t += 0.06
            out = ctrl.update(f_after, self.slots_empty, self.ev_pts, occupied_slots_count=1, now=t)
        self.assertEqual(out["gateCommand"], "OPEN")
        self.assertEqual(out["statusCode"], "OPEN_EXIT")

        # 2) Xe qua dưới cần sang TRƯỚC BARIE -> đóng Barie
        for x_step in (760, 700, 630):
            t += 0.06
            ctrl.update(self._paste_car_at(self.empty_img, x_step, 200), self.slots_empty, self.ev_pts, occupied_slots_count=1, now=t)
        for _ in range(12):
            t += 0.08
            out = ctrl.update(f_before, self.slots_empty, self.ev_pts, occupied_slots_count=1, now=t, force_full=True)
        self.assertEqual(out["gateCommand"], "CLOSED")

        # 3) Xe ĐỨNG YÊN ở TRƯỚC BARIE liên tục suốt 120 giây (nhiều lần vượt mốc 15s cũ!) -> PHẢI GIỮ ĐÓNG 100%!
        for _ in range(240):
            t += 0.50
            out = ctrl.update(f_before, self.slots_empty, self.ev_pts, occupied_slots_count=1, now=t, force_full=True)
            self.assertEqual(out["gateCommand"], "CLOSED", f"Barie tự mở lại khi xe RA đang đứng yên tại t={t:.1f}s!")

        # 4) Xe thực sự rời khỏi TRƯỚC BARIE (>1.2s trống) -> mở khóa IDLE, rồi xe mới vào -> MỞ nhanh bình thường!
        for _ in range(8):
            t += 0.25
            out = ctrl.update(self.empty_img, self.slots_empty, self.ev_pts, occupied_slots_count=1, now=t, force_full=True)
        self.assertEqual(out["statusCode"], "IDLE_CLOSED")

        for _ in range(3):
            t += 0.06
            out = ctrl.update(f_before, self.slots_empty, self.ev_pts, occupied_slots_count=1, now=t, force_full=True)
        self.assertEqual(out["gateCommand"], "OPEN")
        self.assertEqual(out["statusCode"], "OPEN_ENTRY")

    def test_15_both_zones_occupied_waits_for_front_car_to_leave(self):
        """Khi có xe ở CẢ 2 Ô (TRƯỚC và SAU), Barie phải giữ ĐÓNG chờ xe phía trước rời hẳn ô rồi mới mở cho xe sau."""
        ctrl = self._make_controller(p1=[700, 100], p2=[700, 300])
        t = 800.0
        f_before = self._paste_car_at(self.empty_img, 490, 200)
        f_after = self._paste_car_at(self.empty_img, 910, 200)
        f_both = self._paste_car_at(f_before, 910, 200)

        # --- Kịch bản A: Xe 1 vừa VÀO (đang ở SAU), Xe 2 tiến vào ô TRƯỚC -> PHẢI GIỮ ĐÓNG chờ Xe 1 rời ô SAU! ---
        for _ in range(3):
            t += 0.06
            out = ctrl.update(f_before, self.slots_empty, self.ev_pts, occupied_slots_count=0, now=t, force_full=True)
        self.assertEqual(out["gateCommand"], "OPEN")
        for x_step in (640, 700, 760):
            t += 0.06
            ctrl.update(self._paste_car_at(self.empty_img, x_step, 200), self.slots_empty, self.ev_pts, occupied_slots_count=0, now=t, force_full=True)
        for _ in range(12):
            t += 0.08
            out = ctrl.update(f_after, self.slots_empty, self.ev_pts, occupied_slots_count=0, now=t, force_full=True)
        self.assertEqual(out["gateCommand"], "CLOSED")

        # Xe 2 đỗ vào ô TRƯỚC trong khi Xe 1 vẫn còn ở ô SAU suốt 15s -> PHẢI GIỮ ĐÓNG 100%!
        for i in range(30):
            t += 0.50
            out = ctrl.update(f_both, self.slots_empty, self.ev_pts, occupied_slots_count=0, now=t, force_full=True)
            self.assertEqual(out["gateCommand"], "CLOSED", f"Barie không được mở khi xe trước vẫn ở ô SAU (t={t:.1f})")
            if i >= 2:
                self.assertEqual(out["statusCode"], "WAIT_FRONT_CAR_CLEAR")

        # Xe 1 rời hẳn ô SAU (chỉ còn Xe 2 đứng chờ ở ô TRƯỚC) -> sau xác nhận trống (~0.65s), tự động MỞ cho Xe 2!
        opened = False
        for _ in range(18):
            t += 0.10
            out = ctrl.update(f_before, self.slots_empty, self.ev_pts, occupied_slots_count=0, now=t, force_full=True)
            if out["gateCommand"] == "OPEN" and out["statusCode"] == "OPEN_ENTRY":
                opened = True
                break
        self.assertTrue(opened, f"Sau khi xe phía trước rời ô SAU, Barie phải tự mở cho xe chờ ở TRƯỚC! Last={out['statusCode']}")

        # --- Kịch bản B: Từ IDLE, có xe ở CẢ 2 Ô đồng thời -> PHẢI GIỮ ĐÓNG tới khi 1 xe rời ô mới mở cho xe còn lại! ---
        ctrl.reset_tracking()
        t += 5.0
        for _ in range(12):
            t += 0.10
            out = ctrl.update(f_both, self.slots_empty, self.ev_pts, occupied_slots_count=1, now=t, force_full=True)
            self.assertEqual(out["gateCommand"], "CLOSED", "IDLE có xe cả 2 ô tuyệt đối không được mở!")
        self.assertEqual(out["statusCode"], "WAIT_FRONT_CAR_CLEAR")

        # Xe ở ô TRƯỚC rời đi -> chỉ còn xe ở ô SAU -> tự mở chiều RA (OPEN_EXIT)!
        opened_exit = False
        for _ in range(18):
            t += 0.10
            out = ctrl.update(f_after, self.slots_empty, self.ev_pts, occupied_slots_count=1, now=t, force_full=True)
            if out["gateCommand"] == "OPEN" and out["statusCode"] == "OPEN_EXIT":
                opened_exit = True
                break
        self.assertTrue(opened_exit, f"Sau khi xe ở TRƯỚC rời đi, Barie phải mở chiều RA cho xe ở SAU! Last={out['statusCode']}")

        # --- Kịch bản C: Xe 1 vừa RA (đang ở TRƯỚC), Xe 2 tiến vào ô SAU chờ ra -> giữ ĐÓNG chờ Xe 1 rời TRƯỚC! ---
        for x_step in (760, 700, 640):
            t += 0.06
            ctrl.update(self._paste_car_at(self.empty_img, x_step, 200), self.slots_empty, self.ev_pts, occupied_slots_count=1, now=t, force_full=True)
        for _ in range(12):
            t += 0.08
            out = ctrl.update(f_before, self.slots_empty, self.ev_pts, occupied_slots_count=1, now=t, force_full=True)
        self.assertEqual(out["gateCommand"], "CLOSED")
        for i in range(16):
            t += 0.50
            out = ctrl.update(f_both, self.slots_empty, self.ev_pts, occupied_slots_count=1, now=t, force_full=True)
            self.assertEqual(out["gateCommand"], "CLOSED", "Không được mở khi xe ra trước vẫn còn ở ô TRƯỚC!")
            if i >= 2:
                self.assertEqual(out["statusCode"], "WAIT_FRONT_CAR_CLEAR")
        opened_exit2 = False
        for _ in range(18):
            t += 0.10
            out = ctrl.update(f_after, self.slots_empty, self.ev_pts, occupied_slots_count=1, now=t, force_full=True)
            if out["gateCommand"] == "OPEN" and out["statusCode"] == "OPEN_EXIT":
                opened_exit2 = True
                break
        self.assertTrue(opened_exit2, f"Sau khi xe ra trước rời ô TRƯỚC, Barie phải mở cho xe sau ở SAU! Last={out['statusCode']}")

    def test_16_homography_reproject_and_resnap_on_camera_shift(self):
        """Khi camera xê dịch/xoay/zoom, chiếu Homography 16 điểm từ 4 ô mới phải đưa đúng Barie (P1-P2, TRƯỚC/GIỮA/SAU) bám sát vị trí mới."""
        h_f, w_f = self.empty_img.shape[:2]
        ctrl = BarrierAutoController(config={
            "enabled": True,
            "p1": [420, 260],
            "p2": [460, 40],
            "flip_side": True,
        })
        ctrl.lock_barrier(w_f, h_f, slots_pts=self.slots_empty, ev_pts=self.ev_pts)
        self.assertIn("slot_anchor_ref", ctrl.config, "lock_barrier phải lưu slot_anchor_ref gắn vào 4 ô đỗ!")
        g0 = ctrl.get_geometry(w_f, h_f, slots_pts=self.slots_empty, ev_pts=self.ev_pts)
        self.assertIsNotNone(g0)

        # Mô phỏng camera bị va nhẹ: dịch (+35, +20), xoay +4°, zoom 0.95x
        M = cv2.getRotationMatrix2D((w_f * 0.5, h_f * 0.5), 4.0, 0.95).astype(np.float32)
        M[0, 2] += 35.0
        M[1, 2] += 20.0
        warped_img = cv2.warpAffine(self.empty_img, M, (w_f, h_f), flags=cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE)

        def _xf(pts):
            arr = np.asarray(pts, dtype=np.float32).reshape(-1, 1, 2)
            out = cv2.transform(arr, M).reshape(-1, 2)
            return [[int(round(p[0])), int(round(p[1]))] for p in out]

        shifted_slots = {k: _xf(v) for k, v in self.slots_empty.items()}
        expected_bp = _xf(g0["before_poly"])
        expected_ap = _xf(g0["after_poly"])

        res = ctrl.reproject_and_resnap_to_slots(warped_img, shifted_slots, self.ev_pts, auto_lock=True, resnap_visual=False)
        self.assertTrue(res.get("reprojected"))
        g1 = ctrl.get_geometry(w_f, h_f, slots_pts=shifted_slots, ev_pts=self.ev_pts)
        self.assertIsNotNone(g1)

        def _iou(pa, pb):
            a = np.asarray(pa, dtype=np.int32)
            b = np.asarray(pb, dtype=np.int32)
            m1 = np.zeros((h_f, w_f), dtype=np.uint8)
            m2 = np.zeros((h_f, w_f), dtype=np.uint8)
            cv2.fillPoly(m1, [a], 255)
            cv2.fillPoly(m2, [b], 255)
            inter = int(np.count_nonzero((m1 > 0) & (m2 > 0)))
            union = int(np.count_nonzero((m1 > 0) | (m2 > 0)))
            return inter / float(union) if union > 0 else 0.0

        self.assertGreaterEqual(_iou(g1["before_poly"], expected_bp), 0.94)
        self.assertGreaterEqual(_iou(g1["after_poly"], expected_ap), 0.94)

    def test_17_raised_arm_obstacle_pruning_and_arm_occlusion_bbox(self):
        """Vật cản mảnh (cần barie mở vắt ngang xe) không làm nổ khung hình thoi/lệch vùng UNDER_BARRIER,
        và xe nằm gọn trong ô TRƯỚC không bị báo nhầm CAN: BI CHE do lỗi giải nén bbox (x1,y1,x2,y2)."""
        h_f, w_f = self.empty_img.shape[:2]
        ctrl = self._make_controller(p1=[700, 100], p2=[700, 300])
        geom = ctrl.get_geometry(w_f, h_f, slots_pts=self.slots_empty, ev_pts=self.ev_pts)
        self.assertIsNotNone(geom)

        # Đặt xe gọn trong ô TRƯỚC (tâm x=490, y=200) — cách xa vạch barie x=700
        f_car = self._paste_car_at(self.empty_img, 490, 200)
        # 1) Vẽ thanh cần barie xám rộng 24px cắt dọc qua đúng thân xe
        f_arm_car = f_car.copy()
        cv2.line(f_arm_car, (500, 80), (512, 315), (115, 115, 115), 24, cv2.LINE_AA)
        dets_arm, _ = ctrl._detect_free_space_cars(f_arm_car, geom, None, now=10.0, force_full=True)
        self.assertEqual(len(dets_arm), 1, f"Xe bị cần barie vắt ngang vẫn phải nhận đúng 1 xe! got={dets_arm}")
        self.assertEqual(dets_arm[0]["zone"], "BEFORE_BARRIER", f"Không được lệch sang UNDER_BARRIER! got={dets_arm[0]}")
        bp = np.asarray(dets_arm[0]["box_pts"], dtype=np.float32)
        d01 = float(np.linalg.norm(bp[1] - bp[0]))
        d12 = float(np.linalg.norm(bp[2] - bp[1]))
        self.assertLessEqual(min(d01, d12), 140.0, "Khung xe không được nổ rộng thành hình thoi!")

        # 2) Thanh barie sáng màu (trắng-xám) cắt đôi thân xe -> nối lại thành đúng 1 xe
        f_bright_slice = f_car.copy()
        cv2.line(f_bright_slice, (495, 80), (505, 315), (190, 190, 190), 22, cv2.LINE_AA)
        dets_slice, _ = ctrl._detect_free_space_cars(f_bright_slice, geom, None, now=11.0, force_full=True)
        self.assertEqual(len(dets_slice), 1, f"Xe bị cần barie sáng cắt đôi phải được nối lại! got={dets_slice}")
        self.assertEqual(dets_slice[0]["zone"], "BEFORE_BARRIER")

        # 3) Cần barie đứng một mình trên nền trống -> 0 xe giả
        f_empty_arm = self.empty_img.copy()
        cv2.line(f_empty_arm, (500, 80), (512, 315), (115, 115, 115), 24, cv2.LINE_AA)
        dets_empty, _ = ctrl._detect_free_space_cars(f_empty_arm, geom, None, now=12.0, force_full=True)
        self.assertEqual(len(dets_empty), 0, f"Cần barie trên nền trống không được nhận nhầm thành xe! got={dets_empty}")

        # 4) Arm visual verifier: học nền trống lúc ĐÓNG, sau đó có xe nằm hoàn toàn trong ô TRƯỚC (không chạm P1->P2)
        #    -> TUYỆT ĐỐI không được báo nhầm OCCLUDED / BI CHE!
        ctrl._update_arm_visual_verifier(
            self.empty_img, geom, [],
            has_before=False, has_under=False, has_after=False,
            expected_gate="CLOSED", ts=100.0, dt=0.1,
        )
        ctrl._update_arm_visual_verifier(
            self.empty_img, geom, [],
            has_before=False, has_under=False, has_after=False,
            expected_gate="CLOSED", ts=101.2, dt=0.1,
        )
        dets_clean, _ = ctrl._detect_free_space_cars(f_car, geom, None, now=102.0, force_full=True)
        self.assertEqual(len(dets_clean), 1)
        arm_st, _, _, _, arm_txt = ctrl._update_arm_visual_verifier(
            f_car, geom, dets_clean,
            has_before=True, has_under=False, has_after=False,
            expected_gate="CLOSED", ts=102.0, dt=0.1,
        )
        self.assertNotEqual(arm_st, "OCCLUDED", f"Xe gọn trong ô TRƯỚC không được gây CAN: BI CHE! txt={arm_txt}")


if __name__ == "__main__":
    unittest.main(verbosity=2)
