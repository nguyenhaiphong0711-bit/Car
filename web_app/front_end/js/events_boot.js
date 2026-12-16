/* ============================================================================
 * SEPCS Web App — Front-End Module 3/3: Simulation, Event Bindings & Boot
 * ============================================================================
 * Chịu trách nhiệm:
 * - Xử lý kịch bản mô phỏng trang 6 (độ lệch, dây sạc, nhiệt, khí gas, PCCC)
 * - Gán toàn bộ sự kiện DOM tương tác (đã loại bỏ nút gửi thử thông báo)
 * - Vòng lặp cập nhật realtime (`startLiveLoops`) và khởi động ứng dụng (BOOT)
 * ============================================================================ */
"use strict";

/* ==================== SIMULATION HANDLERS (PAGE 6) ==================== */
function applySimAlignment(mode) {
  appState.simOverrideActive = true;
  const indices = getSimTargetIndices();
  const slots = appState.parking?.slots || [];
  const targetNames = [];

  indices.forEach((idx) => {
    const slot = slots[idx];
    if (!slot) return;
    targetNames.push(slot.id);
    if (mode === "EMPTY") {
      slot.occupancy = "EMPTY";
      slot.soc = 0;
      slot.alignment = "NONE";
      slot.cableState = "NONE";
      slot.chargeFull = false;
      slot.stopReason = null;
      slot.reservedRemainingSec = 0;
      if (appState.cloud.alignAlert?.slotId === slot.id) appState.cloud.alignAlert = null;
      if (slot.id === "A01") appState.actuators.load5v = "OFF";
    } else {
      if (slot.occupancy === "EMPTY" || slot.occupancy === "RESERVED") {
        slot.occupancy = "PARKED";
        slot.soc = 48;
        slot.reservedRemainingSec = 0;
      }
      slot.alignment = mode;
      slot.alignBlocked = isBadAlignment(mode);
      if (isBadAlignment(mode)) {
        if (slot.occupancy === "CHARGING") {
          slot.occupancy = "PARKED";
          slot.stopReason = "MISALIGNED_BLOCK";
          slot.tempActive = false;
        }
      } else {
        slot.stopReason = null;
        if ((mode === "ALIGNED" || mode === "EMPTY") && appState.cloud.alignAlert?.slotId === slot.id) {
          appState.cloud.alignAlert = null;
        }
        if (slot.occupancy !== "CHARGING" && !slot.chargeFull) {
          slot.cableState = "NONE";
        }
      }
    }
  });

  syncCameraFromSlots();
  syncA01LoadState(getTelemetry());
  pushBayHistoryStep(getTelemetry(), false);
  appState.lastActionSig = "";
  const label = mode === "EMPTY" ? "Trống" : ALIGN_LABEL[mode] || mode;
  appState.simLogText = `Vị trí đỗ [${targetNames.join(", ")}] → ${label}. Đã đồng bộ Bãi đỗ & Cảm biến.`;
  showToast(`${targetNames.join(", ")}: ${label}`, mode === "MISALIGNED" ? "err" : mode === "TILTED" ? "warn" : "");
  render();
}

function applySimCable(cableMode) {
  appState.simOverrideActive = true;
  const indices = getSimTargetIndices();
  const slots = appState.parking?.slots || [];
  const tele = getTelemetry();
  const targetNames = [];
  let blockedCharging = false;

  indices.forEach((idx) => {
    const slot = slots[idx];
    if (!slot) return;
    targetNames.push(slot.id);

    if (cableMode === "CONNECTED") {
      if (slot.occupancy === "EMPTY" || slot.occupancy === "RESERVED") {
        slot.alignment = "ALIGNED";
        slot.soc = 42;
        slot.reservedRemainingSec = 0;
      }
      slot.cableState = "CONNECTED";
      slot.chargeFull = false;
      if (slot.soc >= (slot.targetSoc || 100)) {
        slot.targetSoc = 100;
        if (slot.soc >= 100) slot.soc = 76;
      }
      if (isBadAlignment(slot.alignment)) {
        slot.occupancy = "PARKED";
        slot.alignBlocked = true;
        slot.stopReason = "MISALIGNED_BLOCK";
        slot.tempActive = false;
        blockedCharging = true;
      } else if (isCameraOccluded() && slot.occupancy !== "CHARGING") {
        slot.occupancy = "PARKED";
        slot.occludedBlocked = true;
        slot.tempActive = false;
        blockedCharging = true;
      } else if (!tele.isAlarm && !appState.pcccAlarm && appState.actuators.relayD22 === "ON") {
        slot.occupancy = "CHARGING";
        slot.stopReason = null;
        slot.occludedBlocked = false;
        slot.alignBlocked = false;
        if (slot.id === "A01") appState.actuators.load5v = "ON";
      } else {
        slot.occupancy = "PARKED";
        blockedCharging = true;
      }
    } else {
      slot.cableState = "NONE";
      slot.chargeFull = false;
      slot.occludedBlocked = false;
      slot.alignBlocked = false;
      if (slot.occupancy === "CHARGING") {
        slot.occupancy = "PARKED";
        slot.stopReason = "CABLE_UNPLUGGED";
      }
      if (slot.id === "A01") appState.actuators.load5v = "OFF";
    }
  });

  syncCameraFromSlots();
  syncA01LoadState(getTelemetry());
  pushBayHistoryStep(getTelemetry(), false);
  appState.lastActionSig = "";
  if (cableMode === "CONNECTED") {
    const occBlocked = isCameraOccluded() && blockedCharging;
    appState.simLogText = occBlocked
      ? `P2 Fail-Safe [${targetNames.join(", ")}]: Camera đang bị che — tạm chặn cấp sạc mới (giữ nguyên xe đã sạc trước đó).`
      : blockedCharging
        ? `Đã cắm dây [${targetNames.join(", ")}] · Không thể sạc vì hệ thống đang khóa hoặc đỗ lệch.`
        : `Đã cắm dây & bắt đầu sạc [${targetNames.join(", ")}].`;
    showToast(
      occBlocked
        ? `P2 Fail-Safe: Chặn cấp sạc mới [${targetNames.join(", ")}] do Camera bị che`
        : blockedCharging
          ? "Đã cắm dây · Đang khóa hoặc đỗ lệch"
          : `Đã cắm dây sạc: ${targetNames.join(", ")}`,
      blockedCharging ? "warn" : ""
    );
  } else {
    appState.simLogText = `Đã rút dây [${targetNames.join(", ")}] → Tự dừng sạc (CABLE_UNPLUGGED).`;
    showToast(`Đã rút dây: ${targetNames.join(", ")} · Tự dừng sạc`, "warn");
  }
  render();
}

