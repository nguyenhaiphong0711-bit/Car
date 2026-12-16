/* ============================================================================
 * SEPCS Web App — Back-End Module 2/4: Telemetry, Camera AI & Priority Engine
 * ============================================================================
 * Chịu trách nhiệm:
 * - Chuẩn hóa dữ liệu telemetry cảm biến (nhiệt độ, khí gas, RoR, kết nối)
 * - Phân tích trạng thái Camera AI (độ lệch xe, cắm súng sạc, barie, che ống kính)
 * - Tính toán bảng ưu tiên sự cố P0 -> P5 và danh sách thiết bị cảm biến
 * ============================================================================ */
"use strict";

/* ==================== TELEMETRY & CAMERA PARSERS ==================== */
function getTelemetry() {
  const demoBox = appState.safety?.demo || {};
  const hwBox = appState.safety?.hardware || {};
  const online = demoBox.online !== false;
  const hwOnline = Boolean(hwBox.online);
  const tele =
    hwOnline && !appState.simOverrideActive
      ? hwBox.telemetry
      : demoBox.telemetry || demoBox.local || null;
  const localTele = demoBox.local_instrument || demoBox.local || tele;
  const ctrl = tele?.controller || {};
  const localCtrl = localTele?.controller || ctrl;
  const sens = tele?.sensors || {};

  const hasTempVal =
    sens.temperature !== null &&
    sens.temperature !== undefined &&
    Number.isFinite(Number(sens.temperature));
  // temp_ok=true + temperature=null => đầu đo súng sạc đang ở chế độ ngủ (--°C), KHÔNG phải lỗi!
  const tempOk = sens.temp_ok !== false && (hasTempVal || sens.temperature === null);
  const gasOk =
    sens.gas_ok !== false &&
    sens.gas !== null &&
    sens.gas !== undefined &&
    Number.isFinite(Number(sens.gas));
  const temp = hasTempVal && sens.temp_ok !== false ? Number(sens.temperature) : null;
  const gas = gasOk ? Number(sens.gas) : null;

  const fsmState = appState.pcccAlarm ? "TRIPPED" : ctrl.state || "NORMAL";
  const latched =
    appState.pcccAlarm ||
    Boolean(ctrl.latched) ||
    fsmState === "TRIPPED" ||
    fsmState === "FAULT";
  const safeForReset = appState.pcccAlarm ? false : Boolean(ctrl.safe_for_reset);
  const resetWaitMs = appState.pcccAlarm
    ? 5000
    : Number(ctrl.reset_wait_ms ?? (safeForReset ? 0 : 5000));
  const relayReq =
    !appState.pcccAlarm &&
    Boolean(ctrl.relay_request) &&
    !latched &&
    (fsmState === "NORMAL" || fsmState === "WARNING");
  const fanReq = appState.pcccAlarm || Boolean(ctrl.fan_request);
  const buzzerReq = appState.pcccAlarm || Boolean(ctrl.buzzer_request);
  const isFault = fsmState === "FAULT" || !tempOk || !gasOk;
  const isAlarm = appState.pcccAlarm || fsmState === "TRIPPED" || isFault || latched;
  const isWarn =
    !isAlarm &&
    (fsmState === "WARNING" || (temp !== null && temp >= 40) || (gas !== null && gas >= 40));
  const sampleAgeMs =
    Number(demoBox.sample_age_ms ?? 0) + (online ? 0 : appState.offlineElapsedSec * 1000);

  return {
    online,
    hwOnline,
    temp,
    gas,
    tempOk,
    gasOk,
    fsmState,
    localState: localCtrl.state || fsmState,
    latched,
    safeForReset,
    resetWaitMs,
    relayReq,
    fanReq,
    buzzerReq,
    isFault,
    isAlarm,
    isWarn,
    sampleAgeMs,
  };
}

function getCameraInfo() {
  const raw = appState.cam || {};
  const slots = Array.isArray(raw.slots)
    ? raw.slots
    : Array.isArray(raw.camera?.slots)
      ? raw.camera.slots
      : [1, 1, 0, 0];
  const online =
    typeof raw.cameraFresh === "boolean"
      ? raw.cameraFresh
      : typeof raw.camera?.online === "boolean"
        ? raw.camera.online
        : true;
  const ultrasonicFresh = Boolean(raw.ultrasonicFresh);
  const details = Array.isArray(raw.details) ? raw.details : [];
  const fusion = Array.isArray(raw.fusion) ? raw.fusion : [];
  const busyIds = slots
    .map((v, idx) => (v === 1 ? `A0${idx + 1}` : null))
    .filter(Boolean);
  return { slots, online, ultrasonicFresh, details, fusion, busyIds };
}

