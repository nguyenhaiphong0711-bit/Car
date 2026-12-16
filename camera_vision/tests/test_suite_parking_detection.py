#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
HỆ THỐNG KIỂM THỬ TỰ ĐỘNG TOÀN DIỆN (AUTOMATED REGRESSION TEST SUITE)
Chuyên dụng cho Mô-đun AI Vision Giám Sát Ô Đỗ Xe Thông Minh
Đảm bảo 100% không còn lỗi nhận diện sai hoặc đỗ lệch giả mạo.
"""

import os
import sys
if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8')
import json
import time
import unittest
import numpy as np
import cv2

BASE_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
sys.path.insert(0, BASE_DIR)
from core.car_detector import EVCarDetector
from core.cable_detector import EVCableDetector
from core.state_stabilizer import SlotStateStabilizer
from core.ai_detector import (
    auto_detect_parking_slots,
    auto_detect_ev_chargers,
    evaluate_slot_enclosure,
    get_default_ev_chargers_1080p,
    order_quad_corners,
)

class TestParkingDetectionSuite(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.detector = EVCarDetector()
        cfg_path = os.path.join(BASE_DIR, "config", "slots_config.json")
        with open(cfg_path, "r", encoding="utf-8") as f:
            cls.cfg = json.load(f)
        cls.slots_dict = {k: v["points"] for k, v in cls.cfg.items()}
        
        # Tạo khung hình mẫu 1080p giả lập bàn làm việc thực tế
        cls.base_frame = np.full((1080, 1920, 3), 220, dtype=np.uint8)
        # Vẽ các vạch ô đỗ xe màu xám tối chuẩn như trên giấy
        for name, pts in cls.slots_dict.items():
            cv2.polylines(cls.base_frame, [np.array(pts, dtype=np.int32)], True, (80, 80, 80), 3)

    def _create_car_frame(self, slot_name, overhang_px, width=50, length=150, angle_deg=0.0, offset_x=0):
        frame = self.base_frame.copy()
        pts = np.array(self.slots_dict[slot_name], dtype=np.float32)
        mid_top = (pts[0] + pts[3]) / 2.0
        mid_bot = (pts[1] + pts[2]) / 2.0
        v = mid_bot - mid_top
        v_norm = v / (np.linalg.norm(v) + 1e-6)
        n_perp = np.array([-v_norm[1], v_norm[0]])
        slot_ang = np.degrees(np.arctan2(v[1], v[0]))
        
        top_pt = mid_top - overhang_px * v_norm + offset_x * n_perp
        center_pt = top_pt + (length / 2.0) * v_norm
        
        car_ang = slot_ang + angle_deg
        rect = ((float(center_pt[0]), float(center_pt[1])), (float(width), float(length)), float(car_ang - 90.0))
        box = cv2.boxPoints(rect).astype(np.int32)
        cv2.fillPoly(frame, [box], (45, 45, 45))
        return frame

    def test_01_all_slots_landmark_position_must_be_aligned(self):
        """Kiểm tra: Tại mốc chuẩn thực tế (thò đầu 10.0% ~ 22px), cả 4 ô LUÔN LÀ [DO DUNG VI TRI]"""
        for s in ["Slot 1", "Slot 2", "Slot 3", "Slot 4"]:
            frame = self._create_car_frame(s, overhang_px=22.0)
            res = self.detector.detect_slots_occupancy(frame, self.slots_dict)
            s_res = res[s]
            self.assertTrue(s_res["occupied"], f"{s} phải có xe")
            self.assertEqual(s_res["alignment"], "ALIGNED", 
                             f"{s} tại mốc chuẩn 22px (trong giới hạn 10% L) PHẢI LÀ ALIGNED (Xanh), nhưng nhận được: {s_res['alignment']}")

    def test_02_all_slots_excessive_overhang_must_be_misaligned(self):
        """Kiểm tra: Khi xe thò ra quá giới hạn (> 11.5% ~ 38px), cả 4 ô PHẢI BÁO ĐỎ [DO LECH VACH!]"""
        for s in ["Slot 1", "Slot 2", "Slot 3", "Slot 4"]:
            frame = self._create_car_frame(s, overhang_px=35.0)
            res = self.detector.detect_slots_occupancy(frame, self.slots_dict)
            s_res = res[s]
            self.assertTrue(s_res["occupied"], f"{s} phải có xe")
            self.assertEqual(s_res["alignment"], "MISALIGNED", 
                             f"{s} khi thò 35px (vượt quá giới hạn 10% L) PHẢI LÀ MISALIGNED (Đỏ), nhưng nhận được: {s_res['alignment']}")

    def test_03_lateral_lane_offset_violation(self):
        """Kiểm tra: Xe đỗ lệch sang mép sườn quá mức đè vạch phải báo ĐỎ [DO LECH VACH!]"""
        pts = np.array(self.slots_dict["Slot 2"], dtype=np.float32)
        slot_w = float(0.5 * (np.linalg.norm(pts[3] - pts[0]) + np.linalg.norm(pts[2] - pts[1])))
        frame = self._create_car_frame("Slot 2", overhang_px=15.0, offset_x=slot_w * 0.44)
        res = self.detector.detect_slots_occupancy(frame, self.slots_dict)
        self.assertEqual(res["Slot 2"]["alignment"], "MISALIGNED", "Xe đỗ lấn sườn đè vạch phải báo ĐỎ")

    def test_04_slanted_parking_severe_angle(self):
        """Kiểm tra: Xe đỗ chéo góc không thẳng hàng phải cảnh báo TILTED (Vàng) hoặc MISALIGNED (Đỏ)"""
        frame = self._create_car_frame("Slot 2", overhang_px=10.0, angle_deg=35.0)
        res = self.detector.detect_slots_occupancy(frame, self.slots_dict)
        self.assertIn(res["Slot 2"]["alignment"], ["TILTED", "MISALIGNED"], 
                      "Xe đỗ chéo góc 35° phải báo cảnh báo (TILTED hoặc MISALIGNED)")

    def test_05_empty_slots_immunity_against_ink_and_shadows(self):
        """Kiểm tra: Các ô trống vẽ chữ P bằng mực xanh và bóng bàn tuyệt đối không bị báo có xe giả"""
        frame = self.base_frame.copy()
        # Giả lập vẽ chữ P màu xanh đậm vào tâm 4 ô
        for name, pts in self.slots_dict.items():
            cx = int(np.mean([p[0] for p in pts]))
            cy = int(np.mean([p[1] for p in pts]))
            cv2.putText(frame, "P", (cx - 15, cy + 20), cv2.FONT_HERSHEY_SIMPLEX, 1.8, (180, 50, 20), 4)
            
        res = self.detector.detect_slots_occupancy(frame, self.slots_dict)
        for s in ["Slot 1", "Slot 2", "Slot 3", "Slot 4"]:
            self.assertFalse(res[s]["occupied"], f"{s} có chữ P mực xanh không được báo có xe")

    def test_06_ai_classifier_onnx_model_inference(self):
        """Kiểm tra mô hình suy luận AI ONNX trên GPU/CPU"""
        # Patch xe thật
        car_patch = np.full((64, 64, 3), 40, dtype=np.uint8)
        cv2.rectangle(car_patch, (15, 10), (50, 55), (80, 80, 80), -1)
        has_car, conf = self.detector.predict_slot_patch(car_patch)
        self.assertTrue(has_car, "Mô hình AI phải nhận diện được xe")
        self.assertGreater(conf, 0.70, "Độ tin cậy AI phải > 70%")

        # Patch nền trắng trống
        empty_patch = np.full((64, 64, 3), 230, dtype=np.uint8)
        has_car_empty, _ = self.detector.predict_slot_patch(empty_patch)
        self.assertFalse(has_car_empty, "Mô hình AI phải nhận diện được ô trống")

    def test_07_ev_chargers_detection_and_geometry(self):
        """Kiểm tra: Nhận diện 2 trụ sạc EV nét liền màu xanh dương và đảm bảo tọa độ hình học 4 đỉnh hợp lệ"""
        test_frame = self.base_frame.copy()
        
        # Vẽ 2 hộp trụ sạc EV mẫu bằng mực xanh dương đậm ở phía dưới các ô đỗ
        # Trụ sạc 1: Dưới ô 1 và 2 (x: 675..884, y: 900..964)
        box1 = np.array([[675, 900], [884, 900], [884, 964], [675, 964]], dtype=np.int32)
        cv2.polylines(test_frame, [box1], True, (220, 100, 20), 4) # BGR blue marker
        cv2.putText(test_frame, "EV", (740, 948), cv2.FONT_HERSHEY_SIMPLEX, 1.4, (220, 100, 20), 3)

        # Trụ sạc 2: Dưới ô 3 và 4 (x: 1414..1605, y: 840..925)
        box2 = np.array([[1414, 850], [1605, 850], [1605, 925], [1414, 925]], dtype=np.int32)
        cv2.polylines(test_frame, [box2], True, (220, 100, 20), 4)
        cv2.putText(test_frame, "EV", (1475, 900), cv2.FONT_HERSHEY_SIMPLEX, 1.4, (220, 100, 20), 3)

        chargers = auto_detect_ev_chargers(test_frame, self.slots_dict)
        self.assertIn("Trụ sạc EV 1", chargers, "Phải nhận diện được Trụ sạc EV 1")
        self.assertIn("Trụ sạc EV 2", chargers, "Phải nhận diện được Trụ sạc EV 2")

        for name in ["Trụ sạc EV 1", "Trụ sạc EV 2"]:
            pts = chargers[name]
            self.assertEqual(len(pts), 4, f"{name} phải có đúng 4 đỉnh tứ giác")
            poly = np.array(pts, dtype=np.int32)
            area = cv2.contourArea(poly)
            self.assertGreater(area, 1000.0, f"{name} diện tích phải đủ lớn (> 1000px²)")
            # Tọa độ Y phải nằm ở phía dưới các ô đỗ xe
            min_y = min(p[1] for p in pts)
            self.assertGreater(min_y, 700, f"{name} phải nằm ở phía dưới các ô đỗ xe (y > 700px)")

    def test_08_scrambled_vertex_order_immunity(self):
        """Kiểm tra: Miễn nhiễm 100% khi tọa độ 4 đỉnh ô đỗ bị xoay/đảo thứ tự [BL, BR, TR, TL]"""
        scrambled = {}
        for idx, (k, pts) in enumerate(self.slots_dict.items()):
            # Xoay vòng đỉnh 1 bước cho Slot 1 & 2 (tái hiện đúng lỗi thực tế trước đây)
            scrambled[k] = pts[1:] + pts[:1] if idx < 2 else list(pts)

        for s in ["Slot 1", "Slot 2", "Slot 3", "Slot 4"]:
            frame = self._create_car_frame(s, overhang_px=15.0)
            res = self.detector.detect_slots_occupancy(frame, scrambled)
            self.assertTrue(res[s]["occupied"], f"{s} phải có xe dù thứ tự đỉnh bị xoay")
            self.assertEqual(res[s]["alignment"], "ALIGNED", f"{s} phải là ALIGNED dù thứ tự đỉnh bị xoay")

    def test_09_brown_and_light_pink_silver_cars_on_yellow_paper(self):
        """Kiểm tra: Nhận diện chính xác xe màu nâu/cam (Slot 1) và xe màu hồng/bạc sáng (Slot 2) trên nền giấy vàng"""
        # Nền giấy vàng thực tế (BGR ~ 148, 202, 214)
        yellow_frame = np.full((1080, 1920, 3), (148, 202, 214), dtype=np.uint8)
        for pts in self.slots_dict.values():
            cv2.polylines(yellow_frame, [np.array(pts, dtype=np.int32)], True, (75, 75, 75), 3)

        test_cases = [
            ("Slot 1", (35, 92, 165)),    # Xe nâu đồng/cam (trước đây bị ~is_wood đục thủng)
            ("Slot 2", (170, 150, 185)),  # Xe hồng bạc sáng (trước đây bị ngưỡng tối bỏ sót)
        ]
        for slot_name, car_bgr in test_cases:
            frame = yellow_frame.copy()
            pts = np.array(order_quad_corners(self.slots_dict[slot_name]), dtype=np.float32)
            mid_top = (pts[0] + pts[3]) / 2.0
            mid_bot = (pts[1] + pts[2]) / 2.0
            v = mid_bot - mid_top
            v_norm = v / (np.linalg.norm(v) + 1e-6)
            slot_ang = np.degrees(np.arctan2(v[1], v[0]))
            center_pt = mid_top + 0.48 * np.linalg.norm(v) * v_norm
            rect = ((float(center_pt[0]), float(center_pt[1])), (80.0, 170.0), float(slot_ang - 90.0))
            box = cv2.boxPoints(rect).astype(np.int32)
            cv2.fillPoly(frame, [box], car_bgr)

            res = self.detector.detect_slots_occupancy(frame, self.slots_dict)[slot_name]
            self.assertTrue(res["occupied"], f"{slot_name} (xe màu {car_bgr}) phải được nhận diện có xe")
            self.assertEqual(res["alignment"], "ALIGNED", f"{slot_name} đỗ thẳng giữa ô phải là ALIGNED")

    def test_10_ev_chargers_no_45deg_diamond_bug(self):
        """Kiểm tra: Trụ sạc EV nghiêng nhẹ gần 0° không bao giờ bị biến dạng thành hình thoi 45°"""
        frame = self.base_frame.copy()
        # Vẽ 2 khung EV nghiêng nhẹ -0.6° và +0.8° (trường hợp gây đảo góc 0°/-90° ở OpenCV minAreaRect)
        for center, ang in [((790, 900), -0.6), ((1530, 860), 0.8)]:
            rect = (center, (195.0, 58.0), ang)
            box = cv2.boxPoints(rect).astype(np.int32)
            cv2.polylines(frame, [box], True, (220, 110, 20), 6)
            cv2.putText(frame, "EV", (center[0] - 32, center[1] + 14), cv2.FONT_HERSHEY_SIMPLEX, 1.3, (220, 110, 20), 3)

        chargers = auto_detect_ev_chargers(frame, self.slots_dict)
        for name in ["Trụ sạc EV 1", "Trụ sạc EV 2"]:
            self.assertIn(name, chargers)
            pts = np.array(chargers[name], dtype=np.float32)
            top_vec = pts[3] - pts[0]
            left_vec = pts[1] - pts[0]
            w = float(np.linalg.norm(top_vec))
            h = float(np.linalg.norm(left_vec))
            tilt_deg = abs(float(np.degrees(np.arctan2(top_vec[1], top_vec[0]))))
            self.assertGreater(w / (h + 1e-5), 2.2, f"{name} phải là hình chữ nhật ngang, không phải hình vuông/thoi")
            self.assertLess(tilt_deg, 15.0, f"{name} bị xoay lệch {tilt_deg:.1f}° (nghi vấn lỗi hình thoi 45°)")

    def test_11_real_snapshots_shadow_and_ev_regression(self):
        """Kiểm tra trên ảnh thực tế hiện trường (kể cả bóng đổ đèn mạnh): 4 ô trống chuẩn & 2 trụ EV không hình thoi"""
        snap_dir = os.path.join(BASE_DIR, "snapshots")
        for fname in ["live_raw_now.jpg", "camera_current_fresh_now.jpg"]:
            fpath = os.path.join(snap_dir, fname)
            if not os.path.exists(fpath):
                continue
            img = cv2.imread(fpath)
            slots = auto_detect_parking_slots(img)
            self.assertEqual(len(slots), 4, f"{fname} phải định vị đủ 4 ô đỗ")
            res = self.detector.detect_slots_occupancy(img, slots)
            for s_name, s_res in res.items():
                self.assertFalse(s_res["occupied"], f"{fname} - {s_name} đang trống nhưng bị báo có xe giả!")

            chargers = auto_detect_ev_chargers(img, slots)
            for ev_name in ["Trụ sạc EV 1", "Trụ sạc EV 2"]:
                self.assertIn(ev_name, chargers)
                pts = np.array(chargers[ev_name], dtype=np.float32)
                w = float(np.linalg.norm(pts[3] - pts[0]))
                h = float(np.linalg.norm(pts[1] - pts[0]))
                self.assertGreater(w / (h + 1e-5), 2.0, f"{fname} - {ev_name} không phải hình chữ nhật ngang!")

    def test_12_realtime_performance_budget(self):
        """Kiểm tra hiệu suất: Giám sát 4 xe 1080p < 45ms/frame và phát hiện EV < 15ms"""
        frame = self.base_frame.copy()
        for pts in self.slots_dict.values():
            p = np.array(pts, dtype=np.int32)
            cx, cy = int(np.mean(p[:, 0])), int(np.mean(p[:, 1]))
            cv2.rectangle(frame, (cx - 40, cy - 85), (cx + 40, cy + 75), (45, 45, 45), -1)

        # Warm-up cache + ONNX
        self.detector.detect_slots_occupancy(frame, self.slots_dict)
        t0 = time.perf_counter()
        for _ in range(10):
            self.detector.detect_slots_occupancy(frame, self.slots_dict)
        avg_ms = (time.perf_counter() - t0) * 1000.0 / 10.0
        self.assertLess(avg_ms, 45.0, f"Tốc độ nhận diện 4 xe quá chậm: {avg_ms:.1f}ms/frame (mục tiêu < 45ms)")

        t0 = time.perf_counter()
        for _ in range(10):
            auto_detect_ev_chargers(frame, self.slots_dict)
        ev_ms = (time.perf_counter() - t0) * 1000.0 / 10.0
        self.assertLess(ev_ms, 15.0, f"Tốc độ nhận diện trụ EV quá chậm: {ev_ms:.1f}ms (mục tiêu < 15ms)")

    def test_13_car_near_thick_marker_border_no_angle_hijack(self):
        """Kiểm tra: Xe đỗ sát vạch bút lông đen dày + dây móc khóa ở sườn KHÔNG bị dính nét viền gây báo lệch giả"""
        frame = np.full((1080, 1920, 3), (148, 202, 214), dtype=np.uint8)
        for pts in self.slots_dict.values():
            # Vẽ vạch viền bút lông đen DÀY 10px (tái hiện trường hợp nét vẽ lẹm vào trong ô)
            cv2.polylines(frame, [np.array(pts, dtype=np.int32)], True, (35, 35, 35), 10)

        # Đặt xe thẳng hoàn toàn bên trong Slot 1, đầu xe chạm sát vạch trên (overhang = 0px) + dây móc khóa nhỏ bên hông
        pts = np.array(order_quad_corners(self.slots_dict["Slot 1"]), dtype=np.float32)
        mid_top = (pts[0] + pts[3]) / 2.0
        mid_bot = (pts[1] + pts[2]) / 2.0
        v = mid_bot - mid_top
        v_norm = v / (np.linalg.norm(v) + 1e-6)
        n_perp = np.array([-v_norm[1], v_norm[0]])
        slot_ang = np.degrees(np.arctan2(v[1], v[0]))

        center_pt = mid_top + 95.0 * v_norm + 20.0 * n_perp
        rect = ((float(center_pt[0]), float(center_pt[1])), (85.0, 180.0), float(slot_ang - 90.0))
        box = cv2.boxPoints(rect).astype(np.int32)
        cv2.fillPoly(frame, [box], (45, 42, 48))
        # Dây móc khóa mảnh 3px thò ra bên sườn xe
        p_wire1 = tuple(np.round(center_pt).astype(int))
        p_wire2 = tuple(np.round(center_pt + 55.0 * n_perp).astype(int))
        cv2.line(frame, p_wire1, p_wire2, (60, 55, 65), 3)

        res = self.detector.detect_slots_occupancy(frame, self.slots_dict)["Slot 1"]
        self.assertTrue(res["occupied"], "Slot 1 phải nhận diện có xe")
        self.assertLess(res["ang_dev"], 12.0, f"Góc xe không được bị kéo lệch bởi vạch viền/dây móc (ang={res['ang_dev']:.1f}°)")
        self.assertEqual(res["alignment"], "ALIGNED", f"Xe nằm hoàn toàn trong ô phải là ALIGNED, nhận được: {res['alignment']}")

    def test_14_blue_charging_cable_connected_vs_unplugged(self):
        """Kiểm tra: Nhận diện chính xác dây sạc màu xanh đã kết nối (EV 1 -> Slot 1) vs dây rơi chưa cắm & xe xanh không cắm"""
        cable_det = EVCableDetector()
        ev_cfg_path = os.path.join(BASE_DIR, "config", "ev_chargers_config.json")
        with open(ev_cfg_path, "r", encoding="utf-8") as f:
            evs_dict = {k: v["points"] for k, v in json.load(f).items()}

        # Tạo khung sa bàn giấy vàng với 2 xe: Slot 1 (xe bạc) & Slot 3 (xe xanh cyan KHÔNG cắm dây)
        frame = np.full((1080, 1920, 3), (148, 202, 214), dtype=np.uint8)
        for pts in self.slots_dict.values():
            cv2.polylines(frame, [np.array(pts, dtype=np.int32)], True, (75, 75, 75), 3)
        for ev_pts in evs_dict.values():
            cv2.polylines(frame, [np.array(ev_pts, dtype=np.int32)], True, (170, 155, 75), 4)

        # Vẽ xe bạc (có kính lái/hậu + ổ cắm đen cái + dây trắng giống xe thật) trong Slot 1 và xe xanh cyan trong Slot 3
        for s_name, car_col in [("Slot 1", (165, 158, 165)), ("Slot 3", (195, 145, 40))]:
            pts = np.array(order_quad_corners(self.slots_dict[s_name]), dtype=np.float32)
            mid_top = (pts[0] + pts[3]) * 0.5
            mid_bot = (pts[1] + pts[2]) * 0.5
            v = mid_bot - mid_top
            v_norm = v / (np.linalg.norm(v) + 1e-6)
            n_perp = np.array([-v_norm[1], v_norm[0]])
            if n_perp[0] < 0:
                n_perp = -n_perp
            slot_ang = np.degrees(np.arctan2(v[1], v[0]))
            ctr = mid_top + 0.50 * np.linalg.norm(v) * v_norm
            cv2.fillPoly(frame, [cv2.boxPoints(((float(ctr[0]), float(ctr[1])), (86.0, 180.0), float(slot_ang - 90.0))).astype(np.int32)], car_col)
            win_col = tuple(max(12, int(c * 0.30)) for c in car_col)
            fw = ctr - 30.0 * v_norm
            rw = ctr + 32.0 * v_norm
            cv2.fillPoly(frame, [cv2.boxPoints(((float(fw[0]), float(fw[1])), (62.0, 40.0), float(slot_ang - 90.0))).astype(np.int32)], win_col)
            cv2.fillPoly(frame, [cv2.boxPoints(((float(rw[0]), float(rw[1])), (58.0, 44.0), float(slot_ang - 90.0))).astype(np.int32)], win_col)
            sock_c = ctr + 22.0 * v_norm
            p_sl = tuple(np.round(sock_c - 26.0 * n_perp).astype(int))
            p_sr = tuple(np.round(sock_c + 26.0 * n_perp).astype(int))
            cv2.line(frame, p_sl, p_sr, (22, 22, 26), 12, cv2.LINE_AA)
            cv2.line(frame, p_sr, tuple(np.round(sock_c + 52.0 * n_perp + 18.0 * v_norm).astype(int)), (215, 220, 225), 4, cv2.LINE_AA)

        # Vẽ dây sạc màu xanh dương nối từ mép trái EV 1 -> vòng xuống dưới -> cắm khít đồng trục vào ổ cắm Slot 1
        ev1_left = np.array(evs_dict["Trụ sạc EV 1"][0], dtype=np.int32)
        s1_pts = np.array(order_quad_corners(self.slots_dict["Slot 1"]), dtype=np.float32)
        s1_mid_top = (s1_pts[0] + s1_pts[3]) * 0.5
        s1_mid_bot = (s1_pts[1] + s1_pts[2]) * 0.5
        s1_v = s1_mid_bot - s1_mid_top
        s1_vn = s1_v / (np.linalg.norm(s1_v) + 1e-6)
        s1_np = np.array([-s1_vn[1], s1_vn[0]])
        if s1_np[0] < 0:
            s1_np = -s1_np
        s1_ctr = s1_mid_top + 0.50 * np.linalg.norm(s1_v) * s1_vn
        s1_sock_l = s1_ctr + 22.0 * s1_vn - 26.0 * s1_np
        s1_plug_tail = s1_sock_l - 46.0 * s1_np
        wire_pts = np.array([
            [ev1_left[0] - 8, ev1_left[1] + 20],
            [ev1_left[0] - 90, ev1_left[1] + 30],
            [ev1_left[0] - 140, ev1_left[1] + 220],
            [int(s1_plug_tail[0]) - 80, int(s1_plug_tail[1]) + 140],
            [int(s1_plug_tail[0]) - 15, int(s1_plug_tail[1]) + 15],
            [int(s1_plug_tail[0]), int(s1_plug_tail[1])],
        ], dtype=np.int32)
        cv2.polylines(frame, [wire_pts], False, (225, 95, 25), 7, cv2.LINE_AA)
        cv2.line(
            frame,
            (int(round(s1_plug_tail[0])), int(round(s1_plug_tail[1]))),
            (int(round(s1_sock_l[0] + 6.0 * s1_np[0])), int(round(s1_sock_l[1] + 6.0 * s1_np[1]))),
            (22, 22, 26), 11, cv2.LINE_AA
        )

        # Vẽ thêm dây xanh CHƯA KẾT NỐI rơi từ EV 2 xuống bàn (không chạm bất kỳ ô nào)
        ev2_left = np.array(evs_dict["Trụ sạc EV 2"][0], dtype=np.int32)
        loose_wire = np.array([
            [ev2_left[0] - 5, ev2_left[1] + 25],
            [ev2_left[0] - 80, ev2_left[1] + 120],
            [ev2_left[0] - 20, ev2_left[1] + 200],
        ], dtype=np.int32)
        cv2.polylines(frame, [loose_wire], False, (225, 95, 25), 7, cv2.LINE_AA)

        c_res = cable_det.detect_cables(frame, self.slots_dict, evs_dict)
        self.assertTrue(c_res["slot_cables"]["Slot 1"]["connected"], "Slot 1 đã cắm dây xanh từ EV 1 phải báo ĐÃ KẾT NỐI")
        self.assertEqual(c_res["slot_cables"]["Slot 1"]["charger"], "Trụ sạc EV 1")
        self.assertFalse(c_res["slot_cables"]["Slot 3"]["connected"], "Xe màu xanh dương ở Slot 3 không cắm dây KHÔNG được báo đã kết nối")
        self.assertFalse(c_res["slot_cables"]["Slot 4"]["connected"], "Dây rơi từ EV 2 chưa cắm vào ô KHÔNG được báo đã kết nối")
        self.assertGreater(len(c_res["connected_contours"]), 0, "Phải trả về contour dây sạc đã kết nối")
        self.assertGreater(len(c_res["unplugged_contours"]), 0, "Phải phân loại dây rơi từ EV 2 là dây chưa kết nối")

        # Kiểm tra exclusion_mask: xe Slot 1 cắm dây sạc KHÔNG bị báo nhầm [DO LECH VACH!]
        occ_res = self.detector.detect_slots_occupancy(frame, self.slots_dict, cable_mask=c_res["exclusion_mask"])
        self.assertTrue(occ_res["Slot 1"]["occupied"], "Slot 1 vẫn phải nhận diện có xe khi đang cắm dây sạc")
        self.assertEqual(occ_res["Slot 1"]["alignment"], "ALIGNED",
                         f"Xe Slot 1 đỗ đúng + cắm dây sạc KHÔNG được báo lệch vạch, nhận được: {occ_res['Slot 1']['alignment']}")

    def test_15_three_cable_states_none_in_slot_and_connected(self):
        """Kiểm tra đủ 3 trạng thái dây sạc: (1) Chưa đưa vào ô, (2) Đã đưa vào ô nhưng chưa kết nối, (3) Đã kết nối dây"""
        cable_det = EVCableDetector()
        ev_cfg_path = os.path.join(BASE_DIR, "config", "ev_chargers_config.json")
        with open(ev_cfg_path, "r", encoding="utf-8") as f:
            evs_dict = {k: v["points"] for k, v in json.load(f).items()}

        frame = np.full((1080, 1920, 3), (148, 202, 214), dtype=np.uint8)
        for pts in self.slots_dict.values():
            cv2.polylines(frame, [np.array(pts, dtype=np.int32)], True, (75, 75, 75), 3)
        for ev_pts in evs_dict.values():
            cv2.polylines(frame, [np.array(ev_pts, dtype=np.int32)], True, (170, 155, 75), 4)

        # Vẽ xe ở Slot 1 (bạc + kính + ổ cắm đen), Slot 2 (đen + ổ cắm đen), Slot 3 (xanh dương)
        for s_name, car_col, lat_shift in [
            ("Slot 1", (165, 158, 165), 0.0),
            ("Slot 2", (45, 42, 48), 35.0),
            ("Slot 3", (195, 145, 40), 0.0),
        ]:
            pts = np.array(order_quad_corners(self.slots_dict[s_name]), dtype=np.float32)
            mid_top = (pts[0] + pts[3]) * 0.5
            mid_bot = (pts[1] + pts[2]) * 0.5
            v = mid_bot - mid_top
            v_norm = v / (np.linalg.norm(v) + 1e-6)
            n_perp = np.array([-v_norm[1], v_norm[0]])
            if n_perp[0] < 0:
                n_perp = -n_perp
            slot_ang = np.degrees(np.arctan2(v[1], v[0]))
            ctr = mid_top + 0.50 * np.linalg.norm(v) * v_norm + lat_shift * n_perp
            cv2.fillPoly(frame, [cv2.boxPoints(((float(ctr[0]), float(ctr[1])), (86.0, 180.0), float(slot_ang - 90.0))).astype(np.int32)], car_col)
            win_col = tuple(max(12, int(c * 0.30)) for c in car_col)
            fw = ctr - 30.0 * v_norm
            rw = ctr + 32.0 * v_norm
            cv2.fillPoly(frame, [cv2.boxPoints(((float(fw[0]), float(fw[1])), (62.0, 40.0), float(slot_ang - 90.0))).astype(np.int32)], win_col)
            cv2.fillPoly(frame, [cv2.boxPoints(((float(rw[0]), float(rw[1])), (58.0, 44.0), float(slot_ang - 90.0))).astype(np.int32)], win_col)
            sock_c = ctr + 50.0 * v_norm
            p_sl = tuple(np.round(sock_c - 26.0 * n_perp).astype(int))
            p_sr = tuple(np.round(sock_c + 26.0 * n_perp).astype(int))
            cv2.line(frame, p_sl, p_sr, (22, 22, 26), 12, cv2.LINE_AA)
            cv2.line(frame, p_sr, tuple(np.round(sock_c + 52.0 * n_perp + 10.0 * v_norm).astype(int)), (215, 220, 225), 4, cv2.LINE_AA)

        # TRẠNG THÁI 3 (CONNECTED) trên Slot 1: Dây xanh từ mép trái EV 1 -> giắc đực cắm khít đồng trục vào ổ cắm sát đuôi xe
        ev1_left = np.array(evs_dict["Trụ sạc EV 1"][0], dtype=np.int32)
        s1_pts = np.array(order_quad_corners(self.slots_dict["Slot 1"]), dtype=np.float32)
        s1_mt = (s1_pts[0] + s1_pts[3]) * 0.5
        s1_mb = (s1_pts[1] + s1_pts[2]) * 0.5
        s1_v = s1_mb - s1_mt
        s1_vn = s1_v / (np.linalg.norm(s1_v) + 1e-6)
        s1_np = np.array([-s1_vn[1], s1_vn[0]])
        if s1_np[0] < 0:
            s1_np = -s1_np
        s1_ctr = s1_mt + 0.50 * np.linalg.norm(s1_v) * s1_vn
        s1_sock_l = s1_ctr + 50.0 * s1_vn - 26.0 * s1_np
        s1_plug_tail = s1_sock_l - 46.0 * s1_np
        w1 = np.array([
            [ev1_left[0] - 8, ev1_left[1] + 20],
            [ev1_left[0] - 110, ev1_left[1] + 50],
            [ev1_left[0] - 150, ev1_left[1] + 210],
            [int(s1_plug_tail[0]) - 80, int(s1_plug_tail[1]) + 130],
            [int(s1_plug_tail[0]), int(s1_plug_tail[1])],
        ], dtype=np.int32)
        cv2.polylines(frame, [w1], False, (225, 95, 25), 7, cv2.LINE_AA)
        cv2.line(
            frame,
            (int(round(s1_plug_tail[0])), int(round(s1_plug_tail[1]))),
            (int(round(s1_sock_l[0] + 6.0 * s1_np[0])), int(round(s1_sock_l[1] + 6.0 * s1_np[1]))),
            (22, 22, 26), 11, cv2.LINE_AA
        )

        # TRẠNG THÁI 2 (IN_SLOT_UNPLUGGED) trên Slot 2: Dây xanh từ mép phải EV 1 ĐÃ ĐƯA VÀO Ô Slot 2,
        # nhưng đầu dây nằm cách thân xe ~50px (CHƯA chạm/kết nối vào xe!)
        ev1_right = np.array(evs_dict["Trụ sạc EV 1"][3], dtype=np.int32)
        s2_pts = np.array(order_quad_corners(self.slots_dict["Slot 2"]), dtype=np.float32)
        s2_bl = s2_pts[1]
        w2 = np.array([
            [ev1_right[0] + 6, ev1_right[1] + 20],
            [ev1_right[0] + 85, ev1_right[1] + 55],
            [int(s2_bl[0]) + 42, int(s2_bl[1]) + 28],
            [int(s2_bl[0]) + 32, int(s2_bl[1]) - 52],  # Nằm trong góc trái dưới Slot 2, cách xe > 45px
        ], dtype=np.int32)
        cv2.polylines(frame, [w2], False, (225, 95, 25), 7, cv2.LINE_AA)

        # TRẠNG THÁI 1 (NONE) trên Slot 3 & Slot 4: Dây xanh treo từ EV 2 ra ngoài bàn, CHƯA đưa vào ô nào
        ev2_left = np.array(evs_dict["Trụ sạc EV 2"][0], dtype=np.int32)
        w3 = np.array([
            [ev2_left[0] - 6, ev2_left[1] + 25],
            [ev2_left[0] - 75, ev2_left[1] + 130],
            [ev2_left[0] - 10, ev2_left[1] + 210],
        ], dtype=np.int32)
        cv2.polylines(frame, [w3], False, (225, 95, 25), 7, cv2.LINE_AA)

        c_res = cable_det.detect_cables(frame, self.slots_dict, evs_dict)
        occ_res = self.detector.detect_slots_occupancy(frame, self.slots_dict, cable_mask=c_res["exclusion_mask"])
        c_res = cable_det.verify_car_connections(c_res, occ_res, frame=frame)

        self.assertEqual(c_res["slot_cables"]["Slot 1"]["state"], "CONNECTED", "Slot 1 phải là CONNECTED (Đã kết nối dây)")
        self.assertEqual(c_res["slot_cables"]["Slot 2"]["state"], "IN_SLOT_UNPLUGGED", "Slot 2 dây đã vào ô nhưng chưa chạm xe phải là IN_SLOT_UNPLUGGED")
        self.assertEqual(c_res["slot_cables"]["Slot 3"]["state"], "NONE", "Slot 3 chưa đưa dây vào ô phải là NONE")
        self.assertEqual(c_res["slot_cables"]["Slot 4"]["state"], "NONE", "Slot 4 chưa đưa dây vào ô phải là NONE")
        self.assertGreater(len(c_res["connected_polylines"]), 0, "Phải có đường tâm đơn cho dây CONNECTED")
        self.assertGreater(len(c_res["in_slot_unplugged_polylines"]), 0, "Phải có đường tâm đơn cho dây IN_SLOT_UNPLUGGED")
        self.assertGreater(len(c_res["outside_unplugged_polylines"]), 0, "Phải có đường tâm đơn cho dây OUTSIDE (chưa đưa vào ô)")

    def test_16_wire_touching_car_without_plugging_stays_unplugged(self):
        """Kiểm tra: Dù dây sạc + giắc đen CHẠM VÀO SƯỜN XE nhưng chưa cắm vào ổ cắm thì KHÔNG được tính là CONNECTED"""
        cable_det = EVCableDetector()
        ev_cfg_path = os.path.join(BASE_DIR, "config", "ev_chargers_config.json")
        with open(ev_cfg_path, "r", encoding="utf-8") as f:
            evs_dict = {k: v["points"] for k, v in json.load(f).items()}

        frame = np.full((1080, 1920, 3), (148, 202, 214), dtype=np.uint8)
        for pts in self.slots_dict.values():
            cv2.polylines(frame, [np.array(pts, dtype=np.int32)], True, (75, 75, 75), 3)
        for ev_pts in evs_dict.values():
            cv2.polylines(frame, [np.array(ev_pts, dtype=np.int32)], True, (170, 155, 75), 4)

        # Vẽ xe bạc trong Slot 1 có ổ cắm đen ở phía ĐUÔI/NÓC sau,
        # nhưng dây xanh + giắc đen CHỈ CHẠM SÁT VÀO MŨI/SƯỜN TRƯỚC XE (chưa cắm vào ổ cắm!)
        pts = np.array(order_quad_corners(self.slots_dict["Slot 1"]), dtype=np.float32)
        mt = (pts[0] + pts[3]) * 0.5
        mb = (pts[1] + pts[2]) * 0.5
        v = mb - mt
        vn = v / (np.linalg.norm(v) + 1e-6)
        np_dir = np.array([-vn[1], vn[0]])
        if np_dir[0] < 0:
            np_dir = -np_dir
        slot_ang = np.degrees(np.arctan2(v[1], v[0]))
        ctr = mt + 0.50 * np.linalg.norm(v) * vn
        cv2.fillPoly(frame, [cv2.boxPoints(((float(ctr[0]), float(ctr[1])), (80.0, 175.0), float(slot_ang - 90.0))).astype(np.int32)], (168, 162, 168))
        # Ổ cắm đen nằm ở nửa sau xe
        sock_c = ctr + 32.0 * vn
        cv2.line(frame, tuple(np.round(sock_c - 22.0 * np_dir).astype(int)),
                 tuple(np.round(sock_c + 22.0 * np_dir).astype(int)), (25, 25, 28), 11, cv2.LINE_AA)

        # Dây xanh từ EV 1 đi lên chạm sườn TRƯỚC xe (lệch ổ cắm 80px + có khe kim lộ ra, KHÔNG cắm vào ổ!)
        ev1_left = np.array(evs_dict["Trụ sạc EV 1"][0], dtype=np.int32)
        touch_front_side = ctr - 52.0 * vn - 42.0 * np_dir
        plug_tail = touch_front_side - 38.0 * np_dir + 18.0 * vn
        w1 = np.array([
            [ev1_left[0] - 8, ev1_left[1] + 20],
            [ev1_left[0] - 110, ev1_left[1] + 50],
            [ev1_left[0] - 140, ev1_left[1] + 200],
            [int(plug_tail[0]) - 40, int(plug_tail[1]) + 100],
            [int(plug_tail[0]), int(plug_tail[1])],
        ], dtype=np.int32)
        cv2.polylines(frame, [w1], False, (225, 95, 25), 7, cv2.LINE_AA)
        cv2.line(frame, (int(plug_tail[0]), int(plug_tail[1])),
                 (int(touch_front_side[0]), int(touch_front_side[1])), (25, 25, 28), 9, cv2.LINE_AA)

        c_res = cable_det.detect_cables(frame, self.slots_dict, evs_dict)
        occ_res = self.detector.detect_slots_occupancy(frame, self.slots_dict, cable_mask=c_res["exclusion_mask"])
        c_res = cable_det.verify_car_connections(c_res, occ_res, frame=frame)
        self.assertEqual(
            c_res["slot_cables"]["Slot 1"]["state"], "IN_SLOT_UNPLUGGED",
            f"Dây chạm sườn xe nhưng chưa cắm vào ổ cắm KHÔNG được tính CONNECTED! ai_p={c_res['slot_cables']['Slot 1']['ai_prob']:.3f}"
        )

    def test_17_wire_passing_through_other_slot_ignored_only_plug_head_counts(self):
        """Kiểm tra: Dây xanh vắt ngang qua Slot 1 nhưng ĐẦU GIẮC ĐEN nằm trong Slot 2 -> BỎ QUA Slot 1, chỉ nhận diện tại Slot 2"""
        cable_det = EVCableDetector()
        ev_cfg_path = os.path.join(BASE_DIR, "config", "ev_chargers_config.json")
        with open(ev_cfg_path, "r", encoding="utf-8") as f:
            evs_dict = {k: v["points"] for k, v in json.load(f).items()}

        frame = np.full((1080, 1920, 3), (148, 202, 214), dtype=np.uint8)
        for pts in self.slots_dict.values():
            cv2.polylines(frame, [np.array(pts, dtype=np.int32)], True, (75, 75, 75), 3)
        for ev_pts in evs_dict.values():
            cv2.polylines(frame, [np.array(ev_pts, dtype=np.int32)], True, (170, 155, 75), 4)

        # Vẽ xe ở Slot 1 (nâu, đỗ đúng, KHÔNG cắm dây) và Slot 2 (bạc + ổ cắm đen)
        car_centers = {}
        car_axes = {}
        for s_name, car_col in [("Slot 1", (65, 95, 145)), ("Slot 2", (165, 158, 165))]:
            pts = np.array(order_quad_corners(self.slots_dict[s_name]), dtype=np.float32)
            mt = (pts[0] + pts[3]) * 0.5
            mb = (pts[1] + pts[2]) * 0.5
            v = mb - mt
            vn = v / (np.linalg.norm(v) + 1e-6)
            np_dir = np.array([-vn[1], vn[0]])
            if np_dir[0] < 0:
                np_dir = -np_dir
            slot_ang = np.degrees(np.arctan2(v[1], v[0]))
            ctr = mt + 0.50 * np.linalg.norm(v) * vn
            car_centers[s_name] = ctr
            car_axes[s_name] = (vn, np_dir)
            cv2.fillPoly(frame, [cv2.boxPoints(((float(ctr[0]), float(ctr[1])), (86.0, 180.0), float(slot_ang - 90.0))).astype(np.int32)], car_col)
            win_col = tuple(max(12, int(c * 0.30)) for c in car_col)
            cv2.fillPoly(frame, [cv2.boxPoints(((float((ctr - 30.0 * vn)[0]), float((ctr - 30.0 * vn)[1])), (62.0, 40.0), float(slot_ang - 90.0))).astype(np.int32)], win_col)
            cv2.fillPoly(frame, [cv2.boxPoints(((float((ctr + 32.0 * vn)[0]), float((ctr + 32.0 * vn)[1])), (58.0, 44.0), float(slot_ang - 90.0))).astype(np.int32)], win_col)
            sock_c = ctr + 50.0 * vn
            p_sl = tuple(np.round(sock_c - 26.0 * np_dir).astype(int))
            p_sr = tuple(np.round(sock_c + 26.0 * np_dir).astype(int))
            cv2.line(frame, p_sl, p_sr, (22, 22, 26), 12, cv2.LINE_AA)
            cv2.line(frame, p_sr, tuple(np.round(sock_c + 52.0 * np_dir + 10.0 * vn).astype(int)), (215, 220, 225), 4, cv2.LINE_AA)

        # Dây xanh từ mép trái EV 1 -> VƯỚNG/VẮT NGANG QUA PHẦN ĐUÔI SLOT 1 -> đi sang SLOT 2 và cắm ĐẦU GIẮC ĐEN vào xe Slot 2!
        ev1_left = np.array(evs_dict["Trụ sạc EV 1"][0], dtype=np.int32)
        s1_pts = np.array(order_quad_corners(self.slots_dict["Slot 1"]), dtype=np.float32)
        s1_pass_pt = s1_pts[1] * 0.35 + s1_pts[2] * 0.65 - np.array([0.0, 35.0])  # Nằm hẳn bên trong Slot 1!
        s2_vn, s2_np = car_axes["Slot 2"]
        s2_sock_l = car_centers["Slot 2"] + 50.0 * s2_vn - 26.0 * s2_np
        s2_plug_tail = s2_sock_l - 46.0 * s2_np

        wire_cross = np.array([
            [ev1_left[0] - 6, ev1_left[1] + 16],
            [ev1_left[0] - 90, ev1_left[1] + 40],
            [int(s1_pass_pt[0]) - 60, int(s1_pass_pt[1]) + 15],
            [int(s1_pass_pt[0]), int(s1_pass_pt[1])],          # Vắt xuyên ngang qua Slot 1!
            [int(s2_plug_tail[0]) - 45, int(s2_plug_tail[1]) + 65],
            [int(s2_plug_tail[0]), int(s2_plug_tail[1])],
        ], dtype=np.int32)
        cv2.polylines(frame, [wire_cross], False, (225, 95, 25), 7, cv2.LINE_AA)
        cv2.line(
            frame,
            (int(round(s2_plug_tail[0])), int(round(s2_plug_tail[1]))),
            (int(round(s2_sock_l[0] + 6.0 * s2_np[0])), int(round(s2_sock_l[1] + 6.0 * s2_np[1]))),
            (22, 22, 26), 11, cv2.LINE_AA
        )

        c_res = cable_det.detect_cables(frame, self.slots_dict, evs_dict)
        occ_res = self.detector.detect_slots_occupancy(frame, self.slots_dict, cable_mask=c_res["exclusion_mask"])
        c_res = cable_det.verify_car_connections(c_res, occ_res, frame=frame)

        self.assertEqual(
            c_res["slot_cables"]["Slot 1"]["state"], "NONE",
            f"Dây xanh chỉ vướng/vắt ngang qua Slot 1 (đầu giắc đen ở Slot 2) PHẢI BỎ QUA Slot 1 -> NONE! Nhận được: {c_res['slot_cables']['Slot 1']['state']}"
        )
        self.assertEqual(
            c_res["slot_cables"]["Slot 2"]["state"], "CONNECTED",
            f"Đầu giắc đen cắm khít trong Slot 2 phải báo CONNECTED! Nhận được: {c_res['slot_cables']['Slot 2']}"
        )
        self.assertIsNotNone(c_res["slot_cables"]["Slot 2"].get("plug_bbox"), "Phải định vị được khung đầu giắc đen tại Slot 2")
        self.assertGreater(len(c_res.get("plug_markers", [])), 0, "Phải xuất danh sách marker đầu giắc đen cho OSD")
        self.assertEqual(occ_res["Slot 1"]["alignment"], "ALIGNED", "Xe Slot 1 bị dây vắt qua vẫn không bị báo lệch giả nhờ exclusion_mask")
        # Kiểm tra nhận diện CỔNG SẠC (đầu màu đen trên xe) cho cả xe Slot 1 (READY) và xe Slot 2 (CONNECTED)
        ports_by_slot = {pm["slot"]: pm for pm in c_res.get("port_markers", [])}
        self.assertIn("Slot 2", ports_by_slot, "Phải nhận diện được CỔNG SẠC màu đen trên nóc xe Slot 2")
        self.assertEqual(ports_by_slot["Slot 2"]["state"], "CONNECTED", "Cổng sạc Slot 2 đang cắm súng sạc phải báo CONNECTED")
        if "Slot 1" in ports_by_slot:
            self.assertEqual(ports_by_slot["Slot 1"]["state"], "READY", "Cổng sạc Slot 1 chưa cắm súng sạc phải báo READY")

    def test_18_ev_charger_immune_to_letter_E_touching_border(self):
        """Kiểm tra: Trụ sạc EV 1 không bao giờ bị co cạnh trái bám nhầm vào chữ 'E' khi chữ E chạm sát viền"""
        syn = np.full((1080, 1920, 3), (148, 202, 214), dtype=np.uint8)
        ev1_gt = np.array([[750, 740], [744, 800], [944, 816], [950, 756]], dtype=np.int32)
        cv2.polylines(syn, [ev1_gt], True, (185, 178, 55), 7, cv2.LINE_AA)
        # Vẽ chữ 'E' và 'V' xanh đậm chạm thẳng vào cạnh trên & đáy viền EV 1
        cv2.line(syn, (805, 744), (805, 805), (125, 42, 18), 8, cv2.LINE_AA)
        cv2.line(syn, (805, 754), (835, 756), (125, 42, 18), 7, cv2.LINE_AA)
        cv2.line(syn, (805, 775), (830, 777), (125, 42, 18), 7, cv2.LINE_AA)
        cv2.line(syn, (805, 796), (835, 798), (125, 42, 18), 7, cv2.LINE_AA)
        cv2.line(syn, (852, 755), (866, 802), (125, 42, 18), 7, cv2.LINE_AA)
        cv2.line(syn, (882, 757), (866, 802), (125, 42, 18), 7, cv2.LINE_AA)

        evs = auto_detect_ev_chargers(syn, None)
        self.assertIn("Trụ sạc EV 1", evs)
        det = np.array(order_quad_corners(evs["Trụ sạc EV 1"]), dtype=np.float32)
        gt = np.array(order_quad_corners(ev1_gt), dtype=np.float32)
        max_err = float(np.max(np.linalg.norm(det - gt, axis=1)))
        self.assertLess(max_err, 6.0, f"Trụ sạc EV 1 bị hút lệch vào chữ E! sai số tối đa={max_err:.2f}px, det={evs['Trụ sạc EV 1']}")

    def test_19_state_stabilizer_blocks_flicker_and_alternating_jitter(self):
        """Kiểm tra bộ lọc chống nhảy trạng thái: miễn nhiễm nhiễu 1-2 frame và dao động xen kẽ A-B-A-B, nhưng đổi đúng khi thật sự đổi"""
        stab = SlotStateStabilizer()
        t = 10.0

        def _mk(occ, align="ALIGNED", cable="NONE", ang=5.0, dist=15.0, prob=0.0):
            return {
                "Slot 1": {
                    "occupied": occ,
                    "alignment": align if occ else "NONE",
                    "confidence": 0.95,
                    "ang_dev": ang,
                    "min_boundary_dist": dist,
                    "cable_state": cable,
                    "cable_connected": (cable == "CONNECTED" and occ),
                    "cable_charger": "Trụ sạc EV 1" if cable == "CONNECTED" else None,
                    "cable_confidence": 0.9 if cable == "CONNECTED" else 0.0,
                    "cable_ai_prob": prob,
                    "cable_in_slot": cable != "NONE",
                    "cable_touches_car": cable == "CONNECTED",
                }
            }

        # Frame đầu tiên: có xe đỗ thẳng
        out = stab.update(_mk(True, "ALIGNED", "NONE"), now=t)
        self.assertTrue(out["Slot 1"]["occupied"])
        self.assertEqual(out["Slot 1"]["alignment"], "ALIGNED")

        # Giả lập nhiễu 2 frame báo mất xe hoặc lệch vạch rồi quay lại -> KHÔNG được nhảy trạng thái
        for _ in range(2):
            t += 0.10
            out = stab.update(_mk(False, "NONE", "NONE"), now=t)
            self.assertTrue(out["Slot 1"]["occupied"], "Nhiễu 1-2 frame mất xe không được làm nhảy trạng thái occupied")

        # Giả lập dao động xen kẽ ALIGNED <-> MISALIGNED (A-B-A-B) trong 10 frame -> giữ nguyên ALIGNED
        for i in range(10):
            t += 0.10
            if i % 2 == 0:
                out = stab.update(_mk(True, "MISALIGNED", "NONE", ang=10.0, dist=-2.0), now=t)
            else:
                out = stab.update(_mk(True, "ALIGNED", "NONE", ang=6.0, dist=12.0), now=t)
            self.assertEqual(out["Slot 1"]["alignment"], "ALIGNED", "Dao động xen kẽ A-B-A-B không được làm nhấp nháy alignment")

        # Chuyển sang MISALIGNED thật sự liên tục 5 frame -> PHẢI chuyển chuẩn sang MISALIGNED
        for _ in range(5):
            t += 0.12
            out = stab.update(_mk(True, "MISALIGNED", "NONE", ang=52.0, dist=-8.0), now=t)
        self.assertEqual(out["Slot 1"]["alignment"], "MISALIGNED", "Xe lệch thật sự liên tục phải chuyển sang MISALIGNED")

    def test_20_state_stabilizer_hysteresis_alignment_and_cable(self):
        """Kiểm tra Hysteresis: dao động sát ngưỡng góc 20° và ngưỡng AI cắm sạc 0.62 không làm nhảy trạng thái"""
        stab = SlotStateStabilizer()
        t = 100.0

        def _mk(align, ang, cable, prob, touches=True):
            return {
                "Slot 2": {
                    "occupied": True,
                    "alignment": align,
                    "confidence": 0.96,
                    "ang_dev": ang,
                    "min_boundary_dist": 14.0,
                    "cable_state": cable,
                    "cable_connected": (cable == "CONNECTED"),
                    "cable_charger": "Trụ sạc EV 1" if cable == "CONNECTED" else None,
                    "cable_confidence": 0.92 if cable == "CONNECTED" else 0.0,
                    "cable_ai_prob": prob,
                    "cable_in_slot": cable != "NONE",
                    "cable_touches_car": touches,
                }
            }

        # Khởi tạo: ALIGNED + CONNECTED
        out = stab.update(_mk("ALIGNED", 18.0, "CONNECTED", 0.78), now=t)
        self.assertEqual(out["Slot 2"]["alignment"], "ALIGNED")
        self.assertEqual(out["Slot 2"]["cable_state"], "CONNECTED")

        # Dao động ngay sát ngưỡng: góc 19.5° <-> 20.8° (chưa vượt ngưỡng vào 22°), ai_prob 0.56 <-> 0.63 (trên ngưỡng giữ 0.48)
        for i in range(12):
            t += 0.10
            ang = 20.8 if (i % 2 == 0) else 19.5
            raw_align = "TILTED" if ang >= 20.0 else "ALIGNED"
            prob = 0.56 if (i % 2 == 0) else 0.63
            raw_cable = "CONNECTED" if prob >= 0.62 else "IN_SLOT_UNPLUGGED"
            out = stab.update(_mk(raw_align, ang, raw_cable, prob, touches=True), now=t)
            self.assertEqual(out["Slot 2"]["alignment"], "ALIGNED", "Dao động sát ngưỡng 20° phải được Hysteresis giữ yên ALIGNED")
            self.assertEqual(out["Slot 2"]["cable_state"], "CONNECTED", "Dao động ai_prob quanh 0.62 phải được Hysteresis giữ yên CONNECTED")
            self.assertEqual(out["Slot 2"]["cable_charger"], "Trụ sạc EV 1", "Metadata trụ sạc không được mất khi đang giữ CONNECTED")

        # Rút sạc thật sự: ai_prob tụt hẳn về 0.10 và không chạm xe trong 6 frame -> PHẢI chuyển về IN_SLOT_UNPLUGGED
        for _ in range(6):
            t += 0.12
            out = stab.update(_mk("ALIGNED", 10.0, "IN_SLOT_UNPLUGGED", 0.10, touches=False), now=t)
        self.assertEqual(out["Slot 2"]["cable_state"], "IN_SLOT_UNPLUGGED", "Khi rút sạc thật phải chuyển sang IN_SLOT_UNPLUGGED")

    def test_21_state_stabilizer_motion_freeze_and_settling_cooldown(self):
        """Kiểm tra đóng băng khi có chuyển động (tay lướt qua/xe đang chạy) + thời gian chờ ổn định sau khi dừng"""
        stab = SlotStateStabilizer()
        t = 200.0
        base_ok = {
            "Slot 1": {
                "occupied": True, "alignment": "ALIGNED", "confidence": 0.95,
                "ang_dev": 5.0, "min_boundary_dist": 12.0,
                "cable_state": "CONNECTED", "cable_connected": True,
                "cable_charger": "Trụ sạc EV 1", "cable_confidence": 0.90,
                "cable_ai_prob": 0.85, "cable_in_slot": True, "cable_touches_car": True,
            }
        }
        glitch_empty = {
            "Slot 1": {
                "occupied": False, "alignment": "NONE", "confidence": 0.90,
                "cable_state": "NONE", "cable_connected": False,
                "cable_charger": None, "cable_confidence": 0.0,
                "cable_ai_prob": 0.0, "cable_in_slot": False, "cable_touches_car": False,
            }
        }

        out = stab.update(base_ok, motion_ratios={"Slot 1": 0.0}, now=t)
        self.assertTrue(out["Slot 1"]["occupied"])
        self.assertEqual(out["Slot 1"]["cable_state"], "CONNECTED")

        # Tay vẫy ngang qua trong 0.5s (motion_ratio > 0.055) khiến raw detect báo trống/mất dây -> PHẢI giữ nguyên trạng thái cũ
        for _ in range(5):
            t += 0.10
            out = stab.update(glitch_empty, motion_ratios={"Slot 1": 0.12}, now=t)
            self.assertTrue(out["Slot 1"]["occupied"])
            self.assertEqual(out["Slot 1"]["cable_state"], "CONNECTED")

        # Tay vừa rời khỏi ô (motion giảm < 0.03): trong 0.30s đầu của cooldown settling vẫn đóng băng không cho rác lọt qua
        for _ in range(3):
            t += 0.10
            out = stab.update(glitch_empty, motion_ratios={"Slot 1": 0.01}, now=t)
            self.assertTrue(out["Slot 1"]["occupied"])
            self.assertEqual(out["Slot 1"]["cable_state"], "CONNECTED")

        # Sau khi qua cooldown 0.35s và xe thật sự đã rời đi liên tục 5 frame -> mới chuyển sang trống
        for _ in range(6):
            t += 0.12
            out = stab.update(glitch_empty, motion_ratios={"Slot 1": 0.005}, now=t)
        self.assertFalse(out["Slot 1"]["occupied"], "Sau khi đứng yên và trống liên tục phải chuyển về occupied=False")
        self.assertEqual(out["Slot 1"]["cable_state"], "NONE")

    def test_22_state_stabilizer_osd_sync_and_marker_grace(self):
        """Kiểm tra đồng bộ OSD dây/súng/cổng sạc theo trạng thái đã chốt và giữ tạm marker trong grace period"""
        stab = SlotStateStabilizer()
        t = 300.0
        committed_conn = {
            "Slot 1": {
                "occupied": True, "alignment": "ALIGNED",
                "cable_state": "CONNECTED", "cable_connected": True,
                "cable_charger": "Trụ sạc EV 1",
            }
        }
        dummy_line = [np.array([[100, 100], [200, 200]], dtype=np.int32)]

        # Raw frame bị nhiễu tụt thành IN_SLOT_UNPLUGGED nhưng committed vẫn là CONNECTED -> OSD PHẢI vẽ màu & nhãn CONNECTED
        raw_cable_flicker = {
            "slot_cables": {"Slot 1": {"state": "IN_SLOT_UNPLUGGED", "plug_point": (200, 200)}},
            "plug_markers": [{"state": "IN_SLOT_UNPLUGGED", "slot": "Slot 1", "charger": "Trụ sạc EV 1", "plug_point": (200, 200), "plug_bbox": (190, 190, 210, 210)}],
            "port_markers": [{"slot": "Slot 1", "state": "READY", "port_point": (202, 198), "port_bbox": (192, 188, 212, 208)}],
            "_components_meta": [{"target_slot": "Slot 1", "polylines": dummy_line, "slot_entries": [{"slot_name": "Slot 1"}]}],
        }
        osd = stab.stabilize_cable_osd(raw_cable_flicker, committed_conn, now=t)
        self.assertEqual(osd["plug_markers"][0]["state"], "CONNECTED", "OSD súng sạc phải đồng bộ theo committed CONNECTED")
        self.assertEqual(osd["port_markers"][0]["state"], "CONNECTED", "OSD cổng sạc phải đồng bộ theo committed CONNECTED")
        self.assertEqual(len(osd["connected"]), 1, "Màu dây sạc phải nằm trong nhóm connected theo trạng thái đã chốt")
        self.assertEqual(len(osd["in_slot_unplugged"]), 0)

        # Frame kế tiếp (+0.15s < 0.35s grace): raw bị mất marker thoáng qua -> OSD vẫn giữ marker không chớp tắt
        raw_cable_drop = {
            "slot_cables": {}, "plug_markers": [], "port_markers": [], "_components_meta": []
        }
        osd2 = stab.stabilize_cable_osd(raw_cable_drop, committed_conn, now=t + 0.15)
        self.assertEqual(len(osd2["plug_markers"]), 1, "Trong grace period 0.35s phải giữ marker súng sạc chống chớp tắt")
        self.assertEqual(len(osd2["port_markers"]), 1, "Trong grace period 0.35s phải giữ marker cổng sạc chống chớp tắt")

        # Sau khi hết grace period (+0.50s) -> xóa marker cũ sạch sẽ
        osd3 = stab.stabilize_cable_osd(raw_cable_drop, committed_conn, now=t + 0.50)
        self.assertEqual(len(osd3["plug_markers"]), 0)
        self.assertEqual(len(osd3["port_markers"]), 0)

    def test_23_slot_full_enclosure_validator_and_tight_border_snap(self):
        """Kiểm tra: (1) Loại bỏ triệt để khung co thụt/không bao trọn ô, (2) 4 ô trên ảnh thực tế bám khít 100% tim vạch"""
        # 1. Tạo ảnh giả lập 1 ô vẽ nét đen chuẩn, kiểm tra validator loại khung bị thụt cạnh phải 9px vào trong
        syn = np.full((600, 600), 215, dtype=np.uint8)
        true_quad = np.array([[150, 120], [130, 400], [430, 400], [410, 120]], dtype=np.int32)
        cv2.polylines(syn, [true_quad], True, 55, 6, cv2.LINE_AA)
        bg = cv2.GaussianBlur(syn.astype(np.float32), (31, 31), 0)
        ink = np.clip(bg - syn.astype(np.float32), 0.0, 255.0)

        ok_true, _, m_true = evaluate_slot_enclosure(true_quad.astype(np.float32).tolist(), ink, (0, 0))
        self.assertTrue(ok_true, f"Khung trùng khít vạch đen phải hợp lệ: {m_true}")
        self.assertEqual(m_true["unenclosed_edges"], [])

        # Cạnh phải bị thụt vào trong 9px (tái hiện chính xác lỗi ảnh người dùng báo)
        shrunk_quad = np.array([[150, 120], [130, 400], [421, 400], [401, 120]], dtype=np.float32)
        ok_shrunk, _, m_shrunk = evaluate_slot_enclosure(shrunk_quad.tolist(), ink, (0, 0))
        self.assertFalse(ok_shrunk, f"Khung có cạnh phải thụt vào trong 9px PHẢI bị loại bỏ! metrics={m_shrunk}")
        self.assertGreater(len(m_shrunk["unenclosed_edges"]), 0)

        # Chỉ góc dưới phải bị kéo hụt vào trong 11px (mép dưới hở vạch) -> PHẢI bị loại bỏ
        corner_cut_quad = np.array([[150, 120], [130, 400], [418, 396], [410, 120]], dtype=np.float32)
        ok_corner, _, m_corner = evaluate_slot_enclosure(corner_cut_quad.tolist(), ink, (0, 0))
        self.assertFalse(ok_corner, f"Khung hở góc dưới phải vào nền trắng PHẢI bị loại bỏ! metrics={m_corner}")

        # 2. Kiểm tra trên ảnh hiện trường 1080p: tất cả 4 ô (đặc biệt Slot 2 & 3) bám khít vạch, không hở cạnh nào
        snap_dir = os.path.join(BASE_DIR, "snapshots")
        for fname in ["camera_current_live.jpg", "camera_live_right_now.jpg"]:
            fpath = os.path.join(snap_dir, fname)
            if not os.path.exists(fpath):
                continue
            img = cv2.imread(fpath)
            self.assertIsNotNone(img)
            det = auto_detect_parking_slots(img, allow_fallback=False)
            self.assertEqual(len(det), 4, f"{fname} phải nhận diện trọn vẹn 4 ô hợp lệ")
            g = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY).astype(np.float32)
            ink_real = np.clip(cv2.GaussianBlur(g, (31, 31), 0) - g, 0.0, 255.0)
            for s_name, pts in det.items():
                ok_s, _, ms = evaluate_slot_enclosure(pts, ink_real, (0, 0))
                self.assertTrue(ok_s, f"{fname} {s_name} không đạt kiểm định bao trọn ô: {ms}")
                self.assertGreaterEqual(ms["min_cov"], 0.85, f"{fname} {s_name} bám vạch chưa đủ khít: {ms}")

    def test_24_port_and_gun_only_active_when_car_aligned(self):
        """Kiểm tra: Bài toán nhận diện CỔNG SẠC và SÚNG SẠC chỉ thực thi khi xe đã đỗ đúng ô (ALIGNED)"""
        cable_det = EVCableDetector()
        ev_cfg_path = os.path.join(BASE_DIR, "config", "ev_chargers_config.json")
        with open(ev_cfg_path, "r", encoding="utf-8") as f:
            evs_dict = {k: v["points"] for k, v in json.load(f).items()}

        # Tạo khung hình có xe + cổng sạc đen ở Slot 1 (đỗ ĐÚNG) và Slot 2 (đỗ LỆCH), dây xanh cắm vào cả 2 ô
        frame = np.full((1080, 1920, 3), (148, 202, 214), dtype=np.uint8)
        for pts in self.slots_dict.values():
            cv2.polylines(frame, [np.array(pts, dtype=np.int32)], True, (75, 75, 75), 3)
        for ev_pts in evs_dict.values():
            cv2.polylines(frame, [np.array(ev_pts, dtype=np.int32)], True, (170, 155, 75), 4)

        ev1_left = np.array(evs_dict["Trụ sạc EV 1"][0], dtype=np.int32)
        for s_name, overhang, col in [("Slot 1", 10.0, (165, 158, 165)), ("Slot 2", 42.0, (165, 158, 165))]:
            pts = np.array(order_quad_corners(self.slots_dict[s_name]), dtype=np.float32)
            mt, mb = (pts[0] + pts[3]) * 0.5, (pts[1] + pts[2]) * 0.5
            v = mb - mt
            vn = v / (np.linalg.norm(v) + 1e-6)
            np_dir = np.array([-vn[1], vn[0]])
            if np_dir[0] < 0:
                np_dir = -np_dir
            slot_ang = np.degrees(np.arctan2(v[1], v[0]))
            top_pt = mt - overhang * vn
            ctr = top_pt + 90.0 * vn
            cv2.fillPoly(frame, [cv2.boxPoints(((float(ctr[0]), float(ctr[1])), (86.0, 180.0), float(slot_ang - 90.0))).astype(np.int32)], col)
            sock_c = ctr + 50.0 * vn
            p_sl = sock_c - 26.0 * np_dir
            p_sr = sock_c + 26.0 * np_dir
            cv2.line(frame, tuple(np.round(p_sl).astype(int)), tuple(np.round(p_sr).astype(int)), (22, 22, 26), 12, cv2.LINE_AA)
            plug_tail = p_sl - 44.0 * np_dir
            w_pts = np.array([
                [ev1_left[0] - 6, ev1_left[1] + 20],
                [int(plug_tail[0]) - 25, int(plug_tail[1]) + 80],
                [int(plug_tail[0]), int(plug_tail[1])],
            ], dtype=np.int32)
            cv2.polylines(frame, [w_pts], False, (225, 95, 25), 7, cv2.LINE_AA)
            cv2.line(frame, tuple(np.round(plug_tail).astype(int)), tuple(np.round(p_sl + 6.0 * np_dir).astype(int)), (22, 22, 26), 11, cv2.LINE_AA)

        c_raw = cable_det.detect_cables(frame, self.slots_dict, evs_dict)
        occ_res = self.detector.detect_slots_occupancy(frame, self.slots_dict, cable_mask=c_raw["exclusion_mask"])
        self.assertEqual(occ_res["Slot 1"]["alignment"], "ALIGNED")
        self.assertEqual(occ_res["Slot 2"]["alignment"], "MISALIGNED")

        # 1) Khi Slot 1 ALIGNED và Slot 2 MISALIGNED: chỉ Slot 1 có port/gun, Slot 2 PHẢI bị bỏ qua hoàn toàn!
        c_verified = cable_det.verify_car_connections(c_raw, occ_res, frame=frame)
        port_slots = {pm["slot"] for pm in c_verified["port_markers"]}
        plug_slots = {mk["slot"] for mk in c_verified["plug_markers"] if mk.get("slot") is not None}
        self.assertIn("Slot 1", port_slots, "Slot 1 đỗ đúng phải được nhận diện CỔNG SẠC")
        self.assertNotIn("Slot 2", port_slots, "Slot 2 đỗ lệch KHÔNG được nhận diện CỔNG SẠC")
        self.assertNotIn("Slot 2", plug_slots, "Slot 2 đỗ lệch KHÔNG được nhận diện SÚNG SẠC")
        self.assertEqual(c_verified["slot_cables"]["Slot 2"]["state"], "NONE")

        # 2) Khi KHÔNG có ô nào đỗ đúng (ép cả Slot 1 thành MISALIGNED): trả về rỗng 100% cổng sạc & súng sạc!
        c_raw2 = cable_det.detect_cables(frame, self.slots_dict, evs_dict)
        occ_none_aligned = {k: dict(v) for k, v in occ_res.items()}
        occ_none_aligned["Slot 1"]["alignment"] = "MISALIGNED"
        c_empty = cable_det.verify_car_connections(c_raw2, occ_none_aligned, frame=frame)
        self.assertEqual(len(c_empty["port_markers"]), 0, "Không có xe đỗ đúng -> KHÔNG được xuất port_markers")
        self.assertEqual(len(c_empty["plug_markers"]), 0, "Không có xe đỗ đúng -> KHÔNG được xuất plug_markers")
        for s_name in self.slots_dict:
            self.assertEqual(c_empty["slot_cables"][s_name]["state"], "NONE")

        # 3) Kiểm tra SlotStateStabilizer: khi xe bị đẩy từ ALIGNED sang MISALIGNED -> tự động tắt cable_state và xóa sạch OSD
        stab = SlotStateStabilizer()
        t = 500.0
        aligned_raw = {
            "Slot 1": {
                "occupied": True, "alignment": "ALIGNED", "confidence": 0.96,
                "ang_dev": 4.0, "min_boundary_dist": 12.0,
                "cable_state": "CONNECTED", "cable_connected": True,
                "cable_charger": "Trụ sạc EV 1", "cable_confidence": 0.92,
                "cable_ai_prob": 0.88, "cable_in_slot": True, "cable_touches_car": True,
            }
        }
        out_ok = stab.update(aligned_raw, now=t)
        self.assertEqual(out_ok["Slot 1"]["cable_state"], "CONNECTED")
        osd_ok = stab.stabilize_cable_osd(c_verified, out_ok, now=t)
        self.assertGreater(len(osd_ok["port_markers"]), 0)

        mis_raw = {
            "Slot 1": {
                "occupied": True, "alignment": "MISALIGNED", "confidence": 0.96,
                "ang_dev": 50.0, "min_boundary_dist": -10.0,
                "cable_state": "NONE", "cable_connected": False,
                "cable_charger": None, "cable_confidence": 0.0,
                "cable_ai_prob": 0.0, "cable_in_slot": False, "cable_touches_car": False,
            }
        }
        for _ in range(6):
            t += 0.12
            out_mis = stab.update(mis_raw, now=t)
        self.assertEqual(out_mis["Slot 1"]["alignment"], "MISALIGNED")
        self.assertEqual(out_mis["Slot 1"]["cable_state"], "NONE")
        osd_mis = stab.stabilize_cable_osd(c_verified, out_mis, now=t)
        self.assertEqual(len(osd_mis["port_markers"]), 0, "Khi không còn xe đỗ đúng phải xóa sạch OSD cổng sạc")
        self.assertEqual(len(osd_mis["plug_markers"]), 0, "Khi không còn xe đỗ đúng phải xóa sạch OSD súng sạc")

    def test_25_port_rear_both_directions_pin_disappear_fixed_wire_and_5A(self):
        """Kiểm tra đủ 5 quy tắc thực tế: (1+2B) Cổng sạc phía hậu cả tiến/lùi + dây nhiều màu, (4C) Đầu kim biến mất + dây cố định, (5A) Không hiện súng ngoài ô"""
        cable_det = EVCableDetector()
        ev_cfg_path = os.path.join(BASE_DIR, "config", "ev_chargers_config.json")
        with open(ev_cfg_path, "r", encoding="utf-8") as f:
            evs_dict = {k: v["points"] for k, v in json.load(f).items()}

        # 1) Quy tắc 1 + 2B + 5A:
        #    - Slot 1: Xe bạc ĐỖ TIẾN (cổng sạc phía hậu dưới, dây màu đỏ) + dây xanh nằm NGOÀI Ô -> hiện CONG SAC, KHÔNG hiện SUNG SAC ngoài ô
        #    - Slot 2: Xe bạc ĐỖ LÙI (cổng sạc phía hậu trên, dây màu vàng) -> nhận diện đúng cổng sạc ở nửa trên thân xe!
        frame = np.full((1080, 1920, 3), (148, 202, 214), dtype=np.uint8)
        for pts in self.slots_dict.values():
            cv2.polylines(frame, [np.array(pts, dtype=np.int32)], True, (75, 75, 75), 3)
        for ev_pts in evs_dict.values():
            cv2.polylines(frame, [np.array(ev_pts, dtype=np.int32)], True, (170, 155, 75), 4)

        port_gt_y = {}
        for s_name, rear_sign, wire_bgr in [
            ("Slot 1", +1.0, (40, 45, 215)),   # Xe tiến -> cổng sạc phía hậu dưới (+vn), dây đỏ
            ("Slot 2", -1.0, (35, 205, 235)),  # Xe lùi -> cổng sạc phía hậu trên (-vn), dây vàng
        ]:
            pts = np.array(order_quad_corners(self.slots_dict[s_name]), dtype=np.float32)
            mt, mb = (pts[0] + pts[3]) * 0.5, (pts[1] + pts[2]) * 0.5
            v = mb - mt
            vn = v / (np.linalg.norm(v) + 1e-6)
            np_dir = np.array([-vn[1], vn[0]])
            if np_dir[0] < 0:
                np_dir = -np_dir
            slot_ang = np.degrees(np.arctan2(v[1], v[0]))
            ctr = mt + 0.50 * np.linalg.norm(v) * vn
            cv2.fillPoly(frame, [cv2.boxPoints(((float(ctr[0]), float(ctr[1])), (86.0, 180.0), float(slot_ang - 90.0))).astype(np.int32)], (175, 175, 178))
            # Cổng sạc DuPont đen ở đúng phía hậu (tiến: +48px, lùi: -48px)
            sock_c = ctr + (48.0 * rear_sign) * vn
            port_gt_y[s_name] = float(sock_c[1])
            p_sl = sock_c - 26.0 * np_dir
            p_sr = sock_c + 26.0 * np_dir
            cv2.line(frame, tuple(np.round(p_sl).astype(int)), tuple(np.round(p_sr).astype(int)), (18, 18, 22), 12, cv2.LINE_AA)
            cv2.line(frame, tuple(np.round(p_sr).astype(int)), tuple(np.round(p_sr + 22.0 * np_dir + 14.0 * vn).astype(int)), wire_bgr, 5, cv2.LINE_AA)

        # Vẽ súng sạc (dây xanh + vỏ đen) nằm NGOÀI Ô (gần EV 1)
        ev1_l = np.array(evs_dict["Trụ sạc EV 1"][0], dtype=np.int32)
        out_wire = np.array([[ev1_l[0] - 8, ev1_l[1] + 20], [ev1_l[0] - 90, ev1_l[1] + 130], [ev1_l[0] - 40, ev1_l[1] + 200]], dtype=np.int32)
        cv2.polylines(frame, [out_wire], False, (225, 95, 25), 7, cv2.LINE_AA)
        cv2.line(frame, (ev1_l[0] - 40, ev1_l[1] + 200), (ev1_l[0] - 10, ev1_l[1] + 205), (20, 20, 24), 10, cv2.LINE_AA)

        c_raw = cable_det.detect_cables(frame, self.slots_dict, evs_dict)
        occ_res = self.detector.detect_slots_occupancy(frame, self.slots_dict, cable_mask=c_raw["exclusion_mask"])
        c_ver = cable_det.verify_car_connections(c_raw, occ_res, frame=frame)
        ports_by_slot = {pm["slot"]: pm for pm in c_ver["port_markers"]}
        self.assertIn("Slot 1", ports_by_slot, "Slot 1 đỗ tiến phải nhận diện được CỔNG SẠC phía hậu dưới")
        self.assertIn("Slot 2", ports_by_slot, "Slot 2 đỗ lùi phải nhận diện được CỔNG SẠC phía hậu trên")
        self.assertLess(abs(ports_by_slot["Slot 1"]["port_point"][1] - port_gt_y["Slot 1"]), 28.0)
        self.assertLess(abs(ports_by_slot["Slot 2"]["port_point"][1] - port_gt_y["Slot 2"]), 28.0)
        self.assertEqual(len(c_ver["plug_markers"]), 0, "Quy tắc 5A: Súng sạc nằm NGOÀI Ô không được hiển thị marker [SUNG SAC]")

        # 2) Quy tắc 4C (Quan sát đầu kim): Súng sạc tiến sát cổng sạc Slot 1 nhưng CÒN LỘ ĐẦU KIM KIM LOẠI (khe sáng 14px) -> CHƯA CẮM!
        frame_pin = frame.copy()
        pts1 = np.array(order_quad_corners(self.slots_dict["Slot 1"]), dtype=np.float32)
        mt1, mb1 = (pts1[0] + pts1[3]) * 0.5, (pts1[1] + pts1[2]) * 0.5
        vn1 = (mb1 - mt1) / (np.linalg.norm(mb1 - mt1) + 1e-6)
        np1 = np.array([-vn1[1], vn1[0]])
        if np1[0] < 0:
            np1 = -np1
        ctr1 = mt1 + 0.50 * np.linalg.norm(mb1 - mt1) * vn1
        sock1_l = ctr1 + 48.0 * vn1 - 26.0 * np1
        # Dừng vỏ đen súng sạc cách mép cổng 18px, vẽ chân kim bạc sáng ở giữa khe!
        gun_nose = sock1_l - 18.0 * np1
        gun_tail = gun_nose - 36.0 * np1
        w_pin = np.array([[ev1_l[0] - 8, ev1_l[1] + 20], [int(gun_tail[0]) - 35, int(gun_tail[1]) + 80], [int(gun_tail[0]), int(gun_tail[1])]], dtype=np.int32)
        cv2.polylines(frame_pin, [w_pin], False, (225, 95, 25), 7, cv2.LINE_AA)
        cv2.line(frame_pin, tuple(np.round(gun_tail).astype(int)), tuple(np.round(gun_nose).astype(int)), (20, 20, 24), 10, cv2.LINE_AA)
        cv2.line(frame_pin, tuple(np.round(gun_nose).astype(int)), tuple(np.round(sock1_l - 2.0 * np1).astype(int)), (185, 190, 195), 2, cv2.LINE_AA)

        c_pin = cable_det.detect_cables(frame_pin, self.slots_dict, evs_dict)
        occ_pin = self.detector.detect_slots_occupancy(frame_pin, self.slots_dict, cable_mask=c_pin["exclusion_mask"])
        c_pin = cable_det.verify_car_connections(c_pin, occ_pin, frame=frame_pin)
        self.assertEqual(
            c_pin["slot_cables"]["Slot 1"]["state"], "IN_SLOT_UNPLUGGED",
            f"Khi còn khe hở lộ đầu kim kim loại giữa súng và cổng sạc PHẢI giữ IN_SLOT_UNPLUGGED! got={c_pin['slot_cables']['Slot 1']}"
        )
        self.assertTrue(c_pin["slot_cables"]["Slot 1"].get("pin_visible", False), "Phải phát hiện pin_visible=True khi còn lộ đầu kim")

        # 3) Quy tắc 4C (Dây cố định trong SlotStateStabilizer):
        #    Đầu kim đã biến mất nhưng dây đang di chuyển (plug_point dịch 15px/frame) -> chưa chốt CONNECTED;
        #    khi dây đứng yên cố định (dịch <= 2px) qua 4 frame -> chốt CONNECTED!
        stab = SlotStateStabilizer()
        t = 600.0

        def _mk_s(c_state, pt, pin_vis=False):
            return {
                "Slot 1": {
                    "occupied": True, "alignment": "ALIGNED", "confidence": 0.96,
                    "ang_dev": 3.0, "min_boundary_dist": 14.0,
                    "cable_state": c_state, "cable_connected": (c_state == "CONNECTED"),
                    "cable_charger": "Trụ sạc EV 1", "cable_confidence": 0.92,
                    "cable_ai_prob": 0.88 if c_state == "CONNECTED" else 0.30,
                    "cable_in_slot": True, "cable_touches_car": True,
                    "cable_plug_point": pt,
                    "cable_pin_visible": pin_vis,
                    "cable_pin_disappeared": not pin_vis,
                }
            }

        # Khởi tạo: súng vào ô, đang lộ đầu kim -> IN_SLOT_UNPLUGGED
        out = stab.update(_mk_s("IN_SLOT_UNPLUGGED", [600, 600], pin_vis=True), now=t)
        self.assertEqual(out["Slot 1"]["cable_state"], "IN_SLOT_UNPLUGGED")

        # Đầu kim biến mất nhưng tay vẫn đang đẩy/di chuyển dây (dịch 15px mỗi frame) -> KHÔNG được chốt CONNECTED!
        for i in range(6):
            t += 0.10
            out = stab.update(_mk_s("CONNECTED", [600 + (i + 1) * 15, 600], pin_vis=False), now=t)
            self.assertEqual(out["Slot 1"]["cable_state"], "IN_SLOT_UNPLUGGED", "Dây chưa cố định (đang di chuyển) không được chốt CONNECTED")

        # Dây dừng hẳn cố định tại [690, 600] (dao động <= 1px) -> sau đủ số frame & dwell PHẢI chốt CONNECTED!
        for i in range(6):
            t += 0.12
            out = stab.update(_mk_s("CONNECTED", [690 + (i % 2), 600], pin_vis=False), now=t)
        self.assertEqual(out["Slot 1"]["cable_state"], "CONNECTED", "Khi đầu kim biến mất và dây đã cố định PHẢI chốt CONNECTED")

    def test_26_slot4_front_parallax_does_not_trap_misaligned(self):
        """Kiểm tra: Xe đỗ gọn trong Slot 4 (mũi xe phối cảnh 3D nhô nhẹ -7px nhưng vẫn dư +33px dung sai) KHÔNG bao giờ bị kẹt MISALIGNED"""
        # 1) Kiểm tra car_detector trả về min_tol_margin > 0 khi xe nằm gọn trong dung sai phối cảnh
        frame_ok = self._create_car_frame("Slot 4", overhang_px=15.0)
        res_ok = self.detector.detect_slots_occupancy(frame_ok, self.slots_dict)["Slot 4"]
        self.assertEqual(res_ok["alignment"], "ALIGNED")
        self.assertIn("min_tol_margin", res_ok)
        self.assertGreater(res_ok["min_tol_margin"], 5.0, f"Xe trong dung sai phải có min_tol_margin dương rõ rệt: {res_ok}")

        # 2) Giả lập đúng tình huống người dùng đặt xe vào Slot 4:
        #    Lúc đặt hơi lệch (MISALIGNED), sau đó đẩy gọn hoàn toàn vào trong ô (ALIGNED, min_boundary_dist=-7px, min_tol_margin=+33px)
        stab = SlotStateStabilizer()
        t = 700.0
        mis_frame = {
            "Slot 4": {
                "occupied": True, "alignment": "MISALIGNED", "confidence": 0.98,
                "ang_dev": 6.0, "min_boundary_dist": -42.0, "min_tol_margin": -5.0,
                "cable_state": "NONE", "cable_connected": False,
            }
        }
        out = stab.update(mis_frame, now=t)
        self.assertEqual(out["Slot 4"]["alignment"], "MISALIGNED")

        # Xe đã được đặt gọn hẳn vào trong ô (min_boundary_dist=-7px do chiều cao 3D mũi xe, nhưng min_tol_margin=+33px!)
        aligned_parallax_frame = {
            "Slot 4": {
                "occupied": True, "alignment": "ALIGNED", "confidence": 0.99,
                "ang_dev": 3.2, "min_boundary_dist": -7.0, "min_tol_margin": 33.0,
                "cable_state": "NONE", "cable_connected": False,
            }
        }
        for _ in range(7):
            t += 0.12
            out = stab.update(aligned_parallax_frame, now=t)
        self.assertEqual(
            out["Slot 4"]["alignment"], "ALIGNED",
            f"Xe nằm hoàn toàn trong Slot 4 (min_tol_margin=+33px) phải thoát khỏi MISALIGNED về ALIGNED! got={out['Slot 4']['alignment']}"
        )

    def test_27_port_at_tail_bumper_never_confused_with_windshield_or_rear_window(self):
        """Kiểm tra: Cổng sạc gắn sát đuôi xe (cản sau) TUYỆT ĐỐI không bị nhầm sang kính lái trước, kính hậu hay nắp capo phản chiếu xanh"""
        from core.cable_detector import _detect_car_charging_port
        frame = np.full((1080, 1920, 3), (148, 202, 214), dtype=np.uint8)
        for pts in self.slots_dict.values():
            cv2.polylines(frame, [np.array(pts, dtype=np.int32)], True, (75, 75, 75), 3)

        # Kiểm tra cả 2 chiều trên Slot 4 (ô biên nghiêng):
        # - Xe tiến: mũi xanh đậm + kính lái đen tuyền (t=0.30) + kính hậu đen tuyền (t=0.65) + CỔNG SẠC sát đuôi dưới (t=0.92)
        # - Xe lùi:  CỔNG SẠC sát đuôi trên (t=0.08) + kính hậu đen tuyền (t=0.35) + kính lái đen tuyền (t=0.70) + mũi xanh đậm
        for slot_name, tail_sign in [("Slot 4", +1.0), ("Slot 3", -1.0)]:
            pts = np.array(order_quad_corners(self.slots_dict[slot_name]), dtype=np.float32)
            mt, mb = (pts[0] + pts[3]) * 0.5, (pts[1] + pts[2]) * 0.5
            v = mb - mt
            vn = v / (np.linalg.norm(v) + 1e-6)
            np_dir = np.array([-vn[1], vn[0]])
            if np_dir[0] < 0:
                np_dir = -np_dir
            slot_ang = np.degrees(np.arctan2(v[1], v[0]))
            ctr = mt + 0.50 * np.linalg.norm(v) * vn

            # Thân xe bạc
            car_box = cv2.boxPoints(((float(ctr[0]), float(ctr[1])), (88.0, 180.0), float(slot_ang - 90.0))).astype(np.int32)
            cv2.fillPoly(frame, [car_box], (178, 178, 182))
            # Nắp capo phản chiếu xanh đậm + bóng gầm cản sau tối (t=0.96 -> không được nhầm sang bóng gầm!)
            hood_c = ctr - (72.0 * tail_sign) * vn
            cv2.fillPoly(frame, [cv2.boxPoints(((float(hood_c[0]), float(hood_c[1])), (72.0, 30.0), float(slot_ang - 90.0))).astype(np.int32)], (125, 100, 40))
            bumper_shadow = ctr + (84.0 * tail_sign) * vn
            cv2.fillPoly(frame, [cv2.boxPoints(((float(bumper_shadow[0]), float(bumper_shadow[1])), (68.0, 14.0), float(slot_ang - 90.0))).astype(np.int32)], (35, 35, 38))
            # Kính lái trước & kính hậu to tối (trên thân xe bạc)
            fw_c = ctr - (38.0 * tail_sign) * vn
            rw_c = ctr + (14.0 * tail_sign) * vn
            cv2.fillPoly(frame, [cv2.boxPoints(((float(fw_c[0]), float(fw_c[1])), (64.0, 34.0), float(slot_ang - 90.0))).astype(np.int32)], (30, 30, 34))
            cv2.fillPoly(frame, [cv2.boxPoints(((float(rw_c[0]), float(rw_c[1])), (56.0, 34.0), float(slot_ang - 90.0))).astype(np.int32)], (24, 24, 28))
            # CỔNG SẠC DuPont đen mảnh gắn trên cốp sau sát đuôi (t=0.77 hoặc t=0.23)
            port_gt = ctr + (48.0 * tail_sign) * vn
            cv2.line(
                frame,
                tuple(np.round(port_gt - 24.0 * np_dir).astype(int)),
                tuple(np.round(port_gt + 24.0 * np_dir).astype(int)),
                (22, 22, 26), 10, cv2.LINE_AA
            )

            port = _detect_car_charging_port(frame, car_box.reshape(-1, 1, 2), 640, 360)
            self.assertIsNotNone(port, f"{slot_name} phải tìm được cổng sạc sát đuôi xe")
            err = float(np.hypot(port["port_point"][0] - port_gt[0], port["port_point"][1] - port_gt[1]))
            self.assertLess(err, 22.0, f"{slot_name} nhận diện nhầm vị trí cổng sạc (err={err:.1f}px, got={port['port_point']}, gt={port_gt.tolist()}, band={port['band']})")
            expected_band = "TAIL_BOTTOM" if tail_sign > 0 else "TAIL_TOP"
            self.assertEqual(port["band"], expected_band, f"{slot_name} phải chọn đúng phía đuôi {expected_band}, nhận được {port['band']}")

    def test_28_stationary_port_anchor_and_gun_detected_when_wire_crosses_car(self):
        """Kiểm tra: (1) Khi dây xanh vắt ngang che khuất cổng sạc đuôi xe, [CONG SAC] vẫn neo chặt ở đuôi xe (không nhảy lên kính lái),
        (2) Dây xanh vắt qua xe + ĐẦU SÚNG SẠC ĐEN treo rời bên hông xe vẫn được bắt chuẩn là IN_SLOT_UNPLUGGED (không mất dây, không báo đã cắm giả),
        (3) Khi xe rời đi và xe mới đỗ lùi vào -> neo cổng sạc tự reset để nhận diện đúng phía đuôi mới."""
        cable_det = EVCableDetector()
        ev_cfg_path = os.path.join(BASE_DIR, "config", "ev_chargers_config.json")
        with open(ev_cfg_path, "r", encoding="utf-8") as f:
            evs_dict = {k: v["points"] for k, v in json.load(f).items()}

        def _build_base_slot4(tail_sign: float = +1.0):
            frm = np.full((1080, 1920, 3), (148, 202, 214), dtype=np.uint8)
            for pts in self.slots_dict.values():
                cv2.polylines(frm, [np.array(pts, dtype=np.int32)], True, (75, 75, 75), 3)
            for ev_pts in evs_dict.values():
                cv2.polylines(frm, [np.array(ev_pts, dtype=np.int32)], True, (170, 155, 75), 4)
            pts = np.array(order_quad_corners(self.slots_dict["Slot 4"]), dtype=np.float32)
            mt, mb = (pts[0] + pts[3]) * 0.5, (pts[1] + pts[2]) * 0.5
            v = mb - mt
            vn = v / (np.linalg.norm(v) + 1e-6)
            np_dir = np.array([-vn[1], vn[0]])
            if np_dir[0] < 0:
                np_dir = -np_dir
            slot_ang = np.degrees(np.arctan2(v[1], v[0]))
            ctr = mt + 0.50 * np.linalg.norm(v) * vn
            # Thân xe bạc + phản chiếu đèn LED lạnh ánh xanh rộng trên thân xe (không tạo vạch ngang xanh giả cắt ngang kính)
            car_box = cv2.boxPoints(((float(ctr[0]), float(ctr[1])), (96.0, 188.0), float(slot_ang - 90.0))).astype(np.int32)
            cv2.fillPoly(frm, [car_box], (152, 150, 154))
            led_box = cv2.boxPoints(((float(ctr[0]), float(ctr[1])), (80.0, 160.0), float(slot_ang - 90.0))).astype(np.int32)
            cv2.fillPoly(frm, [led_box], (182, 164, 134))
            # Kính lái trước & kính hậu tối
            fw_c = ctr - (38.0 * tail_sign) * vn
            rw_c = ctr + (14.0 * tail_sign) * vn
            cv2.fillPoly(frm, [cv2.boxPoints(((float(fw_c[0]), float(fw_c[1])), (64.0, 32.0), float(slot_ang - 90.0))).astype(np.int32)], (28, 28, 32))
            cv2.fillPoly(frm, [cv2.boxPoints(((float(rw_c[0]), float(rw_c[1])), (54.0, 30.0), float(slot_ang - 90.0))).astype(np.int32)], (26, 26, 30))
            # Cổng sạc DuPont đen mảnh sát đuôi xe
            port_gt = ctr + (48.0 * tail_sign) * vn
            cv2.line(
                frm,
                tuple(np.round(port_gt - 24.0 * np_dir).astype(int)),
                tuple(np.round(port_gt + 24.0 * np_dir).astype(int)),
                (20, 20, 24), 10, cv2.LINE_AA
            )
            return frm, ctr, vn, np_dir, port_gt

        # Bước 1: Xe bạc đỗ tiến gọn trong Slot 4, CHƯA có dây -> nhận diện & neo sạch CỔNG SẠC ở đuôi dưới (TAIL_BOTTOM)
        frame_clean, ctr, vn, np_dir, port_gt = _build_base_slot4(tail_sign=+1.0)
        c1 = cable_det.detect_cables(frame_clean, self.slots_dict, evs_dict)
        o1 = self.detector.detect_slots_occupancy(frame_clean, self.slots_dict, cable_mask=c1["exclusion_mask"])
        self.assertEqual(o1["Slot 4"]["alignment"], "ALIGNED")
        v1 = cable_det.verify_car_connections(c1, o1, frame=frame_clean)
        p1 = next((pm for pm in v1["port_markers"] if pm["slot"] == "Slot 4"), None)
        self.assertIsNotNone(p1, "Phải nhận diện được cổng sạc khi chưa có dây")
        self.assertLess(float(np.hypot(p1["port_point"][0] - port_gt[0], p1["port_point"][1] - port_gt[1])), 24.0)

        # Bước 2: Kéo dây sạc xanh cô-ban từ Trụ EV 2 vắt ngang CHE KHUẤT hoàn toàn cổng sạc đuôi xe + thân xe,
        #         và thả ĐẦU SÚNG SẠC ĐEN (DuPont) treo rời bên sườn trái xe trong Slot 4!
        frame_cross = frame_clean.copy()
        ev2_pts = np.array(evs_dict["Trụ sạc EV 2"], dtype=np.float32)
        ev2_top = np.mean(ev2_pts[:2], axis=0)
        # Che khuất cổng sạc đuôi xe bằng mảng sáng/bóng phản chiếu trước khi vẽ dây xanh vắt qua (khiến ảnh đơn lẻ dễ nhảy lên kính lái!)
        cv2.line(
            frame_cross,
            tuple(np.round(port_gt - 24.0 * np_dir).astype(int)),
            tuple(np.round(port_gt + 24.0 * np_dir).astype(int)),
            (150, 148, 146), 12, cv2.LINE_AA
        )
        # Vẽ dây xanh cô-ban từ góc trên-phải Trụ EV 2 (ev2_pts[3] = TR) chạy dọc mép phải qua đuôi xe rồi vòng qua mũi xe sang sườn trái!
        ev2_start = ev2_pts[3]
        wire_tip_left = ctr - 66.0 * np_dir - 18.0 * vn
        gun_tip_left = wire_tip_left - 22.0 * np_dir + 34.0 * vn
        gun_mid_gt = 0.5 * (wire_tip_left + gun_tip_left)
        w_curve = np.array([
            [int(ev2_start[0]), int(ev2_start[1]) - 4],
            [int(port_gt[0]) + 46, int(port_gt[1])],
            [int(ctr[0]) + 62, int(ctr[1]) - 30],
            [int(ctr[0]) + 15, int(ctr[1]) - 115],
            [int(ctr[0]) - 62, int(ctr[1]) - 95],
            [int(wire_tip_left[0]), int(wire_tip_left[1])],
        ], dtype=np.int32)
        cv2.polylines(frame_cross, [w_curve], False, (225, 72, 12), 7, cv2.LINE_AA)
        # Vẽ đầu súng sạc nhựa đen (DuPont) treo chéo bên trái xe + chân kim bạc sáng ở đầu mút
        cv2.line(
            frame_cross,
            tuple(np.round(wire_tip_left).astype(int)),
            tuple(np.round(gun_tip_left).astype(int)),
            (24, 24, 26), 11, cv2.LINE_AA
        )
        cv2.line(
            frame_cross,
            tuple(np.round(gun_tip_left).astype(int)),
            tuple(np.round(gun_tip_left - 8.0 * np_dir + 12.0 * vn).astype(int)),
            (175, 180, 185), 3, cv2.LINE_AA
        )

        c2 = cable_det.detect_cables(frame_cross, self.slots_dict, evs_dict)
        o2 = self.detector.detect_slots_occupancy(frame_cross, self.slots_dict, cable_mask=c2["exclusion_mask"])
        self.assertEqual(o2["Slot 4"]["alignment"], "ALIGNED", "Dây sạc vắt qua thân xe không được làm xe báo lệch vạch")
        v2 = cable_det.verify_car_connections(c2, o2, frame=frame_cross)

        # (2a) Cổng sạc PHẢI giữ nguyên vị trí neo ở đuôi dưới (không nhảy lên kính lái trước!)
        p2 = next((pm for pm in v2["port_markers"] if pm["slot"] == "Slot 4"), None)
        self.assertIsNotNone(p2, "Khi dây sạc che khuất đuôi xe vẫn phải giữ [CONG SAC] đã neo")
        err_port = float(np.hypot(p2["port_point"][0] - port_gt[0], p2["port_point"][1] - port_gt[1]))
        self.assertLess(err_port, 24.0, f"Cổng sạc bị nhảy sai khi bị dây che khuất! got={p2['port_point']} gt={port_gt.tolist()}")

        # (2b) Súng sạc đen treo bên trái xe PHẢI được nhận diện là IN_SLOT_UNPLUGGED (không mất dây, không báo CONNECTED giả!)
        sc4 = v2["slot_cables"]["Slot 4"]
        self.assertEqual(sc4["state"], "IN_SLOT_UNPLUGGED", f"Súng sạc treo rời trong ô phải báo IN_SLOT_UNPLUGGED! got={sc4}")
        self.assertFalse(sc4["connected"])
        mk4 = next((m for m in v2["plug_markers"] if m.get("slot") == "Slot 4"), None)
        self.assertIsNotNone(mk4, "Phải xuất marker [SUNG SAC] cho đầu súng sạc đen trong Slot 4")
        self.assertTrue(mk4.get("has_black_gun", False), "Phải nhận diện được vỏ nhựa đen của súng sạc")
        err_gun = float(np.hypot(mk4["plug_point"][0] - gun_mid_gt[0], mk4["plug_point"][1] - gun_mid_gt[1]))
        self.assertLess(err_gun, 38.0, f"Tọa độ súng sạc lệch khỏi đầu súng đen thật! got={mk4['plug_point']} gt={gun_mid_gt.tolist()}")

        # Bước 3: Xe rời ô (occupied=False) -> neo cũ phải tự xóa; xe mới đỗ LÙI vào -> nhận diện đúng cổng sạc ở đuôi TRÊN (TAIL_TOP)
        empty_occ = {k: {"occupied": False, "alignment": "NONE", "contour": None} for k in self.slots_dict}
        cable_det.verify_car_connections(c1, empty_occ, frame=frame_clean)
        frame_rev, _, _, _, port_gt_top = _build_base_slot4(tail_sign=-1.0)
        c3 = cable_det.detect_cables(frame_rev, self.slots_dict, evs_dict)
        o3 = self.detector.detect_slots_occupancy(frame_rev, self.slots_dict, cable_mask=c3["exclusion_mask"])
        v3 = cable_det.verify_car_connections(c3, o3, frame=frame_rev)
        p3 = next((pm for pm in v3["port_markers"] if pm["slot"] == "Slot 4"), None)
        self.assertIsNotNone(p3)
        self.assertLess(
            float(np.hypot(p3["port_point"][0] - port_gt_top[0], p3["port_point"][1] - port_gt_top[1])),
            24.0,
            f"Sau khi xe rời đi và xe mới đỗ lùi vào phải reset neo và nhận diện đúng đuôi trên! got={p3['port_point']} gt={port_gt_top.tolist()}"
        )

    def test_29_car_hood_blue_glare_never_creates_ghost_gun_marker(self):
        """Kiểm tra: Phản chiếu xanh ở mũi xe/tai xe (kể cả khi mũi xe nhô nhẹ lên mép trên ô) TUYỆT ĐỐI không tạo khung vàng [SUNG SAC] giả,
        và khi có dây sạc thật từ trụ EV đi vào ô thì chỉ hiển thị ĐÚNG 1 khung vàng trên đầu súng sạc thật!"""
        cable_det = EVCableDetector()
        ev_cfg_path = os.path.join(BASE_DIR, "config", "ev_chargers_config.json")
        with open(ev_cfg_path, "r", encoding="utf-8") as f:
            evs_dict = {k: v["points"] for k, v in json.load(f).items()}

        frm = np.full((1080, 1920, 3), (148, 202, 214), dtype=np.uint8)
        for pts in self.slots_dict.values():
            cv2.polylines(frm, [np.array(pts, dtype=np.int32)], True, (75, 75, 75), 3)
        for ev_pts in evs_dict.values():
            cv2.polylines(frm, [np.array(ev_pts, dtype=np.int32)], True, (170, 155, 75), 4)

        pts = np.array(order_quad_corners(self.slots_dict["Slot 4"]), dtype=np.float32)
        mt, mb = (pts[0] + pts[3]) * 0.5, (pts[1] + pts[2]) * 0.5
        v = mb - mt
        vn = v / (np.linalg.norm(v) + 1e-6)
        np_dir = np.array([-vn[1], vn[0]])
        if np_dir[0] < 0:
            np_dir = -np_dir
        slot_ang = np.degrees(np.arctan2(v[1], v[0]))
        # Xe đỗ sát mép trên (nhô nhẹ 12px đúng phối cảnh thực tế)
        top_pt = mt - 12.0 * vn
        ctr = top_pt + 92.0 * vn
        car_box = cv2.boxPoints(((float(ctr[0]), float(ctr[1])), (94.0, 184.0), float(slot_ang - 90.0))).astype(np.int32)
        cv2.fillPoly(frm, [car_box], (152, 150, 154))
        # Vẽ cổng sạc đen phía đuôi dưới
        port_gt = ctr + 48.0 * vn
        cv2.line(frm, tuple(np.round(port_gt - 24.0 * np_dir).astype(int)), tuple(np.round(port_gt + 24.0 * np_dir).astype(int)), (20, 20, 24), 10, cv2.LINE_AA)
        # Vẽ vệt phản chiếu đèn LED xanh sắc nét dọc mũi xe & tai xe trước-trái (vượt qua mép trên ô -> outside_slot_px >= 20!)
        glare_pts = np.array([
            [int((top_pt - 26.0 * np_dir - 2.0 * vn)[0]), int((top_pt - 26.0 * np_dir - 2.0 * vn)[1])],
            [int((top_pt + 16.0 * np_dir - 2.0 * vn)[0]), int((top_pt + 16.0 * np_dir - 2.0 * vn)[1])],
            [int((top_pt - 34.0 * np_dir + 58.0 * vn)[0]), int((top_pt - 34.0 * np_dir + 58.0 * vn)[1])],
        ], dtype=np.int32)
        cv2.polylines(frm, [glare_pts], False, (220, 82, 18), 8, cv2.LINE_AA)

        # 1) Khi CHƯA có dây sạc thật: phản chiếu xanh trên mũi xe PHẢI bị loại bỏ hoàn toàn!
        c0 = cable_det.detect_cables(frm, self.slots_dict, evs_dict)
        o0 = self.detector.detect_slots_occupancy(frm, self.slots_dict, cable_mask=c0["exclusion_mask"])
        o0_al = {k: (dict(val, occupied=True, alignment="ALIGNED") if k == "Slot 4" else val) for k, val in o0.items()}
        v0 = cable_det.verify_car_connections(c0, o0_al, frame=frm)
        self.assertEqual(v0["slot_cables"]["Slot 4"]["state"], "NONE", f"Phản chiếu mũi xe không được báo có dây! got={v0['slot_cables']['Slot 4']}")
        self.assertEqual(len(v0["plug_markers"]), 0, f"Không được vẽ khung vàng [SUNG SAC] giả lên mũi xe! got={v0['plug_markers']}")

        # 2) Khi đưa dây sạc thật + đầu súng đen từ Trụ EV 2 vào góc dưới-trái Slot 4:
        #    CHỈ được xuất ĐÚNG 1 khung vàng ở đầu súng sạc thật dưới-trái, KHÔNG có khung vàng thứ 2 ở mũi xe!
        frm_wire = frm.copy()
        ev2_tl = np.array(evs_dict["Trụ sạc EV 2"], dtype=np.float32)[0]
        gun_base = mb - 62.0 * np_dir - 35.0 * vn
        gun_tip = gun_base - 24.0 * vn
        w_real = np.array([
            [int(ev2_tl[0]) + 45, int(ev2_tl[1]) - 4],
            [int(gun_base[0]) + 10, int(gun_base[1]) + 45],
            [int(gun_base[0]), int(gun_base[1])],
        ], dtype=np.int32)
        cv2.polylines(frm_wire, [w_real], False, (225, 78, 16), 7, cv2.LINE_AA)
        cv2.line(frm_wire, tuple(np.round(gun_base).astype(int)), tuple(np.round(gun_tip).astype(int)), (22, 22, 24), 10, cv2.LINE_AA)

        c1 = cable_det.detect_cables(frm_wire, self.slots_dict, evs_dict)
        o1 = self.detector.detect_slots_occupancy(frm_wire, self.slots_dict, cable_mask=c1["exclusion_mask"])
        o1_al = {k: (dict(val, occupied=True, alignment="ALIGNED") if k == "Slot 4" else val) for k, val in o1.items()}
        v1 = cable_det.verify_car_connections(c1, o1_al, frame=frm_wire)
        s4_mks = [m for m in v1["plug_markers"] if m.get("slot") == "Slot 4"]
        self.assertEqual(len(s4_mks), 1, f"Slot 4 chỉ được có ĐÚNG 1 marker súng sạc! got={s4_mks}")
        err_real = float(np.hypot(s4_mks[0]["plug_point"][0] - gun_tip[0], s4_mks[0]["plug_point"][1] - gun_tip[1]))
        self.assertLess(err_real, 45.0, f"Marker phải bám vào đúng đầu súng sạc thật dưới-trái! got={s4_mks[0]['plug_point']} gt={gun_tip.tolist()}")

    def test_30_post_connect_stationary_hold_and_short_direct_ev_wire(self):
        """Kiểm tra chống chập chờn trước và sau khi đã cắm:
        (1) Dây cắm thẳng ngắn từ Trụ EV 2 vào mép trái cổng sạc đuôi xe (span ~ 35..42px) vẫn chốt chuẩn CONNECTED,
        (2) Sau khi đã chốt CONNECTED và dây đứng yên tại vị trí cắm: nhiễu chói sáng raw_pin_visible=True, tụt ai_prob hoặc rung ±10px
            tuyệt đối KHÔNG được làm chập chờn rớt khỏi CONNECTED; chỉ rớt khi thực sự rút súng ra xa hoặc rời ô."""
        stab = SlotStateStabilizer()
        t = 800.0

        def _mk_frame(c_state, pt, pin_vis=False, prob=0.85, touches=True, in_slot=True, m_ratio=0.01):
            return (
                {
                    "Slot 4": {
                        "occupied": True, "alignment": "ALIGNED", "confidence": 0.98,
                        "ang_dev": 6.0, "min_boundary_dist": 10.0, "min_tol_margin": 22.0,
                        "cable_state": c_state, "cable_connected": (c_state == "CONNECTED"),
                        "cable_charger": "Trụ sạc EV 2" if c_state == "CONNECTED" else None,
                        "cable_confidence": 0.91 if c_state == "CONNECTED" else 0.0,
                        "cable_ai_prob": prob,
                        "cable_in_slot": in_slot,
                        "cable_touches_car": touches,
                        "cable_plug_point": pt,
                        "cable_pin_visible": pin_vis,
                        "cable_pin_disappeared": not pin_vis,
                    }
                },
                {"Slot 4": m_ratio},
            )

        # 1) Bắt đầu đưa dây vào ô (IN_SLOT_UNPLUGGED) rồi cắm cố định với rung lượng tử hóa nhỏ ±9px ở 1080p -> PHẢI chốt mượt sang CONNECTED!
        r0, m0 = _mk_frame("IN_SLOT_UNPLUGGED", [1660, 860], pin_vis=True, prob=0.10, touches=False)
        out = stab.update(r0, motion_ratios=m0, now=t)
        self.assertEqual(out["Slot 4"]["cable_state"], "IN_SLOT_UNPLUGGED")

        jitter_pts = [[1674, 855], [1682, 853], [1675, 858], [1680, 854], [1673, 856], [1678, 855], [1674, 855]]
        for pt in jitter_pts:
            t += 0.12
            rf, mf = _mk_frame("CONNECTED", pt, pin_vis=False, prob=0.85, touches=True)
            out = stab.update(rf, motion_ratios=mf, now=t)
        self.assertEqual(out["Slot 4"]["cable_state"], "CONNECTED", "Rung nhỏ ±9px khi dây đã cắm cố định vẫn phải chốt mượt CONNECTED")

        # 2) Sau khi đã chốt CONNECTED: dây vẫn đứng yên tại vị trí cắm nhưng camera bị chói sáng làm raw rớt IN_SLOT_UNPLUGGED + pin_visible=True + ai_prob=0.01
        #    trong 15 frame liên tiếp -> PHẢI GIỮ CỨNG CONNECTED, KHÔNG CHẬP CHỜN!
        for i in range(15):
            t += 0.12
            pt_j = [1674 + (i % 3) * 4, 855 - (i % 2) * 5]
            rf, mf = _mk_frame("IN_SLOT_UNPLUGGED", pt_j, pin_vis=True, prob=0.01, touches=True, in_slot=True, m_ratio=0.01)
            out = stab.update(rf, motion_ratios=mf, now=t)
            self.assertEqual(
                out["Slot 4"]["cable_state"], "CONNECTED",
                f"Frame {i}: Dây đã cắm và đứng yên tại chỗ không được chập chờn rớt khỏi CONNECTED!"
            )
            self.assertEqual(out["Slot 4"]["cable_charger"], "Trụ sạc EV 2")

        # 3) Rút thật sự súng sạc ra xa khỏi cổng (> 60px, không chạm xe) -> PHẢI chuyển chuẩn sang IN_SLOT_UNPLUGGED!
        for _ in range(7):
            t += 0.12
            rf, mf = _mk_frame("IN_SLOT_UNPLUGGED", [1580, 910], pin_vis=True, prob=0.05, touches=False, in_slot=True, m_ratio=0.01)
            out = stab.update(rf, motion_ratios=mf, now=t)
        self.assertEqual(out["Slot 4"]["cable_state"], "IN_SLOT_UNPLUGGED", "Khi thực sự rút súng sạc ra xa khỏi xe phải thoát khỏi CONNECTED")

    def test_31_green_formex_ev_pillars_immune_to_hcsr04_blue_pcb(self):
        """Kiểm tra: Sa bàn Formex mới (2 trụ EV 3D viền xanh lá chữ EV đen + 4 mạch HC-SR04 xanh dương) bắt chuẩn đúng 2 trụ EV"""
        frame = np.full((1080, 1920, 3), (202, 204, 205), dtype=np.uint8)
        slots = {
            "Slot 1": [[380, 330], [305, 610], [565, 620], [615, 335]],
            "Slot 2": [[680, 335], [645, 625], [945, 635], [955, 345]],
            "Slot 3": [[1030, 355], [1035, 645], [1310, 655], [1295, 365]],
            "Slot 4": [[1350, 380], [1390, 665], [1640, 675], [1585, 395]],
        }
        # Vẽ 4 bo mạch siêu âm HC-SR04 màu xanh dương đậm (cạm bẫy gây bắt nhầm trước đây!)
        for (hx, hy) in [(660, 740), (1410, 745)]:
            cv2.rectangle(frame, (hx, hy), (hx + 230, hy + 58), (115, 72, 24), -1)
            cv2.rectangle(frame, (hx, hy), (hx + 230, hy + 58), (155, 105, 45), 4)

        # Vẽ 2 mặt trụ Formex 3D viền xanh lá pastel + nền trắng chữ EV đen
        ev1_gt = np.array([[345, 740], [320, 915], [625, 955], [650, 770]], dtype=np.int32)
        ev2_gt = np.array([[1365, 810], [1380, 990], [1655, 970], [1635, 800]], dtype=np.int32)
        for poly in (ev1_gt, ev2_gt):
            cv2.fillPoly(frame, [poly], (218, 222, 220))
            cv2.polylines(frame, [poly], True, (152, 195, 155), 14, cv2.LINE_AA)
            cx, cy = int(np.mean(poly[:, 0])), int(np.mean(poly[:, 1]))
            cv2.putText(frame, "EV", (cx - 58, cy + 26), cv2.FONT_HERSHEY_SIMPLEX, 2.8, (70, 72, 74), 10, cv2.LINE_AA)

        evs = auto_detect_ev_chargers(frame, slots)
        self.assertIn("Trụ sạc EV 1", evs)
        self.assertIn("Trụ sạc EV 2", evs)
        for name, gt_poly in [("Trụ sạc EV 1", ev1_gt), ("Trụ sạc EV 2", ev2_gt)]:
            det = np.array(order_quad_corners(evs[name]), dtype=np.float32)
            gt = np.array(order_quad_corners(gt_poly), dtype=np.float32)
            center_err = float(np.linalg.norm(np.mean(det, axis=0) - np.mean(gt, axis=0)))
            self.assertLess(center_err, 18.0, f"{name} bị lệch tâm {center_err:.1f}px (nghi bắt nhầm mạch HC-SR04): {evs[name]}")

    def test_32_ev_text_first_color_agnostic_red_black_yellow_borders(self):
        """Kiểm tra: Nhận diện bằng chữ 'EV' trước rồi lần ra đường bao hoạt động chuẩn với MỌI màu viền (Đỏ, Đen, Vàng — không cần màu xanh!)"""
        slots = {
            "Slot 1": [[380, 330], [305, 610], [565, 620], [615, 335]],
            "Slot 2": [[680, 335], [645, 625], [945, 635], [955, 345]],
            "Slot 3": [[1030, 355], [1035, 645], [1310, 655], [1295, 365]],
            "Slot 4": [[1350, 380], [1390, 665], [1640, 675], [1585, 395]],
        }
        ev1_gt = np.array([[345, 740], [320, 915], [625, 955], [650, 770]], dtype=np.int32)
        ev2_gt = np.array([[1365, 810], [1380, 990], [1655, 970], [1635, 800]], dtype=np.int32)

        for color_name, border_bgr in [("RED", (70, 75, 210)), ("BLACK", (45, 45, 45)), ("YELLOW", (65, 195, 215))]:
            frame = np.full((1080, 1920, 3), (200, 202, 204), dtype=np.uint8)
            # Cạm bẫy 2 bo mạch HC-SR04 màu xanh dương
            for (hx, hy) in [(660, 740), (1410, 745)]:
                cv2.rectangle(frame, (hx, hy), (hx + 230, hy + 58), (115, 72, 24), -1)
            for poly in (ev1_gt, ev2_gt):
                cv2.fillPoly(frame, [poly], (222, 224, 226))
                cv2.polylines(frame, [poly], True, border_bgr, 14, cv2.LINE_AA)
                cx, cy = int(np.mean(poly[:, 0])), int(np.mean(poly[:, 1]))
                cv2.putText(frame, "EV", (cx - 58, cy + 26), cv2.FONT_HERSHEY_SIMPLEX, 2.8, (60, 62, 65), 10, cv2.LINE_AA)

            evs = auto_detect_ev_chargers(frame, slots)
            for name, gt_poly in [("Trụ sạc EV 1", ev1_gt), ("Trụ sạc EV 2", ev2_gt)]:
                self.assertIn(name, evs, f"[{color_name}] Thiếu {name}")
                det = np.array(order_quad_corners(evs[name]), dtype=np.float32)
                gt = np.array(order_quad_corners(gt_poly), dtype=np.float32)
                center_err = float(np.linalg.norm(np.mean(det, axis=0) - np.mean(gt, axis=0)))
                self.assertLess(center_err, 18.0, f"[{color_name}] {name} lệch tâm {center_err:.1f}px: {evs[name]}")

    def test_33_formex_outer_border_enclosure(self):
        """Kiểm tra: Trên sa bàn Formex viền nổi kép, tự động lấy ĐƯỜNG BAO NGOÀI rộng rãi (không chồng lấn, 0 báo xe giả)"""
        formex_path = os.path.join(BASE_DIR, "output", "benchmark_data", "formex_empty_1080p.jpg")
        if not os.path.exists(formex_path):
            self.skipTest("Không có ảnh benchmark formex_empty_1080p.jpg")
        img = cv2.imread(formex_path)
        self.assertIsNotNone(img)
        slots = auto_detect_parking_slots(img, allow_fallback=False)
        self.assertEqual(len(slots), 4, "Phải nhận diện đủ 4 ô trên sa bàn Formex")

        # Kiểm tra chiều rộng các ô đã mở rộng ra đường bao ngoài (lớn hơn lòng trong ~25-32px)
        names = ["Slot 1", "Slot 2", "Slot 3", "Slot 4"]
        widths = []
        for n in names:
            p = np.asarray(slots[n], dtype=np.float32)
            w_avg = 0.5 * (float(np.linalg.norm(p[3] - p[0])) + float(np.linalg.norm(p[2] - p[1])))
            widths.append(w_avg)
            self.assertGreater(w_avg, 240.0, f"{n} chưa mở rộng ra đường bao ngoài (width={w_avg:.1f}px)")
        self.assertGreater(sum(widths), 1070.0, f"Tổng bề rộng 4 ô phải đạt đường bao ngoài (>1070px), got={sum(widths):.1f}px")

        # Đảm bảo giữa 2 ô kế tiếp vẫn còn khe trống rõ ràng (không chạm/chồng lấn nhau)
        for i in range(3):
            a = np.asarray(slots[names[i]], dtype=np.float32)
            b = np.asarray(slots[names[i + 1]], dtype=np.float32)
            gap = min(float(b[0][0] - a[3][0]), float(b[1][0] - a[2][0]))
            self.assertGreater(gap, 35.0, f"Khe trống {names[i]}->{names[i+1]} bị quá hẹp ({gap:.1f}px)")

        # Đảm bảo 4 ô trống trên Formex vẫn báo trống 100% khi bao gồm thanh viền Formex bên trong
        res = self.detector.detect_slots_occupancy(img, slots)
        for s_name, s_res in res.items():
            self.assertFalse(s_res["occupied"], f"Formex trống {s_name} không được báo có xe giả khi mở rộng viền ngoài!")

    @staticmethod
    def _poly_iou(p1, p2, h=1080, w=1920):
        m1 = np.zeros((h, w), dtype=np.uint8)
        m2 = np.zeros((h, w), dtype=np.uint8)
        cv2.fillPoly(m1, [np.asarray(p1, dtype=np.int32)], 1)
        cv2.fillPoly(m2, [np.asarray(p2, dtype=np.int32)], 1)
        inter = int(np.count_nonzero(m1 & m2))
        union = int(np.count_nonzero(m1 | m2))
        return inter / float(union) if union > 0 else 0.0

    @staticmethod
    def _rotate_scene(img, pts_dict, angle_deg, scale=0.78):
        h, w = img.shape[:2]
        M = cv2.getRotationMatrix2D((w * 0.5, h * 0.5), angle_deg, scale)
        rot = cv2.warpAffine(img, M, (w, h), borderValue=(70, 95, 130))
        out = {}
        for k, pts in pts_dict.items():
            arr = np.asarray(pts, dtype=np.float32)
            hom = np.hstack([arr, np.ones((len(arr), 1), dtype=np.float32)])
            out[k] = (hom @ M.T).tolist()
        return rot, out

    def test_34_ev_chargers_360_degree_rotation_invariance(self):
        """Kiểm tra: Nhận diện 2 trụ sạc EV bất biến MỌI GÓC XOAY (0°..330°) trên cả sa bàn Formex và giấy vẽ tay"""
        formex_path = os.path.join(BASE_DIR, "output", "benchmark_data", "formex_empty_1080p.jpg")
        gt_path = os.path.join(BASE_DIR, "output", "benchmark_data", "ground_truth_formex.json")
        if not (os.path.exists(formex_path) and os.path.exists(gt_path)):
            self.skipTest("Không có dữ liệu benchmark Formex")

        img_f = cv2.imread(formex_path)
        with open(gt_path, "r", encoding="utf-8") as f:
            gt = json.load(f)

        for ang in (0, 30, 60, 90, 120, 150, 180, 210, 240, 270, 300, 330):
            sc = 1.0 if ang == 0 else (0.58 if ang in (60, 90, 120, 240, 270, 300) else 0.78)
            rot, gt_ev_rot = self._rotate_scene(img_f, gt["empty_ev_chargers"], ang, scale=sc)
            _, gt_sl_rot = self._rotate_scene(img_f, gt["empty_slots"], ang, scale=sc)
            evs = auto_detect_ev_chargers(rot, gt_sl_rot, allow_fallback=False)
            for name in ("Trụ sạc EV 1", "Trụ sạc EV 2"):
                self.assertIn(name, evs, f"[Formex ang={ang}°] Thiếu {name}")
                iou = self._poly_iou(evs[name], gt_ev_rot[name])
                self.assertGreaterEqual(iou, 0.78, f"[Formex ang={ang}°] {name} IoU quá thấp: {iou:.3f}")

    def test_35_ev_chargers_standalone_multi_angle_and_no_fallback_poisoning(self):
        """Kiểm tra: Nhận diện EV độc lập (không cần slots_dict) ở mọi góc xoay & allow_fallback=False không trả tọa độ giả"""
        blank = np.full((1080, 1920, 3), 220, dtype=np.uint8)
        empty_evs = auto_detect_ev_chargers(blank, self.slots_dict, allow_fallback=False)
        self.assertEqual(empty_evs, {}, "Khi không có trụ EV và allow_fallback=False phải trả về dict rỗng")

        formex_path = os.path.join(BASE_DIR, "output", "benchmark_data", "formex_empty_1080p.jpg")
        gt_path = os.path.join(BASE_DIR, "output", "benchmark_data", "ground_truth_formex.json")
        if not (os.path.exists(formex_path) and os.path.exists(gt_path)):
            self.skipTest("Không có dữ liệu benchmark Formex")

        img_f = cv2.imread(formex_path)
        with open(gt_path, "r", encoding="utf-8") as f:
            gt = json.load(f)

        for ang, sc in ((0, 1.0), (45, 0.72), (90, 0.58), (180, 0.72), (270, 0.58)):
            rot, gt_ev_rot = self._rotate_scene(img_f, gt["empty_ev_chargers"], ang, scale=sc)
            evs = auto_detect_ev_chargers(rot, None, allow_fallback=False)
            for name in ("Trụ sạc EV 1", "Trụ sạc EV 2"):
                self.assertIn(name, evs, f"[Standalone ang={ang}°] Thiếu {name}")
                iou = self._poly_iou(evs[name], gt_ev_rot[name])
                self.assertGreaterEqual(iou, 0.85, f"[Standalone ang={ang}°] {name} IoU quá thấp: {iou:.3f}")

    def test_36_ev_chargers_real_paper_shadow_and_lowlight_perspective(self):
        """Kiểm tra: Ảnh giấy vẽ tay bóng đổ thực tế (chữ E nét dày) + Formex thiếu sáng 0.55x + phối cảnh nghiêng"""
        paper_path = os.path.join(BASE_DIR, "snapshots", "camera_current_fresh_now.jpg")
        if os.path.exists(paper_path):
            img_p = cv2.imread(paper_path)
            slots_p = auto_detect_parking_slots(img_p, allow_fallback=False)
            self.assertEqual(len(slots_p), 4)
            evs_p = auto_detect_ev_chargers(img_p, slots_p, allow_fallback=False)
            self.assertIn("Trụ sạc EV 1", evs_p, "Ảnh giấy thực tế phải bắt được Trụ sạc EV 1 không cần fallback")
            self.assertIn("Trụ sạc EV 2", evs_p, "Ảnh giấy thực tế phải bắt được Trụ sạc EV 2 không cần fallback")
            # Trụ EV thật trên camera_current_fresh_now.jpg nằm ở vùng y ~ 885..1015 (không phải fallback cũ y ~ 780..890!)
            ev1_cy = float(np.mean([p[1] for p in evs_p["Trụ sạc EV 1"]]))
            ev2_cy = float(np.mean([p[1] for p in evs_p["Trụ sạc EV 2"]]))
            self.assertGreater(ev1_cy, 940.0, f"EV 1 giấy vẽ tay bị lệch vị trí (cy={ev1_cy:.1f})")
            self.assertGreater(ev2_cy, 900.0, f"EV 2 giấy vẽ tay bị lệch vị trí (cy={ev2_cy:.1f})")

            # Xoay 90° và 180° ngay trên ảnh giấy vẽ tay bóng đổ
            for ang, sc in ((90, 0.58), (180, 0.78), (270, 0.58)):
                rot, gt_ev_rot = self._rotate_scene(img_p, evs_p, ang, scale=sc)
                _, gt_sl_rot = self._rotate_scene(img_p, slots_p, ang, scale=sc)
                evs_r = auto_detect_ev_chargers(rot, gt_sl_rot, allow_fallback=False)
                for name in ("Trụ sạc EV 1", "Trụ sạc EV 2"):
                    self.assertIn(name, evs_r, f"[Paper ang={ang}°] Thiếu {name}")
                    iou = self._poly_iou(evs_r[name], gt_ev_rot[name])
                    self.assertGreaterEqual(iou, 0.80, f"[Paper ang={ang}°] {name} IoU quá thấp: {iou:.3f}")

        formex_path = os.path.join(BASE_DIR, "output", "benchmark_data", "formex_empty_1080p.jpg")
        gt_path = os.path.join(BASE_DIR, "output", "benchmark_data", "ground_truth_formex.json")
        if os.path.exists(formex_path) and os.path.exists(gt_path):
            img_f = cv2.imread(formex_path)
            with open(gt_path, "r", encoding="utf-8") as f:
                gt = json.load(f)
            low_img = np.clip(img_f * 0.55, 0, 255).astype(np.uint8)
            evs_low = auto_detect_ev_chargers(low_img, gt["empty_slots"], allow_fallback=False)
            for name in ("Trụ sạc EV 1", "Trụ sạc EV 2"):
                self.assertIn(name, evs_low, f"[Lowlight 0.55x] Thiếu {name}")
                self.assertGreaterEqual(self._poly_iou(evs_low[name], gt["empty_ev_chargers"][name]), 0.85)

            h, w = img_f.shape[:2]
            H_p = cv2.getPerspectiveTransform(
                np.float32([[0, 0], [w, 0], [w, h], [0, h]]),
                np.float32([[120, 80], [w - 160, 30], [w - 40, h - 90], [30, h - 20]]),
            )
            img_p_warp = cv2.warpPerspective(img_f, H_p, (w, h), borderValue=(70, 95, 130))
            sl_w = {k: cv2.perspectiveTransform(np.asarray(v, np.float32).reshape(-1, 1, 2), H_p).reshape(-1, 2).tolist() for k, v in gt["empty_slots"].items()}
            ev_w = {k: cv2.perspectiveTransform(np.asarray(v, np.float32).reshape(-1, 1, 2), H_p).reshape(-1, 2).tolist() for k, v in gt["empty_ev_chargers"].items()}
            evs_persp = auto_detect_ev_chargers(img_p_warp, sl_w, allow_fallback=False)
            for name in ("Trụ sạc EV 1", "Trụ sạc EV 2"):
                self.assertIn(name, evs_persp, f"[Perspective] Thiếu {name}")
                self.assertGreaterEqual(self._poly_iou(evs_persp[name], ev_w[name]), 0.85)

    def test_37_real_formex_four_cars_bumper_port_and_plugged_gun_mating(self):
        """Kiểm tra thực tế 4 xe Formex (đặc biệt Slot 3/4 + xe cắm súng sạc vào cản sau):
        - Cả 4 ô đều định vị [CONG SAC] đúng trên cản sau (TAIL_BOTTOM, rel_y >= 0.76), TUYỆT ĐỐI không nhảy lên kính lái!
        - Khi súng sạc cắm khít ngang vào mép trái cổng sạc (không còn khe sáng/lộ kim) -> [CONG SAC] giữ nguyên vị trí cản sau
          và _inspect_metal_pin_and_mating xác nhận pin_disappeared=True, inline_mated=True."""
        from core.cable_detector import _detect_car_charging_port, _inspect_metal_pin_and_mating

        cars_path = os.path.join(BASE_DIR, "output", "benchmark_data", "formex_4cars_1080p.jpg")
        gt_path = os.path.join(BASE_DIR, "output", "benchmark_data", "ground_truth_formex.json")
        if not (os.path.exists(cars_path) and os.path.exists(gt_path)):
            self.skipTest("Thiếu benchmark formex_4cars_1080p.jpg")

        frame = cv2.imread(cars_path)
        with open(gt_path, "r", encoding="utf-8") as f:
            gt = json.load(f)
        cars_slots = gt["cars_slots"]
        car_res = self.detector.detect_slots_occupancy(frame, cars_slots)

        for s_name in sorted(cars_slots.keys()):
            cr = car_res[s_name]
            self.assertTrue(cr.get("occupied", False), f"{s_name} phải có xe")
            cnt = cr.get("full_contour") if cr.get("full_contour") is not None else cr.get("contour")
            self.assertIsNotNone(cnt)
            bx, by, bw, bh = cv2.boundingRect(cnt)
            p_info = _detect_car_charging_port(frame, cnt, 640, 360, slot_pts=cars_slots[s_name])
            self.assertIsNotNone(p_info, f"{s_name} phải tìm được cổng sạc")
            rel_y = (p_info["port_point"][1] - by) / float(max(1, bh))
            self.assertEqual(p_info["band"], "TAIL_BOTTOM", f"{s_name} bị nhảy sai đầu kính lái! got={p_info}")
            self.assertGreaterEqual(rel_y, 0.76, f"{s_name} cổng sạc lệch quá cao khỏi cản sau (rel_y={rel_y:.2f})")

        # Mô phỏng cắm súng sạc đen + dây xanh ngang sát mép trái cổng sạc Slot 2 (giống ảnh thực tế người dùng)
        cnt2 = car_res["Slot 2"].get("full_contour")
        if cnt2 is None:
            cnt2 = car_res["Slot 2"]["contour"]
        bx2, by2, bw2, bh2 = cv2.boundingRect(cnt2)
        p_clean = _detect_car_charging_port(frame, cnt2, 640, 360, slot_pts=cars_slots["Slot 2"])
        self.assertIsNotNone(p_clean)
        px_p, py_p = p_clean["port_point"]
        f_plug = frame.copy()
        plug_pt = [px_p - 68, py_p]
        plug_bbox = [plug_pt[0] - 24, plug_pt[1] - 18, plug_pt[0] + 24, plug_pt[1] + 18]
        # Vẽ đầu súng sạc nhựa đen nối liền khít vào mép trái cổng sạc (không khe hở) + dây xanh dẫn ra
        cv2.line(f_plug, (plug_pt[0] - 18, py_p), (px_p + 12, py_p), (22, 22, 25), 16, cv2.LINE_AA)
        cv2.line(f_plug, (plug_pt[0] - 58, py_p + 45), (plug_pt[0] - 18, py_p), (215, 75, 18), 8, cv2.LINE_AA)

        p_plugged = _detect_car_charging_port(f_plug, cnt2, 640, 360, hint_plug_pt=plug_pt, slot_pts=cars_slots["Slot 2"])
        self.assertIsNotNone(p_plugged)
        self.assertEqual(p_plugged["band"], "TAIL_BOTTOM", "Khi cắm súng sạc, cổng sạc TUYỆT ĐỐI không được nhảy lên kính lái!")
        self.assertGreaterEqual((p_plugged["port_point"][1] - by2) / float(max(1, bh2)), 0.78)
        pin_chk = _inspect_metal_pin_and_mating(
            f_plug, plug_pt, plug_bbox, p_plugged, (bx2, by2, bw2, bh2), port_overlap=False
        )
        self.assertTrue(pin_chk["pin_disappeared"], f"Súng sạc cắm khít nối liền đen phải báo pin_disappeared=True! got={pin_chk}")
        self.assertTrue(pin_chk.get("inline_mated", False), f"Súng sạc cắm ngang thẳng hàng phải báo inline_mated=True! got={pin_chk}")

if __name__ == "__main__":
    print("=" * 80)
    print("           BẮT ĐẦU CHẠY BỘ KIỂM THỬ TỰ ĐỘNG CHO AI VISION MONITOR")
    print("=" * 80)
    unittest.main(verbosity=2)