function applySimThermal(level) {
  appState.simOverrideActive = true;
  appState.pcccAlarm = false;
  appState.offlineElapsedSec = 0;

  const targetIdx = getSimTargetIndices();
  const targetNames = targetIdx.map((i) => `A0${i + 1}`).join(", ");
  const targetTemp = level === "DANGER" ? 62.0 : level === "WARN" ? 44.0 : 28.0;

  (appState.parking?.slots || []).forEach((s, idx) => {
    if (targetIdx.includes(idx)) {
      s.temperature = Number((targetTemp - idx * 0.1).toFixed(1));
    }
  });

  const slots = appState.parking?.slots || [];
  const curTele = getTelemetry();
  const curGas = curTele.gasOk && curTele.gas !== null ? curTele.gas : 12;
  const maxTemp = slots.reduce(
    (mx, s) => (s.tempSensorOk !== false && Number.isFinite(Number(s.temperature)) ? Math.max(mx, Number(s.temperature)) : mx),
    28.0
  );
  const allFaulted = allSlotsSensorFaulted();
  const gasFault = !curTele.gasOk;
  const isDanger = maxTemp >= 60 || curGas >= 95;
  const isWarn = !isDanger && (maxTemp >= 40 || curGas >= 40);

  mutateDemoTelemetry((demo, t) => {
    demo.online = true;
    demo.scenario = isDanger ? "hot" : isWarn ? "warm" : "normal";
    t.sensors = {
      temperature: allFaulted ? null : maxTemp,
      gas: gasFault ? null : curGas,
      temp_ok: !allFaulted,
      gas_ok: !gasFault,
    };
    if (isDanger) {
      closeAllActiveUserChargeSessions("PCCC_TRIP");
      t.controller.state = "TRIPPED";
      t.controller.latched = true;
      t.controller.safe_for_reset = false;
      t.controller.reset_wait_ms = 5000;
      t.controller.relay_request = false;
      t.controller.fan_request = true;
      t.controller.buzzer_request = true;
    } else if (allFaulted || gasFault) {
      t.controller.state = "FAULT";
      t.controller.latched = true;
    } else if (isWarn) {
      t.controller.safe_for_reset = false;
      t.controller.reset_wait_ms = 5000;
      if (!t.controller.latched && t.controller.state !== "STOPPED") {
        t.controller.state = "WARNING";
        t.controller.relay_request = true;
        t.controller.fan_request = true;
        t.controller.buzzer_request = false;
      }
    } else {
      appState.localSafeSince = Date.now();
      if (t.controller.latched || t.controller.state === "STOPPED") {
        t.controller.safe_for_reset = false;
        t.controller.reset_wait_ms = 5000;
      } else {
        t.controller.state = "NORMAL";
        t.controller.relay_request = true;
        t.controller.fan_request = false;
        t.controller.buzzer_request = false;
        t.controller.safe_for_reset = true;
        t.controller.reset_wait_ms = 0;
      }
    }
  });

  if (isDanger) {
    appState.actuators.relayD22 = "TRIPPED";
    appState.actuators.load5v = "OFF";
    appState.actuators.fanD4 = "ON";
    appState.actuators.fanLevel = 100;
    appState.actuators.buzzerD33 = "ON";
    appState.actuators.gateD13 = "LOCKED";
    appState.simLogText = `Nguy cơ cháy tại ${targetNames} (${targetTemp.toFixed(1)} °C) · Ngắt Relay ${getBoardProfile().pins.relay}, cưỡng bức MỞ Barie thoát hiểm (0°), Quạt D4 100% & bật còi.`;
  } else if (isWarn) {
    appState.actuators.fanD4 = "ON";
    appState.actuators.fanLevel = maxTemp >= 50 ? 75 : 50;
    appState.simLogText = `Cảnh báo T° tại ${targetNames} (${targetTemp.toFixed(1)} °C) · Giảm tốc sạc 50% & Quạt D4 mức ${appState.actuators.fanLevel}%.`;
  } else {
    const ctrl = appState.safety.demo.telemetry.controller;
    if (!ctrl.latched && ctrl.state !== "STOPPED") {
      appState.actuators.relayD22 = "ON";
      appState.actuators.fanD4 = "ON";
      appState.actuators.fanLevel = 25;
      appState.actuators.buzzerD33 = "OFF";
      appState.actuators.gateD13 = "CLOSED";
    }
    appState.simLogText = `Nhiệt độ tại ${targetNames} về Bình thường (28.0 °C) · Quạt D4 mặc định 25%.`;
  }

  if (appState.parking?.protection) {
    appState.parking.protection.servoD13 = appState.actuators.gateD13;
  }

  pushSparkPoint(allFaulted ? null : maxTemp, gasFault ? null : curGas);
  pushSparkPoint(allFaulted ? null : maxTemp, gasFault ? null : curGas);
  syncA01LoadState(getTelemetry());
  pushBayHistoryStep(getTelemetry(), false);

  appState.lastActionSig = "";
  showToast(
    level === "DANGER"
      ? `Nguy cơ cháy ${targetNames} (62°C) · Cắt Relay ${getBoardProfile().pins.relay} & Mở thoát hiểm`
      : level === "WARN"
        ? `Cảnh báo nhiệt ${targetNames} (44°C) · Sạc 50% · Quạt 50%`
        : `Nhiệt độ ${targetNames} bình thường (28°C)`,
    level === "DANGER" ? "err" : level === "WARN" ? "warn" : ""
  );
  render();
}

function applySimUnitConn(kind, status) {
  appState.simOverrideActive = true;
  appState.pcccAlarm = false;
  const targetIdx = getSimTargetIndices();
  const targetNames = targetIdx.map((i) => `A0${i + 1}`).join(", ");
  const sensorLabel = kind === "ultra" ? "Siêu âm HC-SR04" : "Cảm biến nhiệt độ";
  const isOk = status === "ok";

  (appState.parking?.slots || []).forEach((s, idx) => {
    if (!targetIdx.includes(idx)) return;
    if (kind === "ultra") s.ultraSensorOk = isOk;
    else s.tempSensorOk = isOk;

    if (!isOk) {
      if (s.occupancy !== "UNDER_REPAIR") s.prevOccupancy = s.occupancy;
      s.occupancy = "UNDER_REPAIR";
      s.chargeFull = false;
      s.stopReason = "SENSOR_FAULT";
    } else if (s.tempSensorOk !== false && s.ultraSensorOk !== false && s.occupancy === "UNDER_REPAIR") {
      s.occupancy =
        s.prevOccupancy && s.prevOccupancy !== "UNDER_REPAIR"
          ? s.prevOccupancy
          : s.cableState === "CONNECTED"
            ? "PARKED"
            : "EMPTY";
      s.prevOccupancy = null;
      s.stopReason = null;
    }
  });

  const allFaulted = allSlotsSensorFaulted();
  const curTele = getTelemetry();
  const curGas = curTele.gasOk && curTele.gas !== null ? curTele.gas : 12;

  if (allFaulted) {
    mutateDemoTelemetry((demo, t) => {
      demo.online = true;
      demo.scenario = "sensor";
      t.sensors = { temperature: null, gas: curTele.gasOk ? curGas : null, temp_ok: false, gas_ok: curTele.gasOk };
      t.controller.state = "FAULT";
      t.controller.latched = true;
      t.controller.safe_for_reset = false;
      t.controller.reset_wait_ms = 5000;
      t.controller.relay_request = false;
      t.controller.buzzer_request = true;
    });
    appState.actuators.relayD22 = "TRIPPED";
    appState.actuators.load5v = "OFF";
    appState.actuators.fanD4 = "ON";
    appState.actuators.fanLevel = 75;
    appState.actuators.buzzerD33 = "ON";
    appState.actuators.gateD13 = "LOCKED";
    if (appState.parking?.protection) appState.parking.protection.servoD13 = "LOCKED";
    pushSparkPoint(null, curTele.gasOk ? curGas : null);
    appState.simLogText = `Lỗi cảm biến ở tất cả 4/4 ô — NGUY HIỂM NGHIÊM TRỌNG · Đã ngắt Relay ${getBoardProfile().pins.relay}, bật còi & yêu cầu sửa chữa.`;
    showToast("Lỗi cảm biến cả 4/4 ô · Nguy hiểm nghiêm trọng — yêu cầu sửa chữa!", "err");
  } else {
    if (isOk && curTele.fsmState === "FAULT" && curTele.gasOk) {
      appState.localSafeSince = Date.now();
      mutateDemoTelemetry((demo, t) => {
        demo.online = true;
        demo.scenario = "normal";
        t.sensors = { temperature: 28.0, gas: curGas, temp_ok: true, gas_ok: true };
        t.controller.state = "NORMAL";
        t.controller.latched = false;
        t.controller.safe_for_reset = true;
        t.controller.reset_wait_ms = 0;
        t.controller.relay_request = true;
        t.controller.buzzer_request = false;
      });
      appState.actuators.relayD22 = "ON";
      appState.actuators.buzzerD33 = "OFF";
      appState.actuators.gateD13 = "CLOSED";
      appState.actuators.fanLevel = getAutoFanLevel(getTelemetry());
      if (appState.parking?.protection) appState.parking.protection.servoD13 = "CLOSED";
    }
    appState.simLogText = isOk
      ? `Khôi phục ${sensorLabel} tại ${targetNames} → Bình thường.`
      : `Lỗi ${sensorLabel} tại ${targetNames} → Chỉ khóa riêng ô lỗi (các ô khác hoạt động bình thường).`;
    showToast(
      isOk ? `${sensorLabel} ${targetNames}: Bình thường` : `Khóa riêng ${targetNames}: Lỗi ${sensorLabel}`,
      isOk ? "" : "warn"
    );
  }

  syncCameraFromSlots();
  syncA01LoadState(getTelemetry());
  pushBayHistoryStep(getTelemetry(), false);
  appState.lastActionSig = "";
  render();
}