function getBayAlignment(slot, camInfo) {
  const occupied = slot.occupancy === "CHARGING" || slot.occupancy === "PARKED";
  if (!occupied) return "NONE";
  if (slot.alignment && slot.alignment !== "NONE") return slot.alignment;
  const detail = camInfo.details[slot.slotNum - 1];
  if (detail && detail.occupied && detail.alignment && detail.alignment !== "NONE") {
    return detail.alignment;
  }
  return "ALIGNED";
}

function getBayCable(slot, camInfo) {
  if (slot.occupancy === "CHARGING") return "CONNECTED";
  if (slot.occupancy === "EMPTY" || slot.occupancy === "RESERVED") return "NONE";
  if (slot.cableState) return slot.cableState;
  const detail = camInfo?.details?.[slot.slotNum - 1];
  if (detail && detail.cableState) return detail.cableState;
  return "NONE";
}

function isBayPlugged(slot, camInfo) {
  if (!slot) return false;
  return getBayCable(slot, camInfo || getCameraInfo()) === "CONNECTED";
}

function hasAnyPluggedBay(camInfo) {
  const slots = appState.parking?.slots || [];
  const cam = camInfo || getCameraInfo();
  return slots.some((s) => isBayPlugged(s, cam));
}

function isTempIdle(tele, camInfo) {
  const info = tele || getTelemetry();
  const cam = camInfo || getCameraInfo();
  const slots = appState.parking?.slots || [];
  const anyMeasuring = slots.some((s) => isBayMeasuringTemp(s, info, cam));
  return (
    (!anyMeasuring || info.temp === null) &&
    info.tempOk &&
    info.online &&
    !info.isAlarm &&
    !info.isWarn &&
    !appState.pcccAlarm
  );
}

const PRIORITY_META = {
  P0: { title: "PCCC Khẩn cấp (Cục bộ)", cls: "is-p0", fallback: "Cắt Relay D22 · Mở Barie thoát hiểm (0°) · Quạt 100% · Còi ON" },
  P1: { title: "Khóa an toàn / Lỗi cảm biến", cls: "is-p1", fallback: "Giữ khóa nguồn chờ 2 bước Reset → Arm hoặc khóa riêng ô lỗi" },
  P2: { title: "Cổng duyệt trước khi sạc", cls: "is-p2", fallback: "Hợp nhất HC-SR04 (≤10cm/3s–30s) + Camera AI (đúng vạch / không bị che)" },
  P3: { title: "Điều tiết nhiệt & khí", cls: "is-p3", fallback: "Cảnh báo P3 · Khóa sàn Quạt D4 tối thiểu 50% / 75%" },
  P4: { title: "Điều khiển thủ công", cls: "is-p4", fallback: "Đang thực thi lệnh từ Web SEPCS / Serial trong giới hạn P0–P3" },
  P5: { title: "Bình thường / Standby", cls: "is-p5", fallback: "Vận hành bình thường · Relay D22 báo sạc ON/OFF, Quạt D4 mặc định 25%" },
};

function isCameraOccluded() {
  if (appState.simOverrideActive) return Boolean(appState.simCamOccluded);
  const camFresh = Boolean(appState.cloud.camPayload) && Date.now() - appState.cloud.camLastMsgAt < 12000;
  return Boolean(appState.hwLink.camOccluded) || Boolean(camFresh && appState.cloud.camPayload?.occluded);
}