function applySimGas(level) {
  appState.simOverrideActive = true;
  appState.pcccAlarm = false;
  appState.offlineElapsedSec = 0;

  const nextGas = level === "DANGER" ? 96 : level === "WARN" ? 45 : 12;
  const slots = appState.parking?.slots || [];
  slots.forEach((s) => {
    s.gas = nextGas;
  });

  const curTele = getTelemetry();
  const allFaulted = allSlotsSensorFaulted();
  const maxTemp = slots.reduce(
    (mx, s) => (s.tempSensorOk !== false && Number.isFinite(Number(s.temperature)) ? Math.max(mx, Number(s.temperature)) : mx),
    28.0
  );
  const isDanger = nextGas >= 95 || maxTemp >= 60;
  const isWarn = !isDanger && (nextGas >= 40 || maxTemp >= 40);

  mutateDemoTelemetry((demo, t) => {
    demo.online = true;
    demo.scenario = isDanger ? "gas" : isWarn ? "warm" : "normal";
    t.sensors = { temperature: allFaulted ? null : maxTemp, gas: nextGas, temp_ok: !allFaulted, gas_ok: true };
    if (isDanger) {
      closeAllActiveUserChargeSessions("PCCC_TRIP");
      t.controller.state = "TRIPPED";
      t.controller.latched = true;
      t.controller.safe_for_reset = false;
      t.controller.reset_wait_ms = 5000;
      t.controller.relay_request = false;
      t.controller.fan_request = true;
      t.controller.buzzer_request = true;
    } else if (allFaulted) {
      t.controller.state = "FAULT";
      t.controller.latched = true;
    } else if (isWarn) {
      t.controller.safe_for_reset = false;
      t.controller.reset_wait_ms = 5000;
      if (!t.controller.latched && t.controller.state !== "STOPPED") {
        t.controller.state = "WARNING";
        t.controller.relay_request = true;
        t.controller.fan_request = true;
        t.controller.buzzer_request = false;
      }
    } else {
      appState.localSafeSince = Date.now();
      if (t.controller.latched || t.controller.state === "STOPPED") {
        t.controller.safe_for_reset = false;
        t.controller.reset_wait_ms = 5000;
      } else {
        t.controller.state = "NORMAL";
        t.controller.relay_request = true;
        t.controller.fan_request = false;
        t.controller.buzzer_request = false;
        t.controller.safe_for_reset = true;
        t.controller.reset_wait_ms = 0;
      }
    }
  });

  if (isDanger) {
    appState.actuators.relayD22 = "TRIPPED";
    appState.actuators.load5v = "OFF";
    appState.actuators.fanD4 = "ON";
    appState.actuators.fanLevel = 100;
    appState.actuators.buzzerD33 = "ON";
    appState.actuators.gateD13 = "LOCKED";
    appState.simLogText = `Báo cháy/khí toàn bãi (${nextGas}% ≥ ${getBoardProfile().adcMax <= 3800 ? 3350 : 3900} ADC) · Ngắt Relay ${getBoardProfile().pins.relay}, mở Barie thoát hiểm (0°), Quạt D4 100% & bật còi.`;
  } else if (nextGas >= 40) {
    appState.actuators.fanD4 = "ON";
    appState.actuators.fanLevel = Math.max(50, getAutoFanLevel(getTelemetry()));
    appState.simLogText = `Khí toàn bãi tăng (${nextGas}%) · Tự đẩy Quạt D4 lên ${appState.actuators.fanLevel}%.`;
  } else {
    const ctrl = appState.safety.demo.telemetry.controller;
    if (!ctrl.latched && ctrl.state !== "STOPPED") {
      appState.actuators.relayD22 = "ON";
      appState.actuators.fanD4 = "ON";
      appState.actuators.fanLevel = Math.max(25, getAutoFanLevel(getTelemetry()));
      appState.actuators.buzzerD33 = "OFF";
      appState.actuators.gateD13 = "CLOSED";
    }
    appState.simLogText = `Khí toàn bãi về Bình thường (${nextGas}%) · Quạt D4 mặc định ${appState.actuators.fanLevel}%.`;
  }

  if (appState.parking?.protection) appState.parking.protection.servoD13 = appState.actuators.gateD13;
  pushSparkPoint(allFaulted ? null : maxTemp, nextGas);
  pushSparkPoint(allFaulted ? null : maxTemp, nextGas);
  syncA01LoadState(getTelemetry());
  pushBayHistoryStep(getTelemetry(), false);
  appState.lastActionSig = "";
  showToast(
    level === "DANGER"
      ? `Cháy/Khí toàn bãi (96%) · Cắt Relay ${getBoardProfile().pins.relay} & Quạt 100%`
      : level === "WARN"
        ? "Khí toàn bãi tăng (45%) · Đẩy Quạt 50%"
        : "Khí toàn bãi bình thường (12%)",
    level === "DANGER" ? "err" : level === "WARN" ? "warn" : ""
  );
  render();
}

function applySimLotConn(kind, status) {
  appState.simOverrideActive = true;
  const isOk = status === "ok";
  if (kind === "cam") {
    if (status === "occluded") {
      appState.simCamOnline = true;
      appState.simCamOccluded = true;
      syncCameraFromSlots();
      const kept = (appState.parking?.slots || []).filter((s) => s.occupancy === "CHARGING").map((s) => s.id);
      appState.simLogText = kept.length
        ? `P2 Fail-Safe: Camera bị che — giữ nguyên xe đang sạc (${kept.join(", ")}), chặn cấp sạc xe mới vào.`
        : "P2 Fail-Safe: Camera bị che — tạm chặn cấp sạc cho xe mới vào cho tới khi hết che.";
      showToast("P2 Fail-Safe: Camera bị che (giữ xe đang sạc, chặn xe mới)", "warn");
    } else {
      appState.simCamOnline = isOk;
      if (isOk) {
        appState.simCamOccluded = false;
        (appState.parking?.slots || []).forEach((s) => {
          s.occludedBlocked = false;
        });
      }
      syncCameraFromSlots();
      appState.simLogText = isOk
        ? "Camera AI toàn bãi: Kết nối bình thường (1/1 hoạt động · đã gỡ khóa che ống kính)."
        : "Camera AI toàn bãi: Mất kết nối (0/1 không hoạt động · trang Cảm biến đã cập nhật).";
      showToast(isOk ? "Camera AI: Hoạt động bình thường" : "Camera AI: Lỗi kết nối", isOk ? "" : "err");
    }
  } else if (kind === "esp") {
    if (!appState.safety) appState.safety = createBaselineSafety();
    if (!appState.safety.hardware) appState.safety.hardware = { online: false, telemetry: null };
    appState.safety.hardware.online = isOk;
    appState.safety.hardware.telemetry = isOk ? cloneObj(appState.safety.demo.telemetry) : null;
    syncCameraFromSlots();
    const boardLabel = getBoardProfile().label;
    appState.simLogText = isOk
      ? `${boardLabel} toàn bãi: Đã kết nối (1/1 hoạt động).`
      : `${boardLabel} toàn bãi: Chưa nối (0/1 chưa nối).`;
    showToast(isOk ? `${boardLabel}: Đã kết nối (1/1)` : `${boardLabel}: Chưa nối (0/1)`, isOk ? "" : "warn");
  } else if (kind === "gas") {
    const curTele = getTelemetry();
    if (!isOk) {
      mutateDemoTelemetry((demo, t) => {
        demo.online = true;
        demo.scenario = "sensor";
        t.sensors.gas = null;
        t.sensors.gas_ok = false;
        t.controller.state = "FAULT";
        t.controller.latched = true;
        t.controller.safe_for_reset = false;
        t.controller.reset_wait_ms = 5000;
        t.controller.relay_request = false;
        t.controller.buzzer_request = true;
      });
      appState.actuators.relayD22 = "TRIPPED";
      appState.actuators.load5v = "OFF";
      appState.actuators.fanD4 = "ON";
      appState.actuators.fanLevel = 75;
      appState.actuators.buzzerD33 = "ON";
      appState.actuators.gateD13 = "LOCKED";
      if (appState.parking?.protection) appState.parking.protection.servoD13 = "LOCKED";
      pushSparkPoint(curTele.tempOk ? curTele.temp : null, null);
      appState.simLogText = "Lỗi cảm biến khí MQ-135 (0/1 không hoạt động) · Đã ngắt khóa an toàn toàn bãi.";
      showToast("Lỗi cảm biến khí MQ-135 · Đã ngắt khóa an toàn", "err");
    } else {
      appState.localSafeSince = Date.now();
      const allFaulted = allSlotsSensorFaulted();
      mutateDemoTelemetry((demo, t) => {
        demo.online = true;
        t.sensors.gas = 12;
        t.sensors.gas_ok = true;
        if (!allFaulted && t.controller.state === "FAULT") {
          t.controller.state = "NORMAL";
          t.controller.latched = false;
          t.controller.safe_for_reset = true;
          t.controller.reset_wait_ms = 0;
          t.controller.relay_request = true;
          t.controller.buzzer_request = false;
        }
      });
      if (!allFaulted) {
        appState.actuators.relayD22 = "ON";
        appState.actuators.buzzerD33 = "OFF";
        appState.actuators.gateD13 = "CLOSED";
        appState.actuators.fanLevel = getAutoFanLevel(getTelemetry());
        if (appState.parking?.protection) appState.parking.protection.servoD13 = "CLOSED";
      }
      (appState.parking?.slots || []).forEach((s) => (s.gas = 12));
      pushSparkPoint(curTele.tempOk ? curTele.temp : 28.0, 12);
      appState.simLogText = "Cảm biến khí MQ-135: Khôi phục bình thường (1/1 hoạt động · 12%).";
      showToast("Cảm biến khí MQ-135: Bình thường");
    }
    syncA01LoadState(getTelemetry());
    pushBayHistoryStep(getTelemetry(), false);
  }
  appState.lastActionSig = "";
  render();
}

function applySimFault(faultType) {
  appState.simOverrideActive = true;
  if (faultType === "offline") {
    mutateDemoTelemetry((demo) => {
      demo.online = false;
      demo.scenario = "offline";
    });
    appState.offlineElapsedSec = 0;
    syncCameraFromSlots();
    appState.simLogText = "Giả lập Mất Wi-Fi · Giữ nguyên số đo cuối và đánh dấu cảm biến ngoại tuyến.";
    if (!appState.standalone) {
      rawFetch("/api/demo", { scenario: "offline" }).catch(() => {});
    }
    showToast("Đã bật mô phỏng Mất Wi-Fi", "warn");
  } else if (faultType === "sensor") {
    appState.pcccAlarm = false;
    const faultIdx = getSimTargetIndices();
    const faultNames = faultIdx.map((i) => `A0${i + 1}`).join(", ");
    (appState.parking?.slots || []).forEach((s, idx) => {
      if (faultIdx.includes(idx)) {
        s.tempSensorOk = false;
        s.ultraSensorOk = false;
        if (s.occupancy !== "UNDER_REPAIR") s.prevOccupancy = s.occupancy;
        s.occupancy = "UNDER_REPAIR";
        s.chargeFull = false;
        s.stopReason = "SENSOR_FAULT";
      }
    });

    const allFaulted = allSlotsSensorFaulted();
    if (allFaulted) {
      mutateDemoTelemetry((demo, t) => {
        demo.online = true;
        demo.scenario = "sensor";
        t.sensors = { temperature: null, gas: 12, temp_ok: false, gas_ok: true };
        t.controller.state = "FAULT";
        t.controller.latched = true;
        t.controller.safe_for_reset = false;
        t.controller.reset_wait_ms = 5000;
        t.controller.relay_request = false;
        t.controller.buzzer_request = true;
      });
      appState.actuators.relayD22 = "TRIPPED";
      appState.actuators.load5v = "OFF";
      appState.actuators.fanD4 = "ON";
      appState.actuators.fanLevel = 75;
      appState.actuators.buzzerD33 = "ON";
      appState.actuators.gateD13 = "LOCKED";
      if (appState.parking?.protection) appState.parking.protection.servoD13 = "LOCKED";
      pushSparkPoint(null, 12);
      appState.simLogText = `Lỗi cảm biến ở tất cả 4/4 ô — NGUY HIỂM NGHIÊM TRỌNG · Đã ngắt Relay ${getBoardProfile().pins.relay}, bật còi & yêu cầu sửa chữa.`;
      if (!appState.standalone) {
        rawFetch("/api/demo", { scenario: "sensor" }).catch(() => {});
      }
      showToast("Lỗi cảm biến cả 4/4 ô · Nguy hiểm nghiêm trọng — yêu cầu sửa chữa!", "err");
    } else {
      appState.simLogText = `Lỗi cảm biến nhiệt & siêu âm tại ${faultNames} → Chỉ khóa riêng ô lỗi (không phải nguy hiểm toàn bãi; lỗi 4/4 ô mới ngắt khẩn).`;
      showToast(`Đã khóa riêng ${faultNames} do lỗi cảm biến (các ô khác bình thường)`, "warn");
    }
    syncCameraFromSlots();
    syncA01LoadState(getTelemetry());
    pushBayHistoryStep(getTelemetry(), false);
  }
  appState.lastActionSig = "";
  render();
}

function toggleSimPccc() {
  appState.simOverrideActive = true;
  appState.pcccAlarm = !appState.pcccAlarm;
  (appState.parking?.slots || []).forEach((s) => {
    s.tempSensorOk = true;
    s.ultraSensorOk = true;
  });
  if (appState.pcccAlarm) {
    closeAllActiveUserChargeSessions("PCCC_TRIP");
    mutateDemoTelemetry((demo, t) => {
      demo.online = true;
      demo.scenario = "hot";
      t.sensors = { temperature: 62.0, gas: 88, temp_ok: true, gas_ok: true };
      t.controller.state = "TRIPPED";
      t.controller.latched = true;
      t.controller.safe_for_reset = false;
      t.controller.reset_wait_ms = 5000;
      t.controller.relay_request = false;
      t.controller.fan_request = true;
      t.controller.buzzer_request = true;
    });
    (appState.parking?.slots || []).forEach((s, idx) => {
      s.temperature = Number((62.0 - idx * 0.4).toFixed(1));
      s.gas = 88;
    });
    appState.actuators.relayD22 = "TRIPPED";
    appState.actuators.load5v = "OFF";
    appState.actuators.fanD4 = "ON";
    appState.actuators.fanLevel = 100;
    appState.actuators.buzzerD33 = "ON";
    appState.actuators.gateD13 = "LOCKED";
    if (appState.parking?.protection) appState.parking.protection.servoD13 = "LOCKED";
    pushSparkPoint(62.0, 88);
    syncA01LoadState(getTelemetry());
    pushBayHistoryStep(getTelemetry(), false);
    appState.simLogText = `BÁO ĐỘNG PCCC ĐANG BẬT · Đã ngắt Relay ${getBoardProfile().pins.relay}, mở Barie D13 thoát hiểm (0°), bật Quạt D4 100% & Còi D33.`;
    showToast("BÁO ĐỘNG PCCC KHẨN CẤP · ĐÃ NGẮT ĐIỆN", "err");
  } else {
    appState.localSafeSince = Date.now();
    mutateDemoTelemetry((demo, t) => {
      demo.online = true;
      demo.scenario = "normal";
      t.sensors = { temperature: 28.0, gas: 12, temp_ok: true, gas_ok: true };
      t.controller.state = "TRIPPED";
      t.controller.latched = true;
      t.controller.safe_for_reset = false;
      t.controller.reset_wait_ms = 5000;
      t.controller.relay_request = false;
      t.controller.fan_request = false;
      t.controller.buzzer_request = false;
    });
    (appState.parking?.slots || []).forEach((s, idx) => {
      s.temperature = Number((28.0 - idx * 0.3).toFixed(1));
      s.gas = 12;
    });
    appState.actuators.fanD4 = "ON";
    appState.actuators.fanLevel = 25;
    appState.actuators.buzzerD33 = "OFF";
    pushSparkPoint(28.0, 12);
    syncA01LoadState(getTelemetry());
    pushBayHistoryStep(getTelemetry(), false);
    appState.simLogText = "Đã tắt cờ PCCC · Cảm biến về bình thường, bắt đầu đếm 5s khôi phục an toàn.";
    showToast("Đã tắt Báo động PCCC · Chờ 5s để mở khóa", "warn");
  }

  appState.lastActionSig = "";
  render();
}

function exitSimulation() {
  const wasStandalone = appState.standalone;
  const mode = appState.hwCfg?.mode || "auto";
  appState.pcccAlarm = false;
  appState.simOverrideActive = false;
  clearAdminFeedBroadcast();
  appState.offlineElapsedSec = 0;
  appState.localSafeSince = Date.now() - 6000;
  if (mode === "mqtt" && !wasStandalone) {
    initEmptyLiveState();
    appState.simTargetSlot = "1";
    appState.simLogText = "Đã thoát mô phỏng · Đang đồng bộ lại dữ liệu thật từ EMQX.";
    appState.lastActionSig = "";
    showToast("Đã thoát mô phỏng · Quay lại dữ liệu trực tiếp");
    render();
    return;
  }
  appState.simCamOnline = true;
  appState.parking = {
    protection: { servoD13: "CLOSED" },
    slots: createBaselineSlots(),
  };
  appState.safety = createBaselineSafety();
  appState.actuators = {
    relayD22: "ON",
    load5v: "ON",
    fanD4: "ON",
    fanLevel: 25,
    buzzerD33: "OFF",
    gateD13: "CLOSED",
  };
  appState.standalone = wasStandalone;
  appState.simTargetSlot = "1";
  appState.simLogText = "Đã thoát mô phỏng và khôi phục trạng thái bình thường ban đầu.";
  syncCameraFromSlots();
  appState.spark.temps = Array(28).fill(29.4);
  appState.spark.gases = Array(28).fill(12);
  seedBayHistories(true);
  appState.lastActionSig = "";

  if (!wasStandalone && mode === "server") {
    rawFetch("/api/demo", { scenario: "normal" }).catch(() => {});
  }
  showToast("Đã thoát mô phỏng · Hệ thống về bình thường");
  render();
}