function computeEffectivePriority(tele, camInfo) {
  const info = tele || getTelemetry();
  const act = appState.actuators || {};
  const slots = appState.parking?.slots || [];

  if (
    info.hwOnline &&
    !appState.simOverrideActive &&
    /^P[0-5]$/.test(String(appState.hwLink.priorityLevel || ""))
  ) {
    const lvl = String(appState.hwLink.priorityLevel).toUpperCase();
    const meta = PRIORITY_META[lvl] || PRIORITY_META.P5;
    return {
      level: lvl,
      title: meta.title,
      reason: appState.hwLink.priorityReason || meta.fallback,
      cls: meta.cls,
      fromHardware: true,
    };
  }

  const board = getBoardProfile();
  const relayPin = board.pins.relay || "D22";
  const maxRor = slots.reduce((mx, s) => (Number.isFinite(Number(s.ror)) ? Math.max(mx, Number(s.ror)) : mx), 0);
  if (
    appState.pcccAlarm ||
    info.fsmState === "TRIPPED" ||
    (info.tempOk && info.temp !== null && info.temp >= 60) ||
    maxRor >= 0.5 ||
    (info.gasOk && info.gas !== null && info.gas >= 95)
  ) {
    const reason = appState.pcccAlarm
      ? `Báo động PCCC — Ngắt Relay ${relayPin}, cưỡng bức mở Barie 0°, Quạt 100%, Còi ON`
      : info.gasOk && info.gas >= 95
        ? `Khí gas ${Math.round(info.gas)}% (≥95%) — Ngắt khẩn PCCC & mở Barie thoát hiểm 0°`
        : maxRor >= 0.5
          ? `Nhiệt tăng đột ngột RoR ${maxRor.toFixed(2)} °C/s (≥0,5) — Ngắt khẩn PCCC`
          : "Quá nhiệt ≥ 60 °C — Ngắt khẩn PCCC & mở Barie thoát hiểm 0°";
    return { level: "P0", title: PRIORITY_META.P0.title, reason, cls: "is-p0", fromHardware: false };
  }

  const faultedSlots = getFaultedSlots();
  if (info.fsmState === "STOPPED") {
    return {
      level: "P1",
      title: PRIORITY_META.P1.title,
      reason: "Đã Reset khóa khẩn cấp — Chờ bước 2 (Bật điện / Arm)",
      cls: "is-p1",
      fromHardware: false,
    };
  }
  if (info.fsmState === "FAULT" || !info.tempOk || !info.gasOk || faultedSlots.length > 0) {
    const ids = faultedSlots.map((s) => s.id).join(", ");
    const reason = !info.gasOk
      ? "Lỗi cảm biến khí MQ-135 — Ngắt an toàn toàn bãi"
      : faultedSlots.length >= 4
        ? `Lỗi cảm biến 4/4 ô — Ngắt toàn bộ Relay ${relayPin}`
        : ids
          ? `Lỗi cảm biến tại ${ids} — Khóa riêng ô lỗi`
          : "Lỗi cảm biến — Khóa nguồn an toàn";
    return { level: "P1", title: PRIORITY_META.P1.title, reason, cls: "is-p1", fromHardware: false };
  }

  const alignSlots = slots.filter((s) => s.alignBlocked || s.stopReason === "MISALIGNED_BLOCK");
  const occBlockedSlots = slots.filter((s) => s.occludedBlocked);
  const camOcc = isCameraOccluded();
  const confTarget = Number(appState.hwLink?.confirmTargetSec || 30);
  const confirmingSlots = slots.filter((s, i) => {
    const occ = s.occupancy === "CHARGING" || s.occupancy === "PARKED";
    const sec = Number(appState.hwLink?.confirmSec?.[i] || 0);
    return !occ && sec > 0 && sec < confTarget;
  });

  if (appState.cloud.alignAlert) {
    const sid = appState.cloud.alignAlert.slotId;
    return {
      level: "P2",
      title: PRIORITY_META.P2.title,
      reason: `Từ chối cấp sạc ${sid} do chưa đỗ đúng vị trí — Đã chụp ảnh yêu cầu đỗ đúng`,
      cls: "is-p2",
      fromHardware: false,
    };
  }
  if (alignSlots.length > 0) {
    const sid = alignSlots.map((s) => s.id).join(", ");
    return {
      level: "P2",
      title: PRIORITY_META.P2.title,
      reason: `Ô ${sid} chưa đỗ đúng vị trí — Tạm khóa cấp sạc`,
      cls: "is-p2",
      fromHardware: false,
    };
  }
  if (camOcc || occBlockedSlots.length > 0) {
    const ids = occBlockedSlots.map((s) => s.id).join(", ");
    return {
      level: "P2",
      title: PRIORITY_META.P2.title,
      reason: ids
        ? `Camera bị che (Fail-Safe) — Giữ xe đang sạc, chặn sạc mới tại ${ids}`
        : "Camera bị che (Fail-Safe) — Giữ xe đang sạc, chặn cấp sạc cho xe mới",
      cls: "is-p2",
      fromHardware: false,
    };
  }
  if (confirmingSlots.length > 0) {
    const txt = confirmingSlots
      .map((s) => `${s.id} (${Number(appState.hwLink.confirmSec[s.slotNum - 1] || 0)}/${confTarget}s)`)
      .join(", ");
    return {
      level: "P2",
      title: PRIORITY_META.P2.title,
      reason: `Đang xác nhận HC-SR04 ≤ 10 cm đủ ${confTarget}s: ${txt}`,
      cls: "is-p2",
      fromHardware: false,
    };
  }

  if (
    info.isWarn ||
    (info.tempOk && info.temp !== null && info.temp >= 40) ||
    (info.gasOk && info.gas !== null && info.gas >= 40)
  ) {
    const minFan = getAutoFanLevel(info);
    const p3Reason = board.hasPerSlotPwm
      ? `Giảm tốc sạc ô nóng còn 50% PWM · Khóa sàn Quạt tối thiểu ${minFan}%`
      : `Cảnh báo nhiệt/khí P3 · Khóa sàn Quạt D4 tối thiểu ${minFan}% (Relay ${relayPin} ON/OFF)`;
    return {
      level: "P3",
      title: PRIORITY_META.P3.title,
      reason: p3Reason,
      cls: "is-p3",
      fromHardware: false,
    };
  }

  const anyManualStop = slots.some((s) => s.stopReason === "PILLAR_CUTOFF" || s.stopReason === "MANUAL");
  const curFan = getEffectiveFanLevel(info);
  if (act.gateD13 === "OPEN" || act.buzzerD33 === "ON" || curFan !== 25 || anyManualStop) {
    return {
      level: "P4",
      title: PRIORITY_META.P4.title,
      reason: "Đang thực thi điều khiển thủ công (Barie / Quạt / Còi / Trụ sạc)",
      cls: "is-p4",
      fromHardware: false,
    };
  }

  const hasAnyCar = slots.some((s) => s.occupancy === "CHARGING" || s.occupancy === "PARKED");
  return {
    level: "P5",
    title: PRIORITY_META.P5.title,
    reason: hasAnyCar
      ? board.hasPerSlotPwm
        ? `Vận hành bình thường · Sạc 100%, Quạt mặc định ${curFan}%`
        : `Vận hành bình thường · Relay ${relayPin} đèn báo sạc ON, Quạt mặc định ${curFan}%`
      : `Standby Zero-Power (0/4 xe — Ngắt Relay ${relayPin})`,
    cls: "is-p5",
    fromHardware: false,
  };
}

function describeCamSlot(slot, camInfo, isCharging, isParked) {
  if (!camInfo.online) return "Chờ Camera AI";
  if (slot.stopReason === "CABLE_UNPLUGGED" && isParked) return "Đã rút dây · Tự dừng";
  const occupied = isCharging || isParked;
  if (occupied) {
    const al = ALIGN_LABEL[getBayAlignment(slot, camInfo)] || "Đúng vạch";
    const cb = CABLE_LABEL[getBayCable(slot, camInfo)] || "Chưa cắm dây";
    return `${al} · ${cb}`;
  }
  if (slot.occupancy === "RESERVED") return "Đã giữ chỗ";
  return "Ô trống · Sẵn sàng";
}

function getSensorsList(tele, camInfo) {
  const slots = appState.parking?.slots || [];
  const online = Boolean(tele.online);
  const board = getBoardProfile();
  const isSimMode = Boolean(appState.simOverrideActive);
  const espOk = Boolean(tele.hwOnline);
  // 4x DS18B20, 4x HC-SR04 và 1x MQ-135 đều cắm trực tiếp vào ESP32:
  // khi chưa nối ESP32 (và không ở chế độ Mô phỏng) thì KHÔNG được báo các cảm biến này đang "Hoạt động"!
  const hwLinked = isSimMode || espOk;
  const hwActive = online && hwLinked;
  const slotAt = (i) => slots[i] || { id: `A0${i + 1}`, slotNum: i + 1 };
  const countOk = (units) => units.filter((u) => u.state === "ok").length;
  const cardStatus = (cnt, total) => {
    if (!hwLinked) return "idle";
    return cnt === total ? "ok" : !online ? "warn" : "err";
  };
  const cardBadge = (cnt, total) => {
    if (!hwLinked) return "Chưa nối";
    return cnt === total ? "Hoạt động" : cnt === 0 ? "Không hoạt động" : "Có lỗi";
  };
  const cardReading = (cnt, total) => {
    if (!hwLinked) return `0/${total} chưa nối`;
    return `${cnt}/${total} hoạt động`;
  };

  /* --- Camera AI: 1 unit --- */
  const camOk = online && Boolean(camInfo.online);
  const camIdle = !camOk && !hwLinked && online;
  const camUnits = [
    {
      name: "Camera AI #1",
      tag: "Toàn bãi",
      state: camOk ? "ok" : camIdle ? "idle" : !online ? "warn" : "err",
      badge: camOk ? "Hoạt động" : camIdle ? "Chưa nối" : "Không hoạt động",
      value: camOk ? "Đang kết nối" : camIdle ? "Chưa kết nối" : "Mất kết nối",
      valueCls: camOk ? "is-nv" : camIdle || !online ? "is-muted" : "is-err",
      sub: camOk
        ? "Luồng Camera_Vision ổn định"
        : camIdle
          ? "Chờ kết nối Camera_Vision / ESP32"
          : !online
            ? "Mất kết nối Wi-Fi"
            : "Chờ luồng Camera_Vision",
    },
  ];

  /* --- Nhiệt độ: 4 units (A01–A04) --- */
  const serverTempFault = !tele.tempOk && slots.every((s) => s.tempSensorOk !== false);
  const tempUnits = [0, 1, 2, 3].map((i) => {
    const slot = slotAt(i);
    const faulted = slot.tempSensorOk === false || (serverTempFault && i === 0);
    const base = { name: `Nhiệt độ #${i + 1}`, tag: slot.id };
    if (!hwLinked) {
      return {
        ...base,
        state: "idle",
        badge: "Chưa nối",
        value: "-- °C",
        valueCls: "is-muted",
        sub: `Chờ kết nối mạch ${board.label}`,
      };
    }
    if (!online) {
      return {
        ...base,
        state: "warn",
        badge: "Không hoạt động",
        value: "-- °C",
        valueCls: "is-muted",
        sub: "Mất kết nối Wi-Fi",
      };
    }
    if (faulted) {
      return {
        ...base,
        state: "err",
        badge: "Không hoạt động",
        value: "Lỗi đọc",
        valueCls: "is-err",
        sub: "Mất tín hiệu cảm biến",
      };
    }
    const plugged = isBayPlugged(slot, camInfo);
    const measuring = isBayMeasuringTemp(slot, tele, camInfo);
    if (!measuring) {
      const sleepSub = !plugged
        ? "Chế độ ngủ · Chưa cắm súng sạc"
        : slot.chargeFull
          ? "Chế độ ngủ · Đã sạc đầy"
          : "Chế độ ngủ · Chưa cấp điện sạc";
      return {
        ...base,
        state: "ok",
        badge: "Chế độ ngủ",
        value: "-- °C",
        valueCls: "is-muted",
        sub: sleepSub,
      };
    }
    const tVal = Number(slot.temperature);
    const rorVal = Number.isFinite(Number(slot.ror)) ? Number(slot.ror) : 0;
    const isHot = tVal >= 60 || rorVal >= 0.5;
    const isWarm = !isHot && tVal >= 40;
    const rorSub = `Đang đo (súng sạc) · RoR ${rorVal >= 0 ? "+" : ""}${rorVal.toFixed(2)} °C/s`;
    return {
      ...base,
      state: isHot ? "err" : isWarm ? "warn" : "ok",
      badge: isHot ? "Quá nhiệt!" : isWarm ? "Cảnh báo" : "Đang đo",
      value: `${tVal.toFixed(1)} °C`,
      valueCls: isHot ? "is-err" : isWarm ? "is-warn" : "is-nv",
      sub: rorSub,
    };
  });
  const tempOkCnt = countOk(tempUnits);

  /* --- Siêu âm: 4 units (A01–A04 · TRIG D23/D12 · ECHO chuẩn BenchParking D14/D27/D26/D25) --- */
  const echoPins = board.pins?.echo || ["D14", "D27", "D26", "D25"];
  const trigPin = board.pins?.trig || "D23";
  const ultraUnits = [0, 1, 2, 3].map((i) => {
    const slot = slotAt(i);
    const base = { name: `Siêu âm #${i + 1}`, tag: `${slot.id} · ${echoPins[i]}` };
    if (!hwLinked) {
      return {
        ...base,
        state: "idle",
        badge: "Chưa nối",
        value: "-- cm",
        valueCls: "is-muted",
        sub: `Chờ kết nối mạch ${board.label}`,
      };
    }
    if (!online || slot.ultraSensorOk === false) {
      return {
        ...base,
        state: !online ? "warn" : "err",
        badge: !online ? "Không hoạt động" : "Lỗi HW",
        value: !online ? "Mất tín hiệu" : "Lỗi phần cứng",
        valueCls: !online ? "is-muted" : "is-err",
        sub: !online ? "Mất kết nối Wi-Fi" : `Không phản hồi ECHO / đứt dây (${echoPins[i]})`,
      };
    }
    const occupied = slot.occupancy === "CHARGING" || slot.occupancy === "PARKED";
    const realDist = appState.hwLink?.distancesCm?.[i];
    const isOor =
      Boolean(slot.ultraOutOfRange) ||
      (Number.isFinite(realDist) && Number(realDist) >= 199.5);
    const confSec = Number(appState.hwLink?.confirmSec?.[i] || 0);
    const confTarget = Number(appState.hwLink?.confirmTargetSec || 30);
    const isConfirming = !occupied && confSec > 0 && confSec < confTarget;
    const distLabel = Number.isFinite(realDist)
      ? isConfirming
        ? `Xác nhận ${confSec}/${confTarget}s · ${Number(realDist).toFixed(1)} cm`
        : isOor && !occupied
          ? "Trống · >200 cm"
          : `${occupied ? "Có xe" : "Trống"} · ${Number(realDist).toFixed(1)} cm`
      : occupied
        ? "Có xe · 4.0 cm"
        : "Trống · >200 cm";
    const distSub = isConfirming
      ? `Đang đếm đủ ${confTarget}s ở ≤10 cm (Kalman 1D + Median-5)`
      : isOor && !occupied
        ? `Ngoài phạm vi đo (>200 cm · cảm biến OK) · TRIG ${trigPin} / ECHO ${echoPins[i]}`
        : `TRIG ${trigPin} / ECHO ${echoPins[i]} · Kalman 1D · ≤10cm/${confTarget}s có xe`;
    return {
      ...base,
      state: isConfirming ? "warn" : "ok",
      badge: isConfirming ? `Đếm ${confSec}/${confTarget}s` : "Hoạt động",
      value: distLabel,
      valueCls: isConfirming ? "is-warn" : "is-nv",
      sub: distSub,
    };
  });
  const ultraOkCnt = countOk(ultraUnits);

  /* --- Khí MQ-135: 1 unit (D34 · 12-bit) --- */
  const gasAdcMax = Number(appState.hwLink?.adcMax) || board.adcMax || 4095;
  const gasFireThresh = gasAdcMax <= 3800 ? 3350 : 3900;
  const gasOk = hwActive && Boolean(tele.gasOk);
  const gasPctVal = gasOk ? Math.round(tele.gas) : 0;
  const gasAdcVal = Number.isFinite(appState.hwLink?.gasAdc)
    ? appState.hwLink.gasAdc
    : Math.round((gasPctVal * gasAdcMax) / 100);
  const gasFire = gasOk && (gasPctVal >= 95 || gasAdcVal >= gasFireThresh);
  const gasWarn = gasOk && !gasFire && gasPctVal >= 40;
  const gasUnits = [
    !hwLinked
      ? {
          name: "Khí MQ-135 #1",
          tag: "D34 · Toàn bãi",
          state: "idle",
          badge: "Chưa nối",
          value: "-- %",
          valueCls: "is-muted",
          sub: `Chờ kết nối mạch ${board.label}`,
        }
      : {
          name: "Khí MQ-135 #1",
          tag: "D34 · Toàn bãi",
          state: !gasOk ? (!online ? "warn" : "err") : gasFire ? "err" : gasWarn ? "warn" : "ok",
          badge: !gasOk ? "Không hoạt động" : gasFire ? "Báo cháy!" : gasWarn ? "Khí tăng" : "Hoạt động",
          value: gasOk ? `${gasPctVal}% · ${gasAdcVal} ADC` : !tele.gasOk ? "Lỗi đọc" : "-- %",
          valueCls: !gasOk ? (!online ? "is-muted" : "is-err") : gasFire ? "is-err" : gasWarn ? "is-warn" : "is-nv",
          sub: gasOk
            ? `Ngưỡng cháy ≥ ${gasFireThresh} ADC · Cảnh báo ≥ 40%`
            : !online
              ? "Mất kết nối Wi-Fi"
              : "Mất tín hiệu cảm biến",
        },
  ];

  /* --- ESP32 Slave + ESP8266 Master Gateway (2 mạch đồng bộ ESP-NOW v2) --- */
  const hwMode = appState.hwCfg?.mode || "auto";
  const modeTag =
    appState.hwLink.blynkActive
      ? "Blynk Bridge"
      : hwMode === "mqtt"
        ? "EMQX Cloud"
        : hwMode === "direct"
          ? "Direct Wi-Fi"
          : hwMode === "server"
            ? "LAN Server"
            : "USB / LAN";
  const espLat = Number.isFinite(appState.hwLink.latencyMs) ? ` · ${appState.hwLink.latencyMs} ms` : "";
  const isDualMcu = board.key === "esp32" && String(appState.hwLink?.reportedProfile || "").toUpperCase() !== "WOKWI_DEMO";
  const masterOk = Boolean(espOk && (appState.hwLink.espNowMaster || appState.hwLink.espNowPaired || /ESP8266-MASTER/i.test(String(appState.hwLink.reportedBoard || ""))));
  const slaveIpTxt = appState.hwLink.slaveIp ? ` · ${appState.hwLink.slaveIp}` : "";
  const masterIpTxt = appState.hwLink.masterIp ? `${appState.hwLink.masterIp}` : "Đang ghép ESP-NOW";
  const masterChTxt = appState.hwLink.masterChannel ? ` · CH${appState.hwLink.masterChannel}` : "";
  const masterDispRaw = String(appState.hwLink.masterDisplay || "");
  const masterDispTxt = masterDispRaw && masterDispRaw !== "NONE"
    ? `${masterDispRaw}${appState.hwLink.masterPins ? ` (${appState.hwLink.masterPins})` : ""}`
    : "Chưa thấy OLED";

  const espUnits = isDualMcu
    ? [
        {
          name: "ESP32 Slave #1",
          tag: `Cảm biến & Edge UDP · ${board.adcBits}-bit`,
          state: espOk ? "ok" : isSimMode ? "warn" : appState.hwLink.status === "error" ? "err" : "idle",
          badge: espOk
            ? "Hoạt động"
            : isSimMode
              ? "Mô phỏng"
              : appState.hwLink.status === "error"
                ? "Lỗi kết nối"
                : "Chưa nối",
          value: espOk
            ? `ESP32 Slave trực tuyến${slaveIpTxt}`
            : isSimMode
              ? "Đang chạy mô phỏng cục bộ"
              : appState.hwLink.status === "error"
                ? "Không phản hồi"
                : "Chưa kết nối",
          valueCls: espOk ? "is-nv" : isSimMode ? "is-warn" : appState.hwLink.status === "error" ? "is-err" : "is-muted",
          sub: espOk
            ? `${appState.hwLink.fusionSynced ? "Direct Edge Cam⇄ESP32 OK" : "Đang chờ Camera Edge"} · ESP-NOW v2 → Master`
            : isSimMode
              ? "Dữ liệu cảm biến đang được tạo từ trang Mô phỏng"
              : appState.hwLink.lastError || "Cảm biến 4×HC-SR04, 4×DS18B20, MQ-135, Servo D13, Relay D22",
        },
        {
          name: "ESP8266 Master #2",
          tag: `Gateway ${modeTag} · OLED`,
          state: masterOk ? "ok" : isSimMode ? "warn" : espOk ? "warn" : appState.hwLink.status === "error" ? "err" : "idle",
          badge: masterOk ? "Hoạt động" : isSimMode ? "Mô phỏng" : espOk ? "Chờ ghép" : "Chưa nối",
          value: masterOk
            ? `${masterIpTxt}${masterChTxt}${espLat}`
            : isSimMode
              ? "Mô phỏng cục bộ"
              : espOk
                ? "Chưa thấy gói ESP8266 Master"
                : "Chưa kết nối",
          valueCls: masterOk ? "is-nv" : isSimMode || espOk ? "is-warn" : appState.hwLink.status === "error" ? "is-err" : "is-muted",
          sub: masterOk
            ? `EMQX 2 chiều (Web ⇄ Slave) · Màn hình: ${masterDispTxt}`
            : "ESP8266 NodeMCU (OLED D5=SCL / D6=SDA) · Đẩy Web & chuyển lệnh /control",
        },
      ]
    : [
        {
          name: `${board.label} #1`,
          tag: `${modeTag} · ${board.adcBits}-bit`,
          state: espOk ? "ok" : isSimMode ? "warn" : appState.hwLink.status === "error" ? "err" : "idle",
          badge: espOk
            ? "Hoạt động"
            : isSimMode
              ? "Mô phỏng"
              : appState.hwLink.status === "error"
                ? "Lỗi kết nối"
                : "Chưa nối",
          value: espOk
            ? `${appState.hwLink.reportedBoard || board.label} trực tuyến${espLat}`
            : isSimMode
              ? "Đang chạy mô phỏng cục bộ"
              : appState.hwLink.status === "error"
                ? "Không phản hồi"
                : "Chưa kết nối",
          valueCls: espOk ? "is-nv" : isSimMode ? "is-warn" : appState.hwLink.status === "error" ? "is-err" : "is-muted",
          sub: espOk
            ? hwMode === "mqtt"
              ? "Đồng bộ realtime 2 chiều qua EMQX Cloud"
              : hwMode === "direct"
                ? "Điều khiển & đo trực tiếp qua Wi-Fi LAN"
                : appState.hwLink.blynkActive
                  ? "Đang nhận Datastream V0–V11"
                  : "Nhận telemetry qua máy chủ SEPCS"
            : isSimMode
              ? "Dữ liệu cảm biến đang được tạo từ trang Mô phỏng"
              : appState.hwLink.lastError || `Nhấn để cấu hình ${board.label} (EMQX / Supabase / LAN)`,
        },
      ];
  const espOkCnt = countOk(espUnits);
  const espTotalCnt = espUnits.length;

  return [
    {
      key: "camera",
      name: "Camera AI",
      title: "Camera AI · Camera_Vision",
      sub: "1 thiết bị · Camera_Vision",
      status: camOk ? "ok" : camIdle ? "idle" : !online ? "warn" : "err",
      badge: camOk ? "Hoạt động" : camIdle ? "Chưa nối" : "Không hoạt động",
      reading: camOk ? "1/1 hoạt động" : camIdle ? "0/1 chưa nối" : "0/1 không hoạt động",
      units: camUnits,
      activeCount: camOk ? 1 : 0,
      totalCount: 1,
    },
    {
      key: "temp",
      name: "Nhiệt độ",
      title: "Cảm biến nhiệt độ",
      sub: `4 cảm biến · ${board.pins.temp} · A01–A04`,
      status: cardStatus(tempOkCnt, 4),
      badge: cardBadge(tempOkCnt, 4),
      reading: cardReading(tempOkCnt, 4),
      units: tempUnits,
      activeCount: tempOkCnt,
      totalCount: 4,
    },
    {
      key: "ultrasonic",
      name: "Siêu âm",
      title: "Cảm biến siêu âm",
      sub: "4 cảm biến · Ô A01–A04",
      status: cardStatus(ultraOkCnt, 4),
      badge: cardBadge(ultraOkCnt, 4),
      reading: cardReading(ultraOkCnt, 4),
      units: ultraUnits,
      activeCount: ultraOkCnt,
      totalCount: 4,
    },
    {
      key: "gas",
      name: "Khí MQ-135",
      title: "Cảm biến khí MQ-135",
      sub: `1 cảm biến · ${board.pins.gas} (${board.adcBits}-bit)`,
      status: !hwLinked ? "idle" : gasOk ? "ok" : !online ? "warn" : "err",
      badge: !hwLinked ? "Chưa nối" : gasOk ? "Hoạt động" : "Không hoạt động",
      reading: !hwLinked ? "0/1 chưa nối" : gasOk ? "1/1 hoạt động" : "0/1 không hoạt động",
      units: gasUnits,
      activeCount: gasOk ? 1 : 0,
      totalCount: 1,
    },
    {
      key: "esp32",
      name: board.label,
      title: `Mạch ${board.label} · ${modeTag}`,
      sub: isDualMcu ? "2 mạch · ESP32 Slave ⇄ ESP8266 Master" : "1 mạch · ESP32 / ESP8266",
      status:
        espOkCnt === espTotalCnt
          ? "ok"
          : espOkCnt > 0 || isSimMode
            ? "warn"
            : appState.hwLink.status === "error"
              ? "err"
              : "idle",
      badge:
        espOkCnt === espTotalCnt
          ? "Hoạt động"
          : espOkCnt > 0
            ? "1/2 hoạt động"
            : isSimMode
              ? "Mô phỏng"
              : appState.hwLink.status === "error"
                ? "Lỗi"
                : "Chưa nối",
      reading:
        espOkCnt > 0
          ? `${espOkCnt}/${espTotalCnt} hoạt động`
          : isSimMode
            ? "Mô phỏng"
            : `0/${espTotalCnt} chưa nối`,
      units: espUnits,
      activeCount: espOkCnt,
      totalCount: espTotalCnt,
    },
  ];
}