/* ==================== EVENT BINDINGS ==================== */
function bindEvents() {
  // 1. Tab & Mobile Drawer Navigation (Clean URL — no #hash)
  document.querySelectorAll(".nav-tab[data-page], .drawer-item[data-page]").forEach((tab) => {
    tab.addEventListener("click", (e) => {
      const key = tab.dataset.page;
      if (!getAllowedPages().includes(key)) {
        e.preventDefault();
        openAuthModal();
        return;
      }
      e.preventDefault();
      setActivePage(key);
    });
  });

  $("btn-about-go-parking")?.addEventListener("click", () => setActivePage("parking"));
  $("btn-uh-go-parking")?.addEventListener("click", () => setActivePage("parking"));
  $("btn-uh-refresh")?.addEventListener("click", () => loadUserChargingHistory(true));
  $("uh-slot-filter")?.addEventListener("change", (e) => {
    if (appState.cloud?.userHistory) {
      appState.cloud.userHistory.filterSlot = String(e.target.value || "ALL");
      renderUserHistoryPage();
    }
  });
  $("uh-user-filter")?.addEventListener("change", (e) => {
    if (appState.cloud?.userHistory) {
      appState.cloud.userHistory.filterUser = String(e.target.value || "ALL");
      renderUserHistoryPage();
    }
  });

  // 1b. Notification Bell Center & Desktop/Mobile Popup Controls
  $("btn-notif-bell")?.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleNotifPopover();
  });
  $("btn-notif-close")?.addEventListener("click", () => toggleNotifPopover(false));
  $("btn-notif-clear")?.addEventListener("click", () => {
    if (appState.cloud?.notifications) {
      appState.cloud.notifications.items = [];
      appState.cloud.notifications.unread = 0;
      renderNotificationCenter();
    }
  });
  $("btn-os-notif-allow")?.addEventListener("click", () => requestBrowserNotificationPermission(true));
  $("btn-os-notif-dismiss")?.addEventListener("click", () => {
    try {
      window.sessionStorage.setItem(OS_NOTIF_DISMISS_KEY, "1");
    } catch (_) {}
    updateBrowserNotifStatusUI();
  });
  $("btn-notif-enable")?.addEventListener("click", () => requestBrowserNotificationPermission(true));
  $("btn-auth-enable-push")?.addEventListener("click", () => requestBrowserNotificationPermission(true));
  document.addEventListener("click", (e) => {
    const pop = $("notif-popover");
    const bell = $("btn-notif-bell");
    if (!pop || pop.hidden) return;
    if (!pop.contains(e.target) && !(bell && bell.contains(e.target))) {
      toggleNotifPopover(false);
    }
  });

  // 1c. Supabase 3-Tier Auth Modal (Username + Password, Optional Email Link)
  $("btn-auth")?.addEventListener("click", () => {
    toggleNotifPopover(false);
    openAuthModal();
  });
  $("btn-drawer-auth")?.addEventListener("click", openAuthModal);
  $("btn-auth-close")?.addEventListener("click", closeAuthModal);
  $("auth-modal")?.addEventListener("click", (e) => {
    if (e.target === $("auth-modal")) closeAuthModal();
  });
  $("auth-tab-login")?.addEventListener("click", (e) => {
    setAuthModalMode("login");
    centerSelectedElement(e.currentTarget, { scrollViewport: false, inline: "center" });
  });
  $("auth-tab-signup")?.addEventListener("click", (e) => {
    setAuthModalMode("signup");
    centerSelectedElement(e.currentTarget, { scrollViewport: false, inline: "center" });
  });
  $("auth-notify-email")?.addEventListener("change", (e) => {
    if ($("auth-alert-email-wrap")) {
      $("auth-alert-email-wrap").hidden = !Boolean(e.target?.checked);
    }
  });
  $("btn-auth-save-prefs")?.addEventListener("click", saveUserAlertPrefsSupabase);
  $("btn-auth-logout")?.addEventListener("click", logoutAdminSupabase);
  $("auth-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    if (appState.cloud.auth.busy) return;
    const username = String($("auth-email")?.value || "").trim();
    const password = String($("auth-password")?.value || "");
    const isSignup = appState.cloud.auth.mode === "signup";
    if (!username || !password) {
      showAuthMsg("Vui lòng nhập đầy đủ Tên đăng nhập và Mật khẩu");
      return;
    }
    const btn = $("btn-auth-submit");
    appState.cloud.auth.busy = true;
    if (btn) {
      btn.disabled = true;
      btn.textContent = isSignup ? "Đang tạo tài khoản..." : "Đang xác thực...";
    }
    try {
      if (isSignup) {
        await signUpUserSupabase(username, password);
      } else {
        await signInAdminSupabase(username, password);
      }
      if ($("auth-password")) $("auth-password").value = "";
    } catch (err) {
      showAuthMsg(err?.message || (isSignup ? "Đăng ký thất bại" : "Đăng nhập thất bại"));
    } finally {
      appState.cloud.auth.busy = false;
      if (btn) {
        btn.disabled = false;
        btn.textContent = appState.cloud.auth.mode === "signup" ? "Tạo tài khoản User" : "Đăng nhập";
      }
    }
  });

  $("btn-mobile-menu")?.addEventListener("click", () => {
    const isOpen = $("mobile-drawer")?.classList.contains("is-open");
    if (isOpen) closeMobileDrawer();
    else openMobileDrawer();
  });
  $("btn-drawer-close")?.addEventListener("click", closeMobileDrawer);
  $("mobile-drawer-backdrop")?.addEventListener("click", closeMobileDrawer);

  const brand = document.querySelector(".brand");
  if (brand) {
    brand.addEventListener("click", (e) => {
      e.preventDefault();
      setActivePage("parking");
    });
  }

  $("btn-alert-safety")?.addEventListener("click", () => {
    setActivePage("safety");
  });

  $("btn-align-reject-close")?.addEventListener("click", () => {
    const al = appState.cloud.alignAlert;
    if (al && al.slotId && al.alignment) {
      appState.cloud.dismissedAlertKey = `${al.slotId}:${al.alignment}`;
    }
    appState.cloud.alignAlert = null;
    renderAlignRejectPanel();
  });

  const zoomModal = $("photo-zoom-modal");
  const zoomImg = $("photo-zoom-img");
  $("align-reject-img")?.addEventListener("click", () => {
    const src = $("align-reject-img")?.src;
    if (!src || !zoomModal || !zoomImg) return;
    zoomImg.src = src;
    zoomModal.hidden = false;
  });
  zoomModal?.addEventListener("click", () => {
    zoomModal.hidden = true;
  });
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (zoomModal && !zoomModal.hidden) zoomModal.hidden = true;
      const npop = $("notif-popover");
      if (npop && !npop.hidden) npop.hidden = true;
      closeAuthModal();
      closeMobileDrawer();
    }
  });

  $("btn-theme")?.addEventListener("click", () => {
    applyTheme(isLightTheme() ? "dark" : "light", true);
  });

  // 2. Page 1: Target SoC & Keyboard Arrow Navigation
  document.querySelectorAll("#sel-soc-wrap .soc-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const val = Number(btn.dataset.targetSoc);
      if (![80, 90, 100].includes(val)) return;
      appState.selectedTargetSoc = val;
      const singleLocked = isSingleBayLockMode() && appState.claimedBayIdx !== null;
      const activeBayIdx = singleLocked ? appState.claimedBayIdx : appState.selectedIdx;
      const slot = appState.parking?.slots?.[activeBayIdx];
      if (slot && (slot.occupancy === "CHARGING" || slot.chargeFull)) slot.targetSoc = val;
      showToast(`Mức pin mục tiêu: ${val}%`);
      render();
      centerSelectedElement(btn, { block: "center", inline: "center" });
    });
  });

  function stepSelectableBay(delta) {
    const slots = appState.parking?.slots || [];
    if (!slots.length) return -1;
    let cand = appState.selectedIdx;
    for (let step = 0; step < slots.length; step++) {
      cand = (cand + delta + slots.length) % slots.length;
      if (!isBayLockedOut(cand)) return cand;
    }
    return -1;
  }

  $("bays-grid")?.addEventListener("keydown", (e) => {
    const slots = appState.parking?.slots || [];
    if (!slots.length) return;
    let delta = 0;
    if (e.key === "ArrowRight" || e.key === "ArrowDown") {
      delta = 1;
    } else if (e.key === "ArrowLeft" || e.key === "ArrowUp") {
      delta = -1;
    } else {
      return;
    }
    e.preventDefault();
    const next = stepSelectableBay(delta);
    if (next >= 0) {
      selectBayIndex(next, true);
      bayCardRefs[next]?.btn?.focus();
    }
  });

  $("btn-release-bay")?.addEventListener("click", releaseClaimedBay);

  // 2b. Mobile Bay Carousel (4 số 1-2-3-4, nút mũi tên < >, lướt ngang từng ô) & Gạt chuyển trang trên điện thoại
  document.querySelectorAll("#mobile-bay-nums .bay-num-btn[data-bay-idx]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.dataset.bayIdx);
      if (Number.isFinite(idx)) selectBayIndex(idx, true, true);
    });
  });

  $("btn-bay-prev")?.addEventListener("click", () => {
    const next = stepSelectableBay(-1);
    if (next >= 0) selectBayIndex(next, true);
  });

  $("btn-bay-next")?.addEventListener("click", () => {
    const next = stepSelectableBay(1);
    if (next >= 0) selectBayIndex(next, true);
  });

  const baysGridEl = $("bays-grid");
  if (baysGridEl) {
    let bayScrollTimer = null;
    const syncBayFromScroll = () => {
      if (Date.now() < bayScrollLockUntil) return;
      if (baysGridEl.scrollWidth <= baysGridEl.clientWidth + 10) return;
      const step = baysGridEl.clientWidth + 12;
      if (step <= 0) return;
      const maxIdx = Math.max(0, (appState.parking?.slots?.length || 4) - 1);
      const idx = Math.max(0, Math.min(maxIdx, Math.round(baysGridEl.scrollLeft / step)));
      if (idx !== appState.selectedIdx) {
        selectBayIndex(idx, false);
      }
    };
    baysGridEl.addEventListener(
      "scroll",
      () => {
        if (bayScrollTimer) clearTimeout(bayScrollTimer);
        bayScrollTimer = setTimeout(syncBayFromScroll, 95);
      },
      { passive: true }
    );
    baysGridEl.addEventListener("scrollend", syncBayFromScroll, { passive: true });
  }

  // Gạt trái / phải chuyển trang trên điện thoại (tự loại trừ vùng cuộn ngang như ô đỗ, bảng, canvas)
  const mainEl = $("main-content");
  if (mainEl) {
    let swipeStartX = 0;
    let swipeStartY = 0;
    let swipeIgnored = false;
    mainEl.addEventListener(
      "touchstart",
      (e) => {
        if (window.innerWidth > 768 || e.touches.length !== 1) {
          swipeIgnored = true;
          return;
        }
        const t = e.target;
        const blocked =
          t &&
          typeof t.closest === "function" &&
          Boolean(
            t.closest(
              ".bays-carousel-wrap, #bays-grid, #mobile-bay-nums, .nav-tabs, input, select, textarea, canvas, .table-wrap, .cloud-log-wrap, .photo-zoom-modal"
            )
          );
        swipeIgnored = blocked;
        if (!blocked) {
          swipeStartX = e.touches[0].clientX;
          swipeStartY = e.touches[0].clientY;
        }
      },
      { passive: true }
    );
    mainEl.addEventListener(
      "touchend",
      (e) => {
        if (swipeIgnored || window.innerWidth > 768 || !e.changedTouches?.length) return;
        const dx = e.changedTouches[0].clientX - swipeStartX;
        const dy = e.changedTouches[0].clientY - swipeStartY;
        if (Math.abs(dx) >= 68 && Math.abs(dx) > Math.abs(dy) * 1.65) {
          const allowedPages = getAllowedPages();
          const curIdx = allowedPages.indexOf(appState.activePage);
          if (curIdx >= 0) {
            const nextIdx = dx < 0 ? curIdx + 1 : curIdx - 1;
            if (nextIdx >= 0 && nextIdx < allowedPages.length) {
              setActivePage(allowedPages[nextIdx]);
            }
          }
        }
      },
      { passive: true }
    );
  }

  // 3. Page 2: Camera_Vision LAN Connection Controls
  $("cam-lan-ip")?.addEventListener("input", (e) => {
    appState.camCfg.lanIp = String(e.target.value || "").trim() || defaultLanIp();
    saveCamConfig(appState.camCfg);
  });

  $("cam-token")?.addEventListener("input", (e) => {
    appState.camCfg.token = String(e.target.value || "").trim();
    saveCamConfig(appState.camCfg);
  });

  $("btn-copy-ip")?.addEventListener("click", () => {
    copyText($("cam-lan-ip")?.value || appState.camCfg.lanIp, "IP LAN");
  });

  $("btn-copy-endpoint")?.addEventListener("click", () => {
    copyText($("cam-endpoint")?.value || appState.camCfg.endpoint, "Đường dẫn API");
  });

  $("btn-copy-token")?.addEventListener("click", () => {
    copyText($("cam-token")?.value || appState.camCfg.token, "Token LAN");
  });

  $("btn-toggle-token")?.addEventListener("click", () => {
    const input = $("cam-token");
    const btn = $("btn-toggle-token");
    if (!input || !btn) return;
    const show = input.type === "password";
    input.type = show ? "text" : "password";
    btn.textContent = show ? "Ẩn" : "Hiện";
    btn.setAttribute("aria-pressed", String(show));
  });

  $("btn-gen-token")?.addEventListener("click", () => {
    const nextToken = `sepcs-${randomHex(26)}`; // 32 chars (>= 24 chars)
    appState.camCfg.token = nextToken;
    saveCamConfig(appState.camCfg);
    const input = $("cam-token");
    if (input) input.value = nextToken;
    showToast("Đã tạo Token LAN mới (32 ký tự)");
  });

  // 3b. Page 2: Universal ESP32 / ESP8266 Config Controls
  document.querySelectorAll("button[data-hw-board]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextBoard = btn.dataset.hwBoard === "esp8266" ? "esp8266" : "esp32";
      appState.hwCfg.board = nextBoard;
      saveHwConfig(appState.hwCfg);
      const prof = getBoardProfile();
      showToast(`Đã chọn bo mạch ${prof.label} (${prof.adcBits}-bit · ${prof.pins.relay}/${prof.pins.fan}/${prof.pins.gate})`);
      render();
      centerSelectedElement(btn, { block: "center", inline: "center" });
    });
  });

  document.querySelectorAll("button[data-hw-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const nextMode = btn.dataset.hwMode;
      if (!["auto", "server", "direct", "mqtt"].includes(nextMode)) return;
      appState.hwCfg.mode = nextMode;
      saveHwConfig(appState.hwCfg);
      detachSseStream();
      if (nextMode !== "mqtt") disconnectEmqxMqtt(true);
      appState.hwLink.status = "idle";
      appState.hwLink.lastError = "";
      const labelMap = {
        auto: "Tự động (LAN / Offline)",
        server: "Qua máy chủ SEPCS (server.cjs)",
        direct: `Trực tiếp ${getBoardProfile().label} (Wi-Fi LAN)`,
        mqtt: "EMQX Cloud (MQTT over WebSocket TLS)",
      };
      showToast(`Chế độ kết nối: ${labelMap[nextMode]}`);
      render();
      centerSelectedElement(btn, { block: "center", inline: "center" });
    });
  });

  // 3c. Page 2: EMQX Cloud & Supabase Controls
  const syncCloudInputsToState = () => {
    appState.cloudCfg.mqttUrl = String($("mqtt-url")?.value || "").trim();
    appState.cloudCfg.mqttPrefix =
      String($("mqtt-prefix")?.value || "sepcs/v1/lot1").trim().replace(/^\/+|\/+$/g, "") || "sepcs/v1/lot1";
    appState.cloudCfg.mqttUser = String($("mqtt-user")?.value || "").trim();
    appState.cloudCfg.mqttPass = String($("mqtt-pass")?.value || "");
    appState.cloudCfg.sbUrl = String($("sb-url")?.value || "").trim().replace(/\/+$/, "");
    appState.cloudCfg.sbKey = String($("sb-key")?.value || "").trim();
    const pinVal = String($("cloud-pin")?.value || "").trim();
    appState.cloudCfg.controlPin = pinVal;
    if (pinVal) {
      appState.cloudCfg.pinHash = hashPin(pinVal);
    } else if (document.activeElement === $("cloud-pin")) {
      appState.cloudCfg.pinHash = "";
      appState.cloud.pinUnlocked = false;
    }
    saveCloudConfig(appState.cloudCfg);
  };

  ["mqtt-url", "mqtt-prefix", "mqtt-user", "mqtt-pass", "sb-url", "sb-key", "cloud-pin"].forEach((id) => {
    $(id)?.addEventListener("input", syncCloudInputsToState);
  });

  const toggleSecretField = (inputId, btnId) => {
    const inp = $(inputId);
    const btn = $(btnId);
    if (!inp || !btn) return;
    const show = inp.type === "password";
    inp.type = show ? "text" : "password";
    btn.textContent = show ? "Ẩn" : "Hiện";
  };

  $("btn-toggle-mqtt-pass")?.addEventListener("click", () => toggleSecretField("mqtt-pass", "btn-toggle-mqtt-pass"));
  $("btn-toggle-sb-key")?.addEventListener("click", () => toggleSecretField("sb-key", "btn-toggle-sb-key"));

  $("btn-mqtt-connect")?.addEventListener("click", () => {
    syncCloudInputsToState();
    appState.hwCfg.mode = "mqtt";
    saveHwConfig(appState.hwCfg);
    appState.simOverrideActive = false;
    connectEmqxMqtt(true);
  });

  $("btn-mqtt-disconnect")?.addEventListener("click", () => disconnectEmqxMqtt(false));

  $("btn-copy-mqtt-topic")?.addEventListener("click", () => {
    const p = appState.cloudCfg.mqttPrefix || "sepcs/v1/lot1";
    copyText(`${p}/status | ${p}/control | ${p}/lwt | ${p}/camera`, "Topic MQTT");
  });

  $("btn-sb-sync")?.addEventListener("click", async () => {
    syncCloudInputsToState();
    await syncSupabaseHistory(true);
  });

  $("btn-sb-push")?.addEventListener("click", async () => {
    syncCloudInputsToState();
    await pushCurrentSnapshotToSupabase(true);
  });

  $("btn-share-link")?.addEventListener("click", () => {
    syncCloudInputsToState();
    const url = buildGroupShareUrl();
    copyText(url, "Link chia sẻ nhóm (đã gắn sẵn Cloud)");
  });

  $("btn-ctl-pin-unlock")?.addEventListener("click", () => {
    const typed = String($("ctl-pin-input")?.value || "").trim();
    const targetHash = appState.cloudCfg.pinHash || hashPin(appState.cloudCfg.controlPin);
    if (typed && hashPin(typed) === targetHash) {
      appState.cloud.pinUnlocked = true;
      if ($("ctl-pin-input")) $("ctl-pin-input").value = "";
      showToast("Đã mở khóa điều khiển cho phiên này");
      render();
    } else {
      showToast("Mã PIN không đúng", "err");
    }
  });

  $("esp-host-input")?.addEventListener("input", (e) => {
    const val = String(e.target.value || "").trim();
    if (appState.hwCfg.mode === "direct") {
      appState.hwCfg.directHost = val;
      saveHwConfig(appState.hwCfg);
    } else {
      appState.camCfg.lanIp = val || defaultLanIp();
      saveCamConfig(appState.camCfg);
    }
  });

  const triggerEspConnect = async () => {
    const val = String($("esp-host-input")?.value || "").trim();
    if (appState.hwCfg.mode === "direct") {
      if (!val) {
        showToast("Vui lòng nhập địa chỉ IP mạch ESP (vd: 192.168.1.55)", "warn");
        return;
      }
      appState.hwCfg.directHost = val;
      saveHwConfig(appState.hwCfg);
    } else {
      if (val) {
        appState.camCfg.lanIp = val;
        saveCamConfig(appState.camCfg);
      }
      if (appState.hwCfg.mode === "auto" && val && window.location.protocol === "file:") {
        appState.hwCfg.mode = "server";
        saveHwConfig(appState.hwCfg);
      }
    }
    appState.simOverrideActive = false;
    await refresh(true);
  };

  $("btn-esp-test")?.addEventListener("click", triggerEspConnect);
  $("btn-esp-apply")?.addEventListener("click", triggerEspConnect);

  $("btn-copy-esp-ep")?.addEventListener("click", () => {
    copyText($("esp-endpoint-preview")?.value || "", "Đường dẫn API ESP");
  });

  // 4. Page 3: Actuator Controls (PIN-guarded if Group PIN is configured)
  $("btn-gate-open")?.addEventListener("click", () => {
    if (!guardControlPin()) return;
    const tele = getTelemetry();
    if (tele.latched || appState.pcccAlarm) {
      showToast("Đang có cháy — Barie đã cưỡng bức MỞ thoát hiểm (0°)", "warn");
      return;
    }
    appState.actuators.gateD13 = "OPEN";
    if (appState.parking?.protection) appState.parking.protection.servoD13 = "OPEN";
    sendHardwareCommand({ gate: "OPEN" });
    showToast(`Đã mở Barie cổng ${getBoardProfile().pins.gate} (0°)`);
    render();
  });

  $("btn-gate-close")?.addEventListener("click", () => {
    if (!guardControlPin()) return;
    const tele = getTelemetry();
    if (tele.latched || appState.pcccAlarm) {
      showToast("Từ chối đóng! Đang có cháy — Barie bị khóa MỞ thoát hiểm (0°)", "err");
      return;
    }
    appState.actuators.gateD13 = "CLOSED";
    if (appState.parking?.protection) appState.parking.protection.servoD13 = "CLOSED";
    sendHardwareCommand({ gate: "CLOSED" });
    showToast(`Đã đóng Barie cổng ${getBoardProfile().pins.gate} (90°)`);
    render();
  });

  $("btn-relay-reset")?.addEventListener("click", () => {
    if (!guardControlPin()) return;
    handleSafetyReset();
  });
  $("btn-relay-arm")?.addEventListener("click", () => {
    if (!guardControlPin()) return;
    handleSafetyArm();
  });
  $("btn-relay-trip")?.addEventListener("click", () => {
    if (!guardControlPin()) return;
    handleEmergencyTrip(`Đã ngắt khẩn Relay ${getBoardProfile().pins.relay} & mở Barie thoát hiểm`);
  });

  document.querySelectorAll("button[data-fan-level]").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (!guardControlPin()) return;
      const lvl = Number(btn.dataset.fanLevel);
      if (![0, 25, 50, 75, 100].includes(lvl)) return;
      const safetyMin = getAutoFanLevel(getTelemetry());
      if (lvl < safetyMin) {
        showToast(`Sự cố đang yêu cầu Quạt ${getBoardProfile().pins.fan} tối thiểu ${safetyMin}%`, "warn");
        return;
      }
      appState.actuators.fanD4 = lvl > 0 ? "ON" : "OFF";
      appState.actuators.fanLevel = lvl;
      mutateDemoTelemetry((_d, t) => {
        t.controller.fan_request = lvl > 25;
      });
      sendHardwareCommand({ fanLevel: lvl });
      showToast(`Đã đặt Quạt hút ${getBoardProfile().pins.fan} mức ${fanLevelLabel(lvl)}`);
      render();
      centerSelectedElement(btn, { block: "center", inline: "center" });
    });
  });

  $("btn-buzzer-toggle")?.addEventListener("click", () => {
    if (!guardControlPin()) return;
    const nextOn = appState.actuators.buzzerD33 !== "ON";
    appState.actuators.buzzerD33 = nextOn ? "ON" : "OFF";
    mutateDemoTelemetry((_d, t) => {
      t.controller.buzzer_request = nextOn;
    });
    sendHardwareCommand({ buzzer: nextOn ? "ON" : "OFF" });
    showToast(
      nextOn ? `Đã bật Còi báo ${getBoardProfile().pins.buzzer}` : `Đã tắt Còi báo ${getBoardProfile().pins.buzzer}`,
      nextOn ? "warn" : ""
    );
    render();
  });

  // 5. Page 4: Safety 2-Step Recovery, Cloud Sync & CSV Export
  $("saf-btn-reset")?.addEventListener("click", () => {
    if (!guardControlPin()) return;
    handleSafetyReset();
  });
  $("saf-btn-arm")?.addEventListener("click", () => {
    if (!guardControlPin()) return;
    handleSafetyArm();
  });
  $("btn-saf-export-csv")?.addEventListener("click", () => exportHistoryCsv());
  $("btn-saf-sync-sb")?.addEventListener("click", () => syncSupabaseHistory(true));

  // 6. Page 6: Simulation Controls (Camera_Vision Parity)
  document.querySelectorAll(".seg-btn[data-sim-slot]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const val = btn.dataset.simSlot;
      if (!val) return;
      appState.simTargetSlot = val;
      appState.simLogText =
        val === "all"
          ? "Đang chọn mục tiêu mô phỏng: Tất cả 4 ô (A01–A04)."
          : `Đang chọn mục tiêu mô phỏng: Ô ${val} (A0${val}).`;
      renderSimulatePage(getTelemetry(), getCameraInfo());
      centerSelectedElement(btn, { block: "center", inline: "center" });
    });
  });

  document.querySelectorAll("button[data-sim-align]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const mode = btn.dataset.simAlign;
      if (mode) applySimAlignment(mode);
      centerSelectedElement(btn, { block: "center", inline: "center" });
    });
  });

  document.querySelectorAll("button[data-sim-cable]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const cable = btn.dataset.simCable;
      if (cable) applySimCable(cable);
      centerSelectedElement(btn, { block: "center", inline: "center" });
    });
  });

  document.querySelectorAll("button[data-sim-thermal]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const level = btn.dataset.simThermal;
      if (level) applySimThermal(level);
      centerSelectedElement(btn, { block: "center", inline: "center" });
    });
  });

  document.querySelectorAll("button[data-sim-unit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const raw = btn.dataset.simUnit || "";
      const [kind, status] = raw.split(":");
      if (kind && status) applySimUnitConn(kind, status);
      centerSelectedElement(btn, { block: "center", inline: "center" });
    });
  });

  document.querySelectorAll("button[data-sim-gas]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const level = btn.dataset.simGas;
      if (level) applySimGas(level);
      centerSelectedElement(btn, { block: "center", inline: "center" });
    });
  });

  document.querySelectorAll("button[data-sim-lot]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const raw = btn.dataset.simLot || "";
      const [kind, status] = raw.split(":");
      if (kind && status) applySimLotConn(kind, status);
      centerSelectedElement(btn, { block: "center", inline: "center" });
    });
  });

  // 6b. Admin-only Test Popup Notification inside Simulate tab
  document.querySelectorAll("button[data-sim-notif]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      if (!isAdminUser()) {
        showToast("Chức năng gửi thử thông báo chỉ dành cho tài khoản Admin", "warn");
        return;
      }
      const kind = String(btn.dataset.simNotif || "warn");
      const targetSlot = appState.simTargetSlot === "all" ? "ALL" : `A0${appState.simTargetSlot || "1"}`;
      const slotLabel = targetSlot === "ALL" ? "Toàn bãi" : `Ô ${targetSlot}`;
      const presetMap = {
        err: {
          title: "PCCC · Quá nhiệt / Khí gas",
          body: `Thử nghiệm P0 tại ${slotLabel}: đã cắt Relay tổng & mở Barie thoát hiểm.`,
          severity: "err",
        },
        ok: {
          title: "Sạc đầy pin · Đã tự ngắt sạc",
          body: `Thử nghiệm hoàn tất tại ${slotLabel}: pin đạt mục tiêu, ngắt sạc an toàn.`,
          severity: "ok",
        },
        warn: {
          title: "Cảnh báo · Quá nhiệt / Đỗ lệch",
          body: `Thử nghiệm cảnh báo tại ${slotLabel}: thông báo HUD & hệ điều hành hoạt động tốt.`,
          severity: "warn",
        },
      };
      const p = presetMap[kind] || presetMap.warn;
      if (getBrowserNotifPermission() === "default") {
        await requestBrowserNotificationPermission(false).catch(() => false);
      }
      pushPopupNotification({
        key: `admin_sim_test_${kind}_${Date.now()}`,
        title: p.title,
        body: p.body,
        severity: p.severity,
        slotId: targetSlot,
        force: true,
      });
      appState.simLogText = `Admin đã gửi thử thông báo Popup (${p.severity.toUpperCase()}) tới ${slotLabel}.`;
      if ($("sim-log-line")) $("sim-log-line").textContent = appState.simLogText;
      centerSelectedElement(btn, { block: "center", inline: "center" });
    });
  });

  $("btn-sim-pccc")?.addEventListener("click", () => toggleSimPccc());
  $("btn-sim-exit")?.addEventListener("click", () => exitSimulation());

  // Global Escape & Resize
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape" && $("toast") && !$("toast").hidden) {
      $("toast").hidden = true;
    }
  });

  window.addEventListener("resize", () => drawVisibleCanvases());
}

/* ==================== LIVE LOOPS ==================== */
function startLiveLoops() {
  // 750ms Sparkline Animation Loop
  setInterval(() => {
    if (document.hidden || !appState.parking) return;
    const tele = getTelemetry();
    if (!tele.online) {
      drawVisibleCanvases(tele);
      return;
    }
    appState.spark.phase += 0.45;
    const isLiveReal = Boolean(tele.hwOnline && !appState.simOverrideActive);
    // Chế độ phần cứng thật: vẽ đúng 100% số đo thật, KHÔNG cộng sóng sin giả!
    const rippleT = appState.reducedMotion || isLiveReal ? 0 : Math.sin(appState.spark.phase) * 0.14;
    const rippleG = appState.reducedMotion || isLiveReal ? 0 : Math.cos(appState.spark.phase * 0.8) * 0.35;

    let nextT = null;
    if (tele.tempOk && tele.temp !== null) {
      const prevT = appState.spark.temps[appState.spark.temps.length - 1];
      const baseT = prevT != null ? prevT : tele.temp;
      nextT = Number((baseT + (tele.temp - baseT) * 0.35 + rippleT).toFixed(2));
    }
    let nextG = null;
    if (tele.gasOk && tele.gas !== null) {
      const prevG = appState.spark.gases[appState.spark.gases.length - 1];
      const baseG = prevG != null ? prevG : tele.gas;
      nextG = Number(Math.max(0, Math.min(100, baseG + (tele.gas - baseG) * 0.35 + rippleG)).toFixed(1));
    }
    pushSparkPoint(nextT, nextG);
    pushBayHistoryStep(tele, !isLiveReal);
    drawVisibleCanvases(tele);
  }, 750);

  // 250ms Phase-Accurate Countdown Smoother (chỉ render khi giây thực sự đổi — mượt 1s không giật pha)
  setInterval(() => {
    if (!appState.parking || !Array.isArray(appState.parking.slots) || appState.simOverrideActive) return;
    const tele = getTelemetry();
    if (!tele.hwOnline || !Array.isArray(appState.hwLink.confirmSec)) return;
    const confTarget = Number(appState.hwLink.confirmTargetSec || 30);
    const nowMs = Date.now();
    let changed = false;
    appState.parking.slots.forEach((slot, idx) => {
      const baseSec = Number(appState.hwLink.confirmBaseSec?.[idx] || 0);
      const baseAt = Number(appState.hwLink.confirmUpdatedAt?.[idx] || 0);
      if (slot.occupancy === "EMPTY" && baseSec > 0 && baseSec < confTarget && baseAt > 0) {
        const elapsedMs = nowMs - baseAt;
        if (elapsedMs >= 1000 && elapsedMs < 4000) {
          const extraSec = Math.min(2, Math.floor(elapsedMs / 1000));
          const nextSec = Math.min(confTarget - 1, baseSec + extraSec);
          if (nextSec > Number(appState.hwLink.confirmSec[idx] || 0)) {
            appState.hwLink.confirmSec[idx] = nextSec;
            changed = true;
          }
        }
      }
    });
    if (changed) render();
  }, 250);

  // 1000ms Timers, 5s Recovery Stability, Charging SoC Progression
  setInterval(() => {
    if (!appState.parking || !Array.isArray(appState.parking.slots)) return;
    appState.tickCount += 1;
    const tele = getTelemetry();
    let dirty = false;

    if (!tele.online) {
      appState.offlineElapsedSec += 1;
      dirty = true;
    }

    if ((appState.standalone || appState.simOverrideActive) && tele.online && !appState.pcccAlarm) {
      const ctrl = appState.safety?.demo?.telemetry?.controller;
      const sens = appState.safety?.demo?.telemetry?.sensors;
      if (ctrl && sens && sens.temp_ok && sens.gas_ok && (sens.temperature === null || sens.temperature < 40) && sens.gas < 40) {
        const elapsed = Date.now() - appState.localSafeSince;
        const nextWait = Math.max(0, 5000 - elapsed);
        const nextSafe = elapsed >= 5000;
        if (ctrl.safe_for_reset !== nextSafe || ctrl.reset_wait_ms !== nextWait) {
          ctrl.safe_for_reset = nextSafe;
          ctrl.reset_wait_ms = nextWait;
          dirty = true;
        }
      }
    }

    // Tự đồng bộ trạng thái Camera quá hạn (>12s mất nhịp tim) để không báo xanh ảo
    if (appState.hwCfg?.mode === "mqtt" && !appState.simOverrideActive && appState.cam) {
      const freshNow = isRealCameraFresh();
      if (appState.cam.cameraFresh !== freshNow) {
        appState.cam.cameraFresh = freshNow;
        if (!freshNow) appState.hwLink.camOccluded = false;
        dirty = true;
      }
    }

    const allowLocalSimTick = Boolean(appState.standalone || appState.simOverrideActive);
    appState.parking.slots.forEach((slot) => {
      if (slot.occupancy === "RESERVED" && slot.reservedRemainingSec > 0) {
        slot.reservedRemainingSec = Math.max(0, slot.reservedRemainingSec - 1);
        if (slot.reservedRemainingSec === 0) {
          slot.occupancy = "EMPTY";
          slot.alignment = "NONE";
          slot.cableState = "NONE";
          slot.chargeFull = false;
          appState.lastActionSig = "";
        }
        dirty = true;
      }
      const power = computeBayPower(slot, tele);
      // Chỉ tự tăng % pin & tự ngắt đầy trong chế độ Mô phỏng — KHÔNG can thiệp mạch ESP32 thật!
      if (allowLocalSimTick && slot.occupancy === "CHARGING" && tele.online && power.watts > 0) {
        const cap = slot.targetSoc || 100;
        if (slot.soc < cap && appState.tickCount % 3 === 0) {
          slot.soc = Math.min(cap, Number(slot.soc || 0) + 1);
          dirty = true;
        }
        if (slot.soc >= cap) {
          slot.soc = cap;
          slot.chargeFull = true;
          slot.occupancy = "PARKED";
          slot.cableState = "CONNECTED";
          slot.stopReason = null;
          recordUserChargeStop(slot, "TARGET_REACHED");
          syncCameraFromSlots();
          syncA01LoadState(tele);
          pushBayHistoryStep(getTelemetry(), false);
          appState.lastActionSig = "";
          showToast(`Ô ${slot.id} đã sạc đầy ${cap}% · Tự ngắt điện`);
          dirty = true;
        }
      }
    });

    if (appState.tickCount % 5 === 0) {
      recordHistorySample(tele);
    }
    if (appState.tickCount % 30 === 0 && hasSupabaseConfig() && !document.hidden) {
      syncSupabaseHistory(false);
    }

    if (dirty) render();
  }, 1000);

  // 1500ms Live Hardware / Server Sync Loop (Zero calls when file:/// auto offline)
  setInterval(async () => {
    if (document.hidden || appState.pollInFlight || appState.hwLink.blynkActive) return;
    const mode = appState.hwCfg?.mode || "auto";
    if (mode === "mqtt") return; // EMQX Cloud pushes realtime over WebSocket
    const shouldPoll =
      mode === "direct" ||
      mode === "server" ||
      (mode === "auto" && !appState.standalone && window.location.protocol !== "file:");
    if (!shouldPoll) return;
    appState.pollInFlight = true;
    try {
      await refresh(false);
    } finally {
      appState.pollInFlight = false;
    }
  }, 1500);
}

/* ==================== BOOT ==================== */
const initialRequestedPage = (window.location.hash || "").replace(/^#/, "").trim().toLowerCase();
applySharedUrlConfig();
applyTheme(appState.theme, false);
applyRoleVisibility();
registerNotificationServiceWorker();
renderNotificationCenter();
setActivePage(parseInitialPage());
bindEvents();
initBlynkBridge();
Promise.resolve(refresh(false)).then(() => {
  restoreClaimedBay();
  render();
});
restoreClaimedBay();
Promise.resolve(restoreAuthSession()).then(() => {
  if (initialRequestedPage && getAllowedPages().includes(initialRequestedPage)) {
    setActivePage(initialRequestedPage);
  }
});
if (hasSupabaseConfig()) {
  syncSupabaseHistory(false);
}
startLiveLoops();
