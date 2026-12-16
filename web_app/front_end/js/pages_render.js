/* ============================================================================
 * SEPCS Web App — Front-End Module 2/3: Page Renderers (8-Page SPA)
 * ============================================================================
 * Chịu trách nhiệm:
 * - Render thanh trạng thái toàn cục & banner cảnh báo (renderGlobal)
 * - Render chi tiết các trang: Bãi đỗ, Cảm biến, Điều khiển, An toàn, Mô phỏng
 * - Hàm điều phối render tổng `render()`
 * ============================================================================ */
"use strict";

/* ==================== RENDER: GLOBAL HEADER & ALERT ==================== */
function hasLiveStationFeed() {
  if (appState.standalone || appState.simOverrideActive) return true;
  if (appState.cloud?.adminFeedActive && Date.now() - Number(appState.cloud.adminFeedAt || 0) < 60000) return true;
  if (isRealCameraFresh()) return true;
  if (appState.cloud?.mqttLwt === "online") return true;
  const syncAge = appState.hwLink?.lastSyncAt ? Date.now() - appState.hwLink.lastSyncAt : Infinity;
  return syncAge < 20000;
}

function clearAdminFeedBroadcast() {
  const client = appState.cloud?.mqttClient;
  if (!client || !client.isConnected()) return;
  const prefix = appState.cloudCfg?.mqttPrefix || "sepcs/v1/lot1";
  appState.cloud.lastAdminBroadcastSig = "";
  try {
    client.publish(`${prefix}/admin_feed`, JSON.stringify({ active: false, ts: Date.now() }), 1, true);
  } catch (_) {}
}

function broadcastAdminFeedIfNeeded(tele) {
  if (!isAdminUser() || !appState.simOverrideActive) return;
  const client = appState.cloud?.mqttClient;
  if (!client || !client.isConnected()) return;
  const slots = (appState.parking?.slots || []).map((s) => ({
    id: s.id,
    occupancy: s.occupancy,
    soc: Math.round(Number(s.soc) || 0),
    targetSoc: Math.round(Number(s.targetSoc) || 100),
    temperature: Number.isFinite(Number(s.temperature)) ? Number(Number(s.temperature).toFixed(1)) : 25.0,
    alignment: s.alignment || "NONE",
    cableState: s.cableState || "NONE",
    tempSensorOk: s.tempSensorOk !== false,
    ultraSensorOk: s.ultraSensorOk !== false,
  }));
  const payload = {
    active: true,
    ts: Date.now(),
    slots,
    fanLevel: getEffectiveFanLevel(tele),
    gas: Math.round(Number(tele.gas) || 0),
    gasOk: tele.gasOk !== false,
    temp: tele.temp != null ? Number(Number(tele.temp).toFixed(1)) : null,
    fsmState: tele.fsmState || "NORMAL",
    latched: Boolean(tele.latched),
    pcccAlarm: Boolean(appState.pcccAlarm),
    relayD22: appState.actuators.relayD22,
    gateD13: appState.actuators.gateD13,
  };
  const sig = JSON.stringify({ ...payload, ts: 0 });
  const now = Date.now();
  if (sig === appState.cloud.lastAdminBroadcastSig && now - appState.cloud.lastAdminBroadcastAt < 15000) return;
  if (now - appState.cloud.lastAdminBroadcastAt < 350) return;
  appState.cloud.lastAdminBroadcastSig = sig;
  appState.cloud.lastAdminBroadcastAt = now;
  const prefix = appState.cloudCfg?.mqttPrefix || "sepcs/v1/lot1";
  try {
    client.publish(`${prefix}/admin_feed`, JSON.stringify(payload), 1, true);
  } catch (_) {}
}

function computeStationStatusSummary(tele, liveFeed, faultedCnt) {
  if (!liveFeed) {
    return { text: "Chờ kết nối", valTone: "is-warn", boxTone: "is-warn" };
  }
  if (appState.pcccAlarm) {
    return { text: "Báo động PCCC", valTone: "is-err", boxTone: "is-err" };
  }
  if (!tele.online) {
    return { text: "Mất kết nối", valTone: "is-warn", boxTone: "is-warn" };
  }
  if (tele.isFault) {
    return { text: "Lỗi cảm biến", valTone: "is-err", boxTone: "is-err" };
  }
  if (tele.isAlarm) {
    return { text: "Đã ngắt điện", valTone: "is-err", boxTone: "is-err" };
  }
  if (tele.fsmState === "STOPPED") {
    return { text: "Chờ bật điện", valTone: "is-warn", boxTone: "is-warn" };
  }
  if (tele.isWarn || faultedCnt > 0 || isCameraOccluded()) {
    return { text: "Cảnh báo", valTone: "is-warn", boxTone: "is-warn" };
  }
  return { text: "An toàn", valTone: "is-nv", boxTone: "" };
}

function renderGlobal(tele) {
  renderAlignRejectPanel();
  const occBanner = $("cam-occluded-banner");
  if (occBanner) {
    const occ = isCameraOccluded();
    occBanner.hidden = !occ;
    if (occ && $("cam-occluded-msg")) {
      const slotsAll = appState.parking?.slots || [];
      const kept = slotsAll.filter((s) => s.occupancy === "CHARGING").map((s) => s.id);
      const blocked = slotsAll.filter((s) => s.occludedBlocked).map((s) => s.id);
      const parts = ["Camera AI đang bị che khuất (Fail-Safe):"];
      parts.push(kept.length ? `Giữ nguyên xe đang sạc (${kept.join(", ")}).` : "Không cắt nguồn xe đã duyệt.");
      parts.push(
        blocked.length
          ? `Đang chặn cấp sạc mới tại ${blocked.join(", ")} cho tới khi hết che.`
          : "Tạm chặn cấp sạc cho xe mới vào cho tới khi ống kính hết che."
      );
      $("cam-occluded-msg").textContent = parts.join(" ");
    }
  }
  const slots = appState.parking?.slots || [];
  const freeCnt = slots.filter((s) => s.occupancy === "EMPTY").length;
  const faultedCnt = getFaultedSlots().length;
  const liveFeed = hasLiveStationFeed();
  const stSum = computeStationStatusSummary(tele, liveFeed, faultedCnt);

  const liveEl = $("nav-live");
  const liveText = $("nav-live-text");
  setStateClass(
    liveEl,
    "live-status",
    !liveFeed || !tele.online
      ? "is-warn"
      : tele.isAlarm
        ? "is-err"
        : tele.isWarn || faultedCnt > 0
          ? "is-warn"
          : ""
  );
  if (liveText) {
    liveText.textContent = !liveFeed
      ? "Chờ kết nối trạm"
      : appState.pcccAlarm
        ? "Báo động PCCC"
        : !tele.online
          ? "Mất Wi-Fi"
          : tele.isFault
            ? faultedCnt === 0 && !tele.gasOk
              ? "Lỗi cảm biến khí MQ-135"
              : "Lỗi CB 4/4 · Nghiêm trọng"
            : tele.isAlarm
              ? "Đã ngắt điện"
              : tele.fsmState === "STOPPED"
                ? "Chờ bật điện"
                : tele.isWarn
                  ? tele.temp !== null
                    ? `Cảnh báo · ${tele.temp.toFixed(1)} °C`
                    : `Cảnh báo · Khí ${Math.round(tele.gas || 0)}%`
                  : faultedCnt > 0
                    ? `An toàn · ${faultedCnt}/4 ô khóa CB`
                    : `An toàn · ${freeCnt}/4 trống`;
  }
  if ($("ab-free")) {
    $("ab-free").textContent = liveFeed ? `${freeCnt}/4` : "--/4";
  }
  if ($("ab-state")) {
    $("ab-state").textContent = stSum.text;
    setStateClass($("ab-state"), "kpi-val", stSum.valTone);
  }
  if ($("btn-alert-safety")) {
    $("btn-alert-safety").hidden = !isAdminUser();
  }

  const alertBar = $("alert-bar");
  if (alertBar) {
    alertBar.hidden = !tele.isAlarm && !appState.pcccAlarm;
    if (!alertBar.hidden) {
      const admin = isAdminUser();
      const tag = $("alert-tag");
      const msg = $("alert-msg");
      const relayPin = getBoardProfile().pins.relay || "D22";
      const gasAdcMax = Number(appState.hwLink?.adcMax) || getBoardProfile().adcMax || 3700;
      const gasFireThresh = gasAdcMax <= 3800 ? 3350 : 3900;
      if (appState.pcccAlarm) {
        if (tag) tag.textContent = "BÁO ĐỘNG PCCC";
        if (msg) {
          msg.textContent = admin
            ? `Nguy cơ cháy nổ pin EV — đã ngắt Relay ${relayPin}, mở Barie thoát hiểm (0°), bật quạt 100% & còi.`
            : "Cảnh báo PCCC khẩn cấp — Trạm đã tự động ngắt toàn bộ nguồn sạc và mở cổng thoát hiểm. Vui lòng giữ khoảng cách an toàn.";
        }
      } else if (tele.isFault) {
        if (faultedCnt === 0 && !tele.gasOk) {
          if (tag) tag.textContent = admin ? "LỖI CẢM BIẾN KHÍ MQ-135" : "TẠM NGƯNG TRẠM SẠC";
          if (msg) {
            msg.textContent = admin
              ? "Cảm biến khí MQ-135 mất tín hiệu — đã ngắt điện an toàn để kiểm tra."
              : "Trạm sạc đang tạm ngưng để kiểm tra kỹ thuật cảm biến. Vui lòng chờ nhân viên vận hành xử lý.";
          }
        } else {
          if (tag) tag.textContent = admin ? "LỖI CẢM BIẾN 4/4 Ô" : "TẠM NGƯNG TRẠM SẠC";
          if (msg) {
            msg.textContent = admin
              ? "Tất cả các ô đều lỗi cảm biến — nguy hiểm nghiêm trọng, đã ngắt điện & yêu cầu sửa chữa."
              : "Trạm sạc đang tạm ngưng để kiểm tra kỹ thuật cảm biến. Vui lòng chờ nhân viên vận hành xử lý.";
          }
        }
      } else if (tele.gasOk && tele.gas >= 95) {
        if (tag) tag.textContent = admin ? "P0 · RÒ KHÍ / CHÁY" : "CẢNH BÁO KHÍ / CHÁY";
        if (msg) {
          msg.textContent = admin
            ? `Khí ${Math.round(tele.gas)}% (≥95% / ${gasFireThresh} ADC) — đã tự ngắt Relay ${relayPin} & cưỡng bức mở Barie thoát hiểm (0°).`
            : "Phát hiện nồng độ khí bất thường — Trạm đã tự động ngắt nguồn sạc và bật thông gió khẩn cấp. Vui lòng rời khỏi khu vực sạc.";
        }
      } else if (tele.tempOk && tele.temp >= 60) {
        if (tag) tag.textContent = admin ? "P0 · QUÁ NHIỆT" : "CẢNH BÁO QUÁ NHIỆT";
        if (msg) {
          msg.textContent = admin
            ? `Nhiệt độ ${tele.temp.toFixed(1)} °C (≥60°C) — đã tự ngắt Relay ${relayPin} & mở Barie thoát hiểm (0°).`
            : "Phát hiện quá nhiệt bất thường — Trạm đã tự động ngắt nguồn sạc để bảo vệ xe. Vui lòng chờ kỹ thuật viên kiểm tra.";
        }
      } else {
        if (tag) tag.textContent = "ĐÃ NGẮT ĐIỆN";
        if (msg) {
          msg.textContent = admin
            ? tele.safeForReset
              ? "Đã an toàn — vào mục An toàn thực hiện Bước 1 → Bước 2 để bật điện."
              : "Đã ngắt khẩn cấp và khóa an toàn."
            : tele.safeForReset
              ? "Hệ thống đã trở lại an toàn — Đang chờ nhân viên vận hành xác nhận để cấp điện sạc lại."
              : "Trạm sạc đang tạm ngắt điện để đảm bảo an toàn — Vui lòng chờ nhân viên vận hành kiểm tra.";
        }
      }
    }
  }

  const board = getBoardProfile();
  const pins = board.pins;
  if ($("ctl-gate-title")) $("ctl-gate-title").textContent = `Barie cổng · ${pins.gate}`;
  if ($("ctl-relay-title")) $("ctl-relay-title").textContent = `Relay tổng · ${pins.relay}`;
  if ($("ctl-fan-title")) $("ctl-fan-title").textContent = `Quạt hút · ${pins.fan}`;
  if ($("ctl-buzzer-title")) $("ctl-buzzer-title").textContent = `Còi báo · ${pins.buzzer}`;
  if ($("act-relay-name")) $("act-relay-name").textContent = `Relay ${pins.relay}`;
  if ($("act-fan-name")) $("act-fan-name").textContent = `Quạt ${pins.fan}`;
  if ($("act-buzzer-name")) $("act-buzzer-name").textContent = `Còi ${pins.buzzer}`;
  if ($("act-gate-name")) $("act-gate-name").textContent = `Barie ${pins.gate}`;
  if ($("sim-esp-name")) $("sim-esp-name").textContent = board.label;
}

/* ==================== RENDER: PAGE 1 (BÃI ĐỖ) ==================== */
function ensureBayCard(grid, idx) {
  if (bayCardRefs[idx]) return bayCardRefs[idx];

  const btn = document.createElement("button");
  btn.type = "button";
  btn.setAttribute("role", "option");

  const head = document.createElement("div");
  head.className = "bay-head";
  const idGroup = document.createElement("div");
  idGroup.className = "bay-id-group";
  const idEl = document.createElement("span");
  idEl.className = "bay-id";
  const hwTag = document.createElement("span");
  hwTag.className = "bay-hw-tag";
  idGroup.append(idEl, hwTag);

  const stEl = document.createElement("span");
  stEl.className = "bay-status";
  head.append(idGroup, stEl);

  const mid = document.createElement("div");
  mid.className = "bay-mid";
  const car = document.createElement("div");
  car.className = "bay-car";
  car.setAttribute("aria-hidden", "true");

  const meta = document.createElement("div");
  meta.className = "bay-meta";
  const env = document.createElement("div");
  env.className = "bay-env mono";
  meta.append(env);
  mid.append(car, meta);

  const foot = document.createElement("div");
  foot.className = "bay-foot";
  const footRow = document.createElement("div");
  footRow.className = "bay-foot-row";
  const stageEl = document.createElement("span");
  stageEl.className = "bay-stage";
  const socSpan = document.createElement("span");
  socSpan.className = "bay-soc mono";
  footRow.append(stageEl, socSpan);
  const bar = document.createElement("div");
  bar.className = "charge-bar";
  bar.setAttribute("aria-hidden", "true");
  const fill = document.createElement("div");
  fill.className = "charge-bar-fill";
  bar.append(fill);
  foot.append(footRow, bar);

  btn.append(head, mid, foot);
  btn.addEventListener("click", () => {
    selectBayIndex(idx, true, true);
  });

  grid.append(btn);
  const ref = { btn, idEl, hwTag, stEl, car, env, foot, stageEl, bar, fill, socSpan, lastEvSig: "" };
  bayCardRefs[idx] = ref;
  return ref;
}

function renderParkingPage(tele, camInfo) {
  const slots = appState.parking?.slots || [];
  // Đồng bộ khóa phiên sạc: đã tiến hành sạc thì khóa cứng tới khi xe rời ô (EMPTY) mới tự động mở khóa
  if (isSingleBayLockMode() && appState.claimedBayIdx !== null) {
    const claimedSlot = slots[appState.claimedBayIdx];
    if (claimedSlot) {
      if (claimedSlot.occupancy === "CHARGING") {
        if (!appState.claimedChargeStarted) {
          appState.claimedChargeStarted = true;
          saveClaimedBay();
        }
        if (isSignedInUser() && !appState.cloud?.userHistory?.activeBySlot?.[claimedSlot.id]) {
          recordUserChargeStart(claimedSlot);
        }
      } else if (appState.claimedChargeStarted && claimedSlot.occupancy === "EMPTY") {
        const leftId = claimedSlot.id;
        recordUserChargeStop(claimedSlot, "VEHICLE_DEPARTED");
        appState.claimedChargeStarted = false;
        appState.claimedBayIdx = null;
        appState.lastClaimedTapAt = 0;
        clearSavedClaimedBay();
        appState.lastActionSig = "";
        showToast(`Xe đã rời khỏi ô ${leftId} — đã mở khóa để chọn ô khác`);
      }
    }
  }
  // Đóng các phiên sạc còn mở trong lịch sử cá nhân nếu xe rời ô hoặc xảy ra PCCC
  slots.forEach((s) => {
    if (s && s.occupancy === "EMPTY" && appState.cloud?.userHistory?.activeBySlot?.[s.id]) {
      recordUserChargeStop(s, "VEHICLE_DEPARTED");
    }
  });
  const freeCnt = slots.filter((s) => s.occupancy === "EMPTY").length;
  const chgCnt = slots.filter((s) => s.occupancy === "CHARGING" && !tele.isAlarm).length;
  const faultedCnt = getFaultedSlots().length;
  const liveFeed = hasLiveStationFeed();
  const stSum = computeStationStatusSummary(tele, liveFeed, faultedCnt);

  const pkFree = $("pk-free");
  if (pkFree) {
    pkFree.textContent = liveFeed ? `${freeCnt}/4` : "--/4";
    setStateClass(pkFree, "kpi-val", !liveFeed ? "is-muted" : freeCnt > 0 ? "is-nv" : "is-warn");
  }

  const pkChg = $("pk-chg");
  if (pkChg) {
    pkChg.textContent = liveFeed ? String(chgCnt) : "--";
    setStateClass(pkChg, "kpi-val", !liveFeed ? "is-muted" : chgCnt > 0 && tele.relayReq ? "is-nv" : "");
  }

  const fanPct = getEffectiveFanLevel(tele);
  const fanValTone = !liveFeed ? "is-muted" : fanPct >= 100 ? "is-err" : fanPct >= 75 ? "is-warn" : "is-nv";
  const fanBoxTone = !liveFeed ? "" : fanPct >= 100 ? "is-err" : fanPct >= 75 ? "is-warn" : "";
  if ($("pk-fan")) {
    $("pk-fan").textContent = liveFeed ? `${fanPct} %` : "--";
    setStateClass($("pk-fan"), "kpi-val", fanValTone);
  }
  setStateClass($("pk-fan-box"), "kpi-chip", fanBoxTone);

  const gasDisplay = !liveFeed
    ? "--"
    : !tele.gasOk
      ? "Lỗi"
      : !tele.online
        ? `${Math.round(tele.gas)} % (cũ)`
        : `${Math.round(tele.gas)} %`;
  const gasTone = !liveFeed
    ? "is-muted"
    : !tele.gasOk
      ? "is-err"
      : !tele.online
        ? "is-warn"
        : tele.gas >= 95
          ? "is-err"
          : tele.gas >= 40
            ? "is-warn"
            : "";
  if ($("pk-gas")) {
    $("pk-gas").textContent = gasDisplay;
    setStateClass($("pk-gas"), "kpi-val", gasTone);
  }
  setStateClass($("pk-gas-box"), "kpi-chip", !liveFeed ? "" : gasTone);

  if ($("pk-status")) {
    $("pk-status").textContent = stSum.text;
    setStateClass($("pk-status"), "kpi-val", stSum.valTone);
  }
  setStateClass($("pk-status-box"), "kpi-chip", stSum.boxTone);

  const gateTag = $("pk-gate-tag");
  if (gateTag) {
    const g = appState.actuators.gateD13;
    gateTag.textContent =
      g === "LOCKED" ? "Barie: Khóa an toàn" : g === "OPEN" ? "Barie: Đang mở" : "Barie: Đóng";
    gateTag.className = "mono " + (g === "LOCKED" ? "text-err" : g === "OPEN" ? "text-nv" : "");
  }

  // Parallel 4-Bay Grid
  const grid = $("bays-grid");
  if (grid) {
    slots.forEach((slot, idx) => {
      const isA01 = slot.id === "A01";
      const isFault = slot.occupancy === "UNDER_REPAIR" || tele.isAlarm || appState.pcccAlarm;
      const isCharging = slot.occupancy === "CHARGING" && !isFault;
      const isReserved = slot.occupancy === "RESERVED" && !isFault;
      const isParked = slot.occupancy === "PARKED" && !isFault;
      const lockedOut = isBayLockedOut(idx);
      const isSelected = isAdminUser() ? idx === appState.selectedIdx : appState.claimedBayIdx === idx;
      const alignment = getBayAlignment(slot, camInfo);
      const isPlugged = isBayPlugged(slot, camInfo);
      const power = computeBayPower(slot, tele);
      const isOccupied = slot.occupancy !== "EMPTY" && slot.occupancy !== "RESERVED";
      const measuring = isBayMeasuringTemp(slot, tele, camInfo);
      /* 5-stage lifecycle: EMPTY | UNPLUGGED | PLUGGED | CHARGING | FULL (+ LOCKED when faulted) */
      const stage = getBayStage(slot, tele, camInfo, power);
      const stageCharging = stage === "CHARGING";

      const ref = ensureBayCard(grid, idx);
      const slotSensorFault = isSlotSensorFault(slot);
      const confSec = Number(appState.hwLink?.confirmSec?.[idx] || 0);
      const confTarget = Number(appState.hwLink?.confirmTargetSec || 30);
      const isConfirming = !isOccupied && !isFault && slot.occupancy === "EMPTY" && confSec > 0 && confSec < confTarget;

      ref.btn.setAttribute("aria-selected", String(isSelected));
      ref.btn.setAttribute("aria-disabled", String(lockedOut));
      ref.btn.disabled = lockedOut;
      ref.btn.dataset.bay = slot.id;
      const alignClass =
        alignment === "MISALIGNED"
          ? " is-misaligned"
          : alignment === "TILTED"
            ? " is-tilted"
            : "";
      const nextClass =
        "bay-card" +
        (isSelected ? " is-selected" : "") +
        (lockedOut ? " is-bay-locked" : "") +
        (isFault
          ? " is-fault"
          : stageCharging
            ? " is-charging"
            : isConfirming
              ? " is-confirming"
              : isReserved
                ? " is-reserved"
                : stage === "EMPTY"
                  ? " is-empty"
                  : " is-parked") +
        (stage === "FULL" ? " is-full" : "") +
        alignClass;
      if (ref.btn.className !== nextClass) ref.btn.className = nextClass;

      if (ref.idEl.textContent !== slot.id) ref.idEl.textContent = slot.id;
      let hwLabel = "";
      let hwTone = "";
      if (slotSensorFault) {
        hwLabel = "Lỗi CB";
        hwTone = "is-err";
      } else if (slot.occupancy === "RESERVED") {
        hwLabel = "Giữ 5p";
        hwTone = "is-info";
      } else if (isConfirming) {
        hwLabel = `Chờ ${confSec}/${confTarget}s`;
        hwTone = "is-info";
      } else if (isOccupied) {
        if (alignment === "MISALIGNED") {
          hwLabel = "Đỗ lệch";
          hwTone = "is-warn";
        } else if (alignment === "TILTED") {
          hwLabel = "Đỗ chéo";
          hwTone = "is-warn";
        } else {
          hwLabel = "Đỗ đúng";
          hwTone = "is-ok";
        }
      }
      ref.hwTag.hidden = !hwLabel;
      if (ref.hwTag.textContent !== hwLabel) ref.hwTag.textContent = hwLabel;
      const hwClass = "bay-hw-tag" + (hwTone ? ` ${hwTone}` : "");
      if (ref.hwTag.className !== hwClass) ref.hwTag.className = hwClass;

      // Ẩn nhãn lặp ở góc trên phải — mỗi thông tin chỉ hiển thị duy nhất 1 chỗ gọn sạch ở thanh đáy
      ref.stEl.hidden = true;

      const isBadBayAlign = isOccupied && (alignment === "MISALIGNED" || alignment === "TILTED");
      const stageText = {
        EMPTY: isReserved ? `Còn ${fmtTimer(slot.reservedRemainingSec || 300)}` : isConfirming ? "Siêu âm ≤10cm · Đang xác nhận" : "Trống",
        UNPLUGGED: isBadBayAlign ? "Yêu cầu chỉnh thẳng xe" : "Chưa phát hiện súng sạc",
        LOCKED: "Đã khóa",
        PLUGGED: "Đã cắm súng sạc",
        CHARGING: "Đang sạc",
        FULL: "Đã sạc đầy",
      }[stage];

      const tempShown = measuring && tele.tempOk && !slotSensorFault && Number.isFinite(Number(slot.temperature));
      const envText = slotSensorFault
        ? "Lỗi CB · 0 W"
        : measuring
          ? !tele.tempOk
            ? `Lỗi nhiệt · ${power.text}`
            : !tele.online
              ? `${Number(slot.temperature).toFixed(1)}°C (cũ) · ${power.text}`
              : `${Number(slot.temperature).toFixed(1)}°C · ${power.text}`
          : `-- °C · ${power.text}`;
      if (ref.env.textContent !== envText) ref.env.textContent = envText;
      ref.env.classList.toggle("is-live", Boolean(tempShown) && power.watts > 0);

      const barVisible = stage === "PLUGGED" || stage === "CHARGING" || stage === "FULL" || stage === "LOCKED";
      const pct = Math.max(0, Math.min(100, Math.round(slot.soc || 0)));
      const footLabel = isFault
        ? slotSensorFault
          ? "Lỗi cảm biến"
          : "Khóa PCCC"
        : isConfirming
          ? `Đang xác nhận ${confTarget}s`
          : isOccupied && (alignment === "MISALIGNED" || alignment === "TILTED")
            ? appState.cloud.alignAlert?.slotId === slot.id
              ? "Từ chối sạc · Đỗ lại"
              : "Chưa đỗ đúng vị trí"
            : stageText;
      if (ref.stageEl.textContent !== footLabel) ref.stageEl.textContent = footLabel;
      const socLabel = barVisible ? `${pct}%` : "";
      if (ref.socSpan.textContent !== socLabel) ref.socSpan.textContent = socLabel;
      ref.socSpan.hidden = !barVisible;
      ref.bar.hidden = !barVisible;
      const footClass =
        "bay-foot" + (barVisible ? " has-bar" : " no-bar") + (stage === "FULL" ? " is-full" : "");
      if (ref.foot.className !== footClass) ref.foot.className = footClass;

      const evMode = isFault
        ? "FAULT"
        : stageCharging
          ? "CHARGING"
          : isConfirming
            ? "CONFIRMING"
            : isReserved
              ? "RESERVED"
              : stage === "EMPTY"
                ? "EMPTY"
                : "PARKED";
      const evSig = `${evMode}|${alignment}`;
      if (ref.lastEvSig !== evSig) {
        ref.car.innerHTML = buildEvCarSvg(evMode, alignment);
        ref.lastEvSig = evSig;
      }
      ref.bar.classList.toggle("is-charging", stageCharging && tele.relayReq && tele.online);
      ref.bar.classList.toggle("is-full", stage === "FULL");
      const nextWidth = `${pct}%`;
      if (ref.fill.style.width !== nextWidth) ref.fill.style.width = nextWidth;

      // Cập nhật nút số 1..4 trên điện thoại đồng bộ 6 trạng thái Phương án B
      const numBtn = document.querySelector(`#mobile-bay-nums .bay-num-btn[data-bay-idx="${idx}"]`);
      if (numBtn) {
        const dotTone = isFault
          ? "st-fault"
          : alignment === "MISALIGNED" || alignment === "TILTED"
            ? "st-warn"
            : stageCharging
              ? "st-charging"
              : stage === "FULL"
                ? "st-full"
                : isConfirming || isReserved
                  ? "st-confirming"
                  : isOccupied
                    ? "st-parked"
                    : "st-empty";
        const nextNumCls = `bay-num-btn ${dotTone}${isSelected ? " is-active" : ""}${lockedOut ? " is-bay-locked" : ""}`;
        if (numBtn.className !== nextNumCls) numBtn.className = nextNumCls;
        numBtn.disabled = lockedOut;
        numBtn.setAttribute("aria-disabled", String(lockedOut));
        numBtn.setAttribute("aria-selected", String(isSelected));
      }
    });
  }

  const singleLocked = isSingleBayLockMode() && appState.claimedBayIdx !== null;
  const chargeLocked = isBayChargeLocked();
  const detailVisible = isBayDetailVisible();
  const prevArrow = $("btn-bay-prev");
  const nextArrow = $("btn-bay-next");
  if (prevArrow) prevArrow.disabled = chargeLocked || appState.selectedIdx <= 0;
  if (nextArrow) nextArrow.disabled = chargeLocked || appState.selectedIdx >= Math.max(0, slots.length - 1);

  const pickPrompt = $("bay-pick-prompt");
  const detailPanel = $("bay-detail-panel");
  const releaseBtn = $("btn-release-bay");
  const lockTag = $("bay-charge-lock-tag");
  if (pickPrompt) {
    pickPrompt.hidden = detailVisible;
    const promptP = pickPrompt.querySelector("p");
    if (promptP) {
      promptP.innerHTML =
        freeCnt === 0
          ? "Hiện cả <strong>4/4 ô đều đã có xe</strong> — không thể chọn ô đã có xe. Vui lòng chờ ô trống."
          : "Bấm chọn <strong>1 ô đang trống</strong> ở trên để theo dõi biểu đồ trực tiếp và điều khiển sạc. Các ô đã có xe tự động bị khóa.";
    }
  }
  if (detailPanel) detailPanel.hidden = !detailVisible;
  if (releaseBtn) releaseBtn.hidden = !(singleLocked && !chargeLocked);
  if (lockTag) lockTag.hidden = !(singleLocked && chargeLocked);

  if (!detailVisible) return;

  // Selected Bay Detail Panel Directly Underneath
  const activeBayIdx = singleLocked ? appState.claimedBayIdx : appState.selectedIdx;
  const slot = slots[activeBayIdx] || slots[0];
  if (!slot) return;

  const isA01 = slot.id === "A01";
  const isFault = slot.occupancy === "UNDER_REPAIR" || tele.isAlarm || appState.pcccAlarm;
  const isCharging = slot.occupancy === "CHARGING" && !isFault;
  const isReserved = slot.occupancy === "RESERVED" && !isFault;
  const isParked = slot.occupancy === "PARKED" && !isFault;
  const power = computeBayPower(slot, tele);
  const selStage = getBayStage(slot, tele, camInfo, power);
  const selPlugged = isBayPlugged(slot, camInfo);
  const selAlign = getBayAlignment(slot, camInfo);
  const selMeasuring = isBayMeasuringTemp(slot, tele, camInfo);

  const selConfSec = Number(appState.hwLink?.confirmSec?.[activeBayIdx] || 0);
  const selConfTarget = Number(appState.hwLink?.confirmTargetSec || 30);
  const selConfirming = !isFault && slot.occupancy === "EMPTY" && selConfSec > 0 && selConfSec < selConfTarget;

  if ($("sel-title")) $("sel-title").textContent = `Ô ${slot.id}`;
  if ($("sel-tag")) {
    $("sel-tag").textContent = isFault
      ? "KHÓA"
      : isReserved
        ? fmtTimer(slot.reservedRemainingSec || 300)
        : selConfirming
          ? `Đếm ${selConfSec}/${selConfTarget}s`
          : selStage === "EMPTY"
            ? "Trống"
            : selStage === "UNPLUGGED"
              ? "Chưa phát hiện súng sạc"
              : selStage === "PLUGGED"
                ? `Đã cắm · ${Math.round(slot.soc)}%`
                : selStage === "FULL"
                  ? `Đầy · ${Math.round(slot.soc)}%`
                  : `${Math.round(slot.soc)}%`;
  }

  // Temperature Metric Card (energized closed-loop only)
  const tempValEl = $("sel-temp-val");
  const tempSubEl = $("sel-temp-sub");
  const slotTemp = Number(slot.temperature);
  const selSlotSensorFault = isSlotSensorFault(slot);
  if (tempValEl && tempSubEl) {
    if (selSlotSensorFault) {
      tempValEl.textContent = "Lỗi";
      setStateClass(tempValEl, "tele-big mono", "is-err");
      tempSubEl.textContent = "Lỗi cảm biến nhiệt & siêu âm";
    } else if (!selMeasuring) {
      tempValEl.textContent = "-- °C";
      setStateClass(tempValEl, "tele-big mono", "is-muted");
      tempSubEl.textContent = describeTempIdle(slot, tele, camInfo);
    } else if (!tele.tempOk) {
      tempValEl.textContent = "Lỗi";
      setStateClass(tempValEl, "tele-big mono", "is-err");
      tempSubEl.textContent = "Lỗi cảm biến";
    } else {
      tempValEl.textContent = `${slotTemp.toFixed(1)} °C`;
      if (!tele.online) {
        setStateClass(tempValEl, "tele-big mono", "is-warn");
        tempSubEl.textContent = "Số đo cuối · Mất Wi-Fi";
      } else if (slotTemp >= 60) {
        setStateClass(tempValEl, "tele-big mono", "is-err");
        tempSubEl.textContent = "Quá nhiệt ≥60°C";
      } else if (slotTemp >= 40) {
        setStateClass(tempValEl, "tele-big mono", "is-warn");
        tempSubEl.textContent = "Cảnh báo ≥40°C";
      } else {
        setStateClass(tempValEl, "tele-big mono", "");
        tempSubEl.textContent = "Bình thường";
      }
    }
  }

  // Charging Power Metric Card
  const powerValEl = $("sel-power-val");
  const powerSubEl = $("sel-power-sub");
  if (powerValEl && powerSubEl) {
    powerValEl.textContent = power.text;
    setStateClass(powerValEl, "tele-big mono", power.tone);
    powerSubEl.textContent = power.sub;
  }

  if ($("sel-state")) {
    $("sel-state").textContent = isFault
      ? selSlotSensorFault && !tele.isAlarm && !appState.pcccAlarm
        ? "Khóa ô · Lỗi cảm biến (các ô khác bình thường)"
        : `Khóa an toàn (${fsmVi(tele.fsmState)})`
      : selStage === "FULL"
        ? `Đã sạc đầy · ${Math.round(slot.soc)}%`
        : isCharging
          ? `Đang sạc · ${Math.round(slot.soc)}% / ${slot.targetSoc || appState.selectedTargetSoc}%`
          : isReserved
            ? `Giữ chỗ (${fmtTimer(slot.reservedRemainingSec || 300)})`
            : selStage === "PLUGGED"
              ? slot.stopReason === "PILLAR_CUTOFF"
                ? "Đã ngắt từ trụ · Đã cắm dây"
                : "Đã cắm dây · Chưa cấp điện"
              : isParked
                ? slot.stopReason === "CABLE_UNPLUGGED"
                  ? "Tự dừng · Chưa phát hiện súng sạc"
                  : isBadAlignment(getBayAlignment(slot, camInfo))
                    ? `${ALIGN_LABEL[getBayAlignment(slot, camInfo)] || "Đỗ lệch"} · Chưa đỗ đúng vị trí`
                    : "Đỗ đúng · Chưa phát hiện súng sạc"
                : selConfirming
                  ? `Đang đếm xác nhận siêu âm · ${selConfSec}/${selConfTarget}s`
                  : "Trống";
  }

  if ($("sel-hw")) {
    const bp = getBoardProfile();
    if (bp.hasPerSlotPwm) {
      const cPins = bp.pins.chargers || ["D5", "D18", "D19", "D21"];
      $("sel-hw").textContent = `Trụ sạc PWM ${cPins[slot.slotNum - 1] || "5V"} · Relay ${bp.pins.relay} & DS18B20`;
    } else {
      $("sel-hw").textContent = `Đèn báo sạc ON/OFF · Relay tổng ${bp.pins.relay} & DS18B20 ${bp.pins.temp}`;
    }
  }
  if ($("sel-cam")) {
    $("sel-cam").textContent = describeCamSlot(slot, camInfo, isCharging, isParked);
  }

  const relayEl = $("sel-relay");
  if (relayEl) {
    if (isFault || appState.actuators.relayD22 === "TRIPPED") {
      relayEl.textContent = "Đã ngắt khóa";
      relayEl.className = "mono text-err";
    } else if (appState.actuators.relayD22 === "OFF" || !tele.relayReq) {
      relayEl.textContent = "Đang tắt";
      relayEl.className = "mono text-warn";
    } else if (isCharging && power.watts > 0) {
      relayEl.textContent = "Đang cấp điện";
      relayEl.className = "mono text-nv";
    } else if (isCharging && power.watts === 0) {
      relayEl.textContent = "Tải 5V đang tắt";
      relayEl.className = "mono text-warn";
    } else {
      relayEl.textContent = "Sẵn sàng";
      relayEl.className = "mono";
    }
  }

  // Target SoC Selector
  const socWrap = $("sel-soc-wrap");
  if (socWrap) {
    socWrap.querySelectorAll(".soc-btn").forEach((btn) => {
      const active = Number(btn.dataset.targetSoc) === appState.selectedTargetSoc;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", String(active));
    });
  }

  // Charging Progress Meter
  const meterWrap = $("sel-meter-wrap");
  if (meterWrap) {
    if (isCharging || selStage === "PLUGGED" || selStage === "FULL") {
      const pct = Math.max(0, Math.min(100, Math.round(slot.soc || 0)));
      meterWrap.hidden = false;
      if ($("sel-meter-label")) {
        $("sel-meter-label").textContent =
          selStage === "FULL"
            ? `Đã sạc đầy · Mục tiêu ${slot.targetSoc || appState.selectedTargetSoc}%`
            : selStage === "PLUGGED"
              ? `Đã cắm dây · Mục tiêu ${slot.targetSoc || appState.selectedTargetSoc}%`
              : `Mục tiêu ${slot.targetSoc || appState.selectedTargetSoc}%`;
      }
      if ($("sel-meter-pct")) $("sel-meter-pct").textContent = `${pct}%`;
      if ($("sel-meter-fill")) $("sel-meter-fill").style.width = `${pct}%`;
      const meterBar = meterWrap.querySelector(".charge-bar");
      if (meterBar) {
        meterBar.classList.toggle("is-charging", selStage === "CHARGING" && tele.relayReq && tele.online);
        meterBar.classList.toggle("is-full", selStage === "FULL");
      }
    } else {
      meterWrap.hidden = true;
    }
  }

  // Bay Actions (avoid re-creating DOM nodes every second unless state changes)
  const adminNow = isAdminUser();
  const authRole = appState.cloud?.auth?.role || "guest";
  const selCamOcc = isCameraOccluded();
  const actionSig = `${slot.id}|${slot.occupancy}|${isFault}|${appState.actuators.relayD22}|${tele.online}|${selStage}|${selPlugged}|${selAlign}|${selCamOcc}|${authRole}|${slot.occupancy === "EMPTY" ? selConfSec : 0}`;
  const box = $("sel-actions");
  if (box && actionSig !== appState.lastActionSig) {
    appState.lastActionSig = actionSig;
    box.innerHTML = "";

    const addBtn = (label, cls, handler) => {
      const b = document.createElement("button");
      b.type = "button";
      b.className = cls;
      b.textContent = label;
      b.addEventListener("click", async () => {
        b.disabled = true;
        try {
          await handler();
        } catch (err) {
          showToast(err.message || "Không thể thực hiện", "err");
        } finally {
          b.disabled = false;
        }
      });
      box.append(b);
    };

    if (isFault) {
      if (!adminNow) {
        const lockNote = document.createElement("div");
        lockNote.className = "bay-wait-note is-err";
        lockNote.textContent = "Đang khóa an toàn · Vui lòng chờ nhân viên vận hành kiểm tra";
        box.append(lockNote);
      } else if (selSlotSensorFault && !tele.isAlarm && !appState.pcccAlarm) {
        addBtn(`Khôi phục cảm biến ${slot.id}`, "btn btn-nv", async () => {
          slot.tempSensorOk = true;
          slot.ultraSensorOk = true;
          slot.stopReason = null;
          slot.occupancy =
            slot.prevOccupancy && slot.prevOccupancy !== "UNDER_REPAIR"
              ? slot.prevOccupancy
              : slot.cableState === "CONNECTED"
                ? "PARKED"
                : "EMPTY";
          slot.prevOccupancy = null;
          syncCameraFromSlots();
          syncA01LoadState(getTelemetry());
          pushBayHistoryStep(getTelemetry(), false);
          appState.lastActionSig = "";
          showToast(`Đã khôi phục cảm biến & mở khóa ô ${slot.id}`);
          render();
        });
        addBtn("Xem Cảm biến", "btn btn-outline", async () => {
          appState.selectedSensor = "temp";
          setActivePage("sensors", true);
        });
      } else {
        addBtn("Mở khóa an toàn", "btn btn-nv btn-span-2", async () => {
          setActivePage("safety", true);
        });
      }
    } else if ((slot.occupancy === "EMPTY" || slot.occupancy === "RESERVED") && !isBadAlignment(selAlign)) {
      // Đã bỏ tính năng giữ chỗ 5p; trạng thái có xe do cảm biến HC-SR04 (30s) & Camera AI tự quyết định
      const waitEl = document.createElement("div");
      waitEl.className = "bay-wait-note";
      waitEl.textContent =
        selConfSec > 0
          ? `Đang xác nhận xe ổn định (${selConfSec}/${selConfTarget}s) · Tự động mở nút sạc khi đủ ${selConfTarget}s`
          : `Ô đang trống · Chờ xe đỗ ổn định ${selConfTarget}s (HC-SR04 ≤10cm + Camera AI)`;
      box.append(waitEl);
    } else if (slot.occupancy === "CHARGING") {
      addBtn("Ngắt sạc", "btn btn-nv btn-span-2", async () => {
        const res = await api("/api/parking/stop-charge", {
          slotId: slot.id,
          soc: Math.round(slot.soc || 0),
          reason: "MANUAL",
        });
        if (res.state) mergeParkingPreservingState(res.state);
        const cur = appState.parking?.slots?.find((s) => s.id === slot.id);
        if (cur) {
          cur.chargeFull = false;
        }
        if (slot.id === "A01") appState.actuators.load5v = "OFF";
        syncCameraFromSlots();
        syncA01LoadState(getTelemetry());
        pushBayHistoryStep(getTelemetry(), false);
        appState.lastActionSig = "";
        showToast(`Đã ngắt sạc trụ ${slot.id}`);
        await refreshCamera();
        render();
      });
    } else {
      const plugged = selStage === "PLUGGED" || selStage === "FULL";
      addBtn(plugged ? "Cấp sạc lại" : "Bắt đầu sạc", "btn btn-nv btn-span-2", async () => {
        const target = appState.selectedTargetSoc;
        const curSoc = Math.round(slot.soc || 0);
        if (plugged && curSoc >= 100) {
          showToast("Pin đã đầy 100%", "warn");
          return;
        }
        if (plugged && target <= curSoc) {
          showToast(`Pin ${curSoc}% · Chọn mục tiêu cao hơn để sạc tiếp`, "warn");
          return;
        }
        const res = await api("/api/parking/start-session", {
          slotId: slot.id,
          targetSoc: target,
          initialSoc: plugged ? curSoc : Math.max(35, Math.min(target - 10, curSoc || 35)),
        });
        if (res?.rejected) {
          appState.lastActionSig = "";
          render();
          return;
        }
        slot.chargeFull = false;
        if (res.state) mergeParkingPreservingState(res.state);
        if (slot.id === "A01" && appState.actuators.relayD22 === "ON") appState.actuators.load5v = "ON";
        syncA01LoadState(getTelemetry());
        pushBayHistoryStep(getTelemetry(), false);
        appState.lastActionSig = "";
        showToast(`${plugged ? "Cấp sạc lại" : "Bắt đầu sạc"} ${slot.id} (${target}%)`);
        await refreshCamera();
        render();
      });
    }
  }

  if (appState.activePage === "parking") {
    drawVisibleCanvases(tele);
  }
}

/* ==================== RENDER: PAGE 2 (CẢM BIẾN) ==================== */
function statusToPillClass(status) {
  if (status === "err") return "is-err";
  if (status === "warn") return "is-warn";
  if (status === "ok") return "is-ok";
  return "is-muted";
}

function renderSensorUnits(box, units) {
  if (!box) return;
  box.innerHTML = "";
  box.classList.toggle("is-single", units.length === 1);
  units.forEach((u) => {
    const card = document.createElement("div");
    card.className = `sensor-unit-card is-${u.state}`;

    const head = document.createElement("div");
    head.className = "unit-head";
    const idWrap = document.createElement("div");
    idWrap.className = "unit-id";
    const nameEl = document.createElement("span");
    nameEl.className = "unit-name";
    nameEl.textContent = u.name;
    const slotEl = document.createElement("span");
    slotEl.className = "unit-slot mono";
    slotEl.textContent = u.tag;
    idWrap.append(nameEl, slotEl);
    const badgeEl = document.createElement("span");
    badgeEl.className = "unit-badge";
    badgeEl.textContent = u.badge;
    head.append(idWrap, badgeEl);

    const valEl = document.createElement("div");
    valEl.className = `unit-val mono ${u.valueCls || ""}`.trim();
    valEl.textContent = u.value;

    const subEl = document.createElement("div");
    subEl.className = "unit-sub";
    subEl.textContent = u.sub;

    card.append(head, valEl, subEl);
    box.append(card);
  });
}

function renderSensorsPage(tele, camInfo) {
  const sensors = getSensorsList(tele, camInfo);
  const totalAll = sensors.reduce((n, s) => n + s.totalCount, 0);
  const totalOk = sensors.reduce((n, s) => n + s.activeCount, 0);
  const totalFault = sensors.reduce(
    (n, s) => n + s.units.filter((u) => u.state === "err").length,
    0
  );

  const pill = $("sen-health-pill");
  if (pill) {
    if (totalFault > 0) {
      pill.textContent = `${totalOk}/${totalAll} hoạt động · ${totalFault} lỗi`;
      setStateClass(pill, "status-pill", "is-err");
    } else if (totalOk === 0) {
      pill.textContent = `0/${totalAll} chưa kết nối`;
      setStateClass(pill, "status-pill", "is-muted");
    } else if (!tele.online || totalOk < totalAll) {
      pill.textContent = `${totalOk}/${totalAll} hoạt động`;
      setStateClass(pill, "status-pill", "is-warn");
    } else {
      pill.textContent = `${totalOk}/${totalAll} hoạt động`;
      setStateClass(pill, "status-pill", "is-ok");
    }
  }

  const grid = $("sensor-grid");
  if (grid) {
    grid.innerHTML = "";
    sensors.forEach((s) => {
      const isSel = appState.selectedSensor === s.key;
      const btn = document.createElement("button");
      btn.type = "button";
      btn.setAttribute("role", "option");
      btn.setAttribute("aria-selected", String(isSel));
      btn.dataset.sensor = s.key;
      btn.className = `sensor-card is-${s.status}${isSel ? " is-selected" : ""}`;

      const head = document.createElement("div");
      head.className = "sensor-card-head";
      const nameEl = document.createElement("span");
      nameEl.className = "sensor-name";
      nameEl.textContent = s.name;
      const badgeEl = document.createElement("span");
      badgeEl.className = "sensor-badge";
      badgeEl.textContent = s.badge;
      head.append(nameEl, badgeEl);

      const readEl = document.createElement("div");
      readEl.className = "sensor-reading mono";
      readEl.textContent = s.reading;

      const subEl = document.createElement("div");
      subEl.className = "sensor-sub";
      subEl.textContent = s.sub;

      btn.append(head, readEl, subEl);
      btn.addEventListener("click", () => {
        appState.selectedSensor = s.key;
        renderSensorsPage(getTelemetry(), getCameraInfo());
        requestAnimationFrame(() => {
          const activeCard = document.querySelector(`#sensor-grid .sensor-card[data-sensor="${s.key}"]`);
          if (activeCard) centerSelectedElement(activeCard, { block: "center", inline: "center", smooth: true });
        });
      });
      grid.append(btn);
    });
  }

  const active = sensors.find((s) => s.key === appState.selectedSensor) || sensors[0];
  if ($("sen-detail-title")) {
    $("sen-detail-title").textContent = `${active.title} (${active.activeCount}/${active.totalCount})`;
  }
  if ($("sen-detail-status")) {
    $("sen-detail-status").textContent = active.badge;
    setStateClass($("sen-detail-status"), "status-pill", statusToPillClass(active.status));
  }

  const camPanel = $("sen-camera-panel");
  const espPanel = $("sen-esp-panel");
  const genPanel = $("sen-generic-panel");
  if (active.key === "camera") {
    if (camPanel) camPanel.hidden = false;
    if (espPanel) espPanel.hidden = true;
    if (genPanel) genPanel.hidden = true;

    renderSensorUnits($("sen-cam-unit"), active.units);

    const ipInput = $("cam-lan-ip");
    const epInput = $("cam-endpoint");
    const tokInput = $("cam-token");
    if (ipInput && document.activeElement !== ipInput) ipInput.value = appState.camCfg.lanIp;
    if (epInput) epInput.value = appState.camCfg.endpoint;
    if (tokInput && document.activeElement !== tokInput) tokInput.value = appState.camCfg.token;

    const syncEl = $("cam-sync-status");
    if (syncEl) {
      const modeTxt = !tele.online
        ? "Mất Wi-Fi · Giữ ảnh cuối"
        : appState.standalone
          ? "Sẵn sàng cấu hình (Xem thử cục bộ)"
          : camInfo.online
            ? `Đang đồng bộ · http://${String(appState.camCfg.lanIp || "").replace(/^https?:\/\//i, "")}${appState.camCfg.endpoint}`
            : "Chờ luồng Camera_Vision";
      syncEl.textContent = `Đồng bộ Camera_Vision: ${modeTxt}`;
    }

    const chipsBox = $("cam-slots-summary");
    if (chipsBox) {
      chipsBox.innerHTML = "";
      const slots = appState.parking?.slots || [];
      const hasCamOrHw = Boolean(camInfo.online || tele.hwOnline || appState.simOverrideActive);
      slots.forEach((slot) => {
        const chip = document.createElement("span");
        if (!hasCamOrHw) {
          chip.className = "cam-chip mono is-muted";
          chip.textContent = `${slot.id} · Chưa nối`;
          chipsBox.append(chip);
          return;
        }
        const occupied = slot.occupancy === "CHARGING" || slot.occupancy === "PARKED";
        const al = getBayAlignment(slot, camInfo);
        const cb = getBayCable(slot, camInfo);
        let tone = "is-muted";
        let label = `${slot.id} · Trống`;
        if (occupied) {
          if (al === "MISALIGNED") {
            tone = "is-err";
            label = `${slot.id} · Đỗ lệch`;
          } else if (al === "TILTED") {
            tone = "is-warn";
            label = `${slot.id} · Đỗ chéo`;
          } else {
            tone = "is-ok";
            label = `${slot.id} · ${cb === "CONNECTED" ? "Đúng · Cắm dây" : "Đúng vạch"}`;
          }
        } else if (slot.occupancy === "RESERVED") {
          tone = "is-warn";
          label = `${slot.id} · Giữ 5p`;
        }
        chip.className = `cam-chip mono ${tone}`;
        chip.textContent = label;
        chipsBox.append(chip);
      });
    }
  } else if (active.key === "esp32") {
    if (camPanel) camPanel.hidden = true;
    if (espPanel) espPanel.hidden = false;
    if (genPanel) genPanel.hidden = true;

    renderSensorUnits($("sen-esp-unit"), active.units);

    const board = getBoardProfile();
    const mode = appState.hwCfg?.mode || "auto";

    document.querySelectorAll("button[data-hw-board]").forEach((btn) => {
      const isAct = btn.dataset.hwBoard === board.key;
      btn.classList.toggle("is-active", isAct);
      btn.setAttribute("aria-pressed", String(isAct));
    });
    document.querySelectorAll("button[data-hw-mode]").forEach((btn) => {
      const isAct = btn.dataset.hwMode === mode;
      btn.classList.toggle("is-active", isAct);
      btn.setAttribute("aria-pressed", String(isAct));
    });

    const lanBlock = $("esp-lan-block");
    const mqttBlock = $("esp-mqtt-block");
    if (lanBlock) lanBlock.hidden = mode === "mqtt";
    if (mqttBlock) mqttBlock.hidden = mode !== "mqtt";

    const hostInput = $("esp-host-input");
    const hostLabel = $("esp-host-label");
    const epPreview = $("esp-endpoint-preview");
    if (mode === "direct") {
      if (hostLabel) hostLabel.textContent = `Địa chỉ IP mạch ${board.label} (Wi-Fi LAN trực tiếp)`;
      if (hostInput && document.activeElement !== hostInput) {
        hostInput.value = appState.hwCfg.directHost;
        hostInput.placeholder = "192.168.1.55";
      }
      const dBase = getDirectEspBaseUrl() || "http://192.168.1.55";
      if (epPreview) epPreview.value = `GET ${dBase}/api/status · POST ${dBase}/api/control`;
    } else if (mode !== "mqtt") {
      if (hostLabel) hostLabel.textContent = "Địa chỉ máy chủ SEPCS LAN (server.cjs)";
      if (hostInput && document.activeElement !== hostInput) {
        hostInput.value = appState.camCfg.lanIp;
        hostInput.placeholder = "192.168.1.10:18890";
      }
      const sBase = normalizeBaseUrl(appState.camCfg.lanIp) || "http://127.0.0.1:18890";
      if (epPreview) epPreview.value = `POST ${sBase}/api/telemetry (Bearer EV_DEVICE_TOKEN)`;
    }

    // Hydrate EMQX Cloud & Supabase fields without clobbering active typing
    const cCfg = appState.cloudCfg;
    if ($("mqtt-url") && document.activeElement !== $("mqtt-url")) $("mqtt-url").value = cCfg.mqttUrl;
    if ($("mqtt-prefix") && document.activeElement !== $("mqtt-prefix")) $("mqtt-prefix").value = cCfg.mqttPrefix;
    if ($("mqtt-user") && document.activeElement !== $("mqtt-user")) $("mqtt-user").value = cCfg.mqttUser;
    if ($("mqtt-pass") && document.activeElement !== $("mqtt-pass")) $("mqtt-pass").value = cCfg.mqttPass;
    if ($("sb-url") && document.activeElement !== $("sb-url")) $("sb-url").value = cCfg.sbUrl;
    if ($("sb-key") && document.activeElement !== $("sb-key")) $("sb-key").value = cCfg.sbKey;
    if ($("cloud-pin") && document.activeElement !== $("cloud-pin")) $("cloud-pin").value = cCfg.controlPin;

    const mqttBadge = $("mqtt-status-badge");
    if (mqttBadge) {
      const ms = appState.cloud.mqttStatus;
      mqttBadge.textContent =
        ms === "connected"
          ? `Đã nối · LWT: ${appState.cloud.mqttLwt}`
          : ms === "connecting"
            ? "Đang kết nối..."
            : ms === "error"
              ? "Lỗi kết nối"
              : "Chưa kết nối";
      setStateClass(
        mqttBadge,
        "status-pill",
        ms === "connected" ? "is-ok" : ms === "error" ? "is-err" : ms === "connecting" ? "is-warn" : "is-muted"
      );
    }

    const sbBadge = $("sb-status-badge");
    if (sbBadge) {
      const ss = appState.cloud.sbStatus;
      sbBadge.textContent =
        ss === "synced"
          ? `Đã đồng bộ · ${appState.cloud.sbLogs.length} mẫu`
          : ss === "error"
            ? "Lỗi đồng bộ"
            : hasSupabaseConfig()
              ? "Đã cấu hình"
              : "Chưa cấu hình";
      setStateClass(
        sbBadge,
        "status-pill",
        ss === "synced" ? "is-ok" : ss === "error" ? "is-err" : hasSupabaseConfig() ? "is-warn" : "is-muted"
      );
    }

    const syncEl = $("esp-sync-status");
    if (syncEl) {
      if (appState.hwLink.blynkActive) {
        syncEl.textContent = `Blynk Bridge đang hoạt động · 12 kênh V0–V11 (${board.label})`;
      } else if (mode === "mqtt" && appState.cloud.mqttStatus === "connected") {
        const lat = Number.isFinite(appState.hwLink.latencyMs) ? ` · ${appState.hwLink.latencyMs} ms` : "";
        const isEdgeDirect = appState.hwLink.fusionMode === "direct_cam_esp_udp";
        const isEdgeLan = isEdgeDirect || appState.hwLink.fusionMode === "lan_udp";
        const rttSuffix =
          appState.hwLink.fusionRttMs != null ? ` ${appState.hwLink.fusionRttMs.toFixed(1)} ms` : "";
        const edgeTag = isEdgeLan
          ? ` · ${isEdgeDirect ? "Direct Edge Cam↔ESP" : "LAN Edge Cam↔ESP"}${rttSuffix}`
          : "";
        syncEl.textContent = `EMQX Cloud trực tuyến (${appState.cloudCfg.mqttPrefix}/# · LWT: ${appState.cloud.mqttLwt})${edgeTag}${lat}`;
      } else if (tele.hwOnline) {
        const lat = Number.isFinite(appState.hwLink.latencyMs) ? ` · ${appState.hwLink.latencyMs} ms` : "";
        syncEl.textContent = `Đang nhận dữ liệu thật từ ${appState.hwLink.reportedBoard || board.label}${lat}`;
      } else if (appState.hwLink.status === "error") {
        syncEl.textContent = `Lỗi kết nối ${board.label}: ${appState.hwLink.lastError}`;
      } else {
        syncEl.textContent =
          mode === "mqtt"
            ? `EMQX Cloud · Nhập mật khẩu & bấm Kết nối EMQX`
            : mode === "direct"
              ? `Trực tiếp ${board.label} · Nhập IP mạch và bấm Kết nối`
              : mode === "server"
                ? `Qua máy chủ LAN · Nhập IP server.cjs và bấm Kết nối`
                : `Chế độ Tự động · Sẵn sàng kết nối ${board.label} (EMQX / Supabase / LAN)`;
      }
    }

    const pinChips = $("esp-pin-chips");
    if (pinChips) {
      pinChips.innerHTML = "";
      board.pinChips.forEach((txt) => {
        const sp = document.createElement("span");
        sp.className = "cam-chip mono is-ok";
        sp.textContent = txt;
        pinChips.append(sp);
      });
    }

    const kvBox = $("sen-esp-kv");
    if (kvBox) {
      const mIp = appState.hwLink.masterIp || "";
      const mCh = appState.hwLink.masterChannel ? `CH${appState.hwLink.masterChannel}` : "";
      const mDisp = appState.hwLink.masterDisplay && appState.hwLink.masterDisplay !== "NONE"
        ? `${appState.hwLink.masterDisplay}${appState.hwLink.masterPins ? ` (${appState.hwLink.masterPins})` : ""}`
        : "Chưa thấy OLED";
      const masterSummary = appState.hwLink.espNowMaster || appState.hwLink.espNowPaired
        ? `${mIp || "Online"}${mCh ? ` · ${mCh}` : ""} · ${mDisp}`
        : "Chưa ghép ESP-NOW v2";
      const slaveSummary = tele.hwOnline
        ? `${appState.hwLink.slaveIp || "Online"} · ${appState.hwLink.fusionSynced ? "Direct Edge Cam⇄ESP32" : "LAN/ESP-NOW"}`
        : "Chưa kết nối";
      const rows = [
        ["Kiến trúc phần cứng", board.fullName, "text-nv"],
        ["ESP8266 Master (Web + OLED)", masterSummary, appState.hwLink.espNowPaired ? "text-nv" : "text-muted"],
        ["ESP32 Slave (Cảm biến + Edge)", slaveSummary, tele.hwOnline ? "text-nv" : "text-muted"],
        ["Độ phân giải ADC khí", `${board.adcBits}-bit (0–${appState.hwLink.adcMax || board.adcMax})`, ""],
        [
          "Chế độ truyền dữ liệu",
          appState.hwLink.blynkActive
            ? "Blynk HTML Bridge (V0–V11)"
            : mode === "mqtt"
              ? `EMQX Cloud WSS (${appState.cloudCfg.mqttPrefix}/status & /control)`
              : mode === "direct"
                ? "HTTP JSON trực tiếp (GET /api/status · POST /api/control)"
                : mode === "server"
                  ? "Qua máy chủ SEPCS (POST /api/telemetry + Poll/SSE)"
                  : "Tự động (Same-origin LAN · Offline dự phòng)",
          tele.hwOnline || appState.cloud.mqttStatus === "connected" ? "text-nv" : "text-muted",
        ],
        [
          "Cơ sở dữ liệu 24/7 (Supabase)",
          appState.cloud.sbStatus === "synced"
            ? `Đã đồng bộ (${appState.cloud.sbLogs.length} mẫu · ${appState.cloud.sbEvents.length} sự kiện)`
            : appState.cloud.sbStatus === "error"
              ? `Lỗi: ${appState.cloud.sbError}`
              : "Chưa kết nối Supabase",
          appState.cloud.sbStatus === "synced" ? "text-nv" : appState.cloud.sbStatus === "error" ? "text-err" : "text-muted",
        ],
      ];
      kvBox.innerHTML = "";
      rows.forEach(([k, v, cls]) => {
        const row = document.createElement("div");
        row.className = "kv-row";
        const sp = document.createElement("span");
        sp.textContent = k;
        const st = document.createElement("strong");
        st.className = cls ? `mono ${cls}` : "mono";
        st.textContent = v;
        row.append(sp, st);
        kvBox.append(row);
      });
    }
  } else {
    if (camPanel) camPanel.hidden = true;
    if (espPanel) espPanel.hidden = true;
    if (genPanel) genPanel.hidden = false;

    renderSensorUnits($("sen-units-grid"), active.units);

    const kvBox = $("sen-detail-kv");
    if (kvBox) {
      const allOk = active.activeCount === active.totalCount;
      const connText = allOk
        ? "Kết nối ổn định"
        : active.status === "idle"
          ? `Chưa nối mạch ${getBoardProfile().label}`
          : !tele.online
            ? "Mất kết nối Wi-Fi"
            : active.key === "esp32"
              ? appState.standalone
                ? "Chưa nối · Xem thử cục bộ"
                : "Chưa nối mạch ESP32 thật"
              : active.activeCount === 0
                ? "Mất tín hiệu"
                : "Một phần cảm biến lỗi";
      const connCls = allOk
        ? "text-nv"
        : active.status === "idle"
          ? "text-muted"
          : !tele.online
            ? "text-warn"
            : "text-err";
      const rows = [
        [
          "Số lượng hoạt động",
          `${active.activeCount}/${active.totalCount}`,
          allOk ? "text-nv" : active.status === "idle" ? "text-muted" : connCls,
        ],
        ["Trạng thái kết nối", connText, connCls],
      ];

      kvBox.innerHTML = "";
      rows.forEach(([k, v, cls]) => {
        const row = document.createElement("div");
        row.className = "kv-row";
        const sp = document.createElement("span");
        sp.textContent = k;
        const st = document.createElement("strong");
        st.className = cls ? `mono ${cls}` : "mono";
        st.textContent = v;
        row.append(sp, st);
        kvBox.append(row);
      });
    }
  }
}

/* ==================== RENDER: PAGE 3 (ĐIỀU KHIỂN) ==================== */
function ensurePillarCard(grid, idx) {
  if (pillarCardRefs[idx]) return pillarCardRefs[idx];

  const card = document.createElement("div");
  card.className = "pillar-card is-idle";

  const head = document.createElement("div");
  head.className = "pillar-head";

  const idWrap = document.createElement("div");
  idWrap.className = "pillar-id-wrap";
  const idEl = document.createElement("span");
  idEl.className = "pillar-id";
  const hwEl = document.createElement("span");
  hwEl.className = "pillar-hw";
  idWrap.append(idEl, hwEl);

  const badgeEl = document.createElement("span");
  badgeEl.className = "pillar-badge";
  head.append(idWrap, badgeEl);

  const body = document.createElement("div");
  body.className = "pillar-body";
  const powerEl = document.createElement("div");
  powerEl.className = "pillar-power mono";
  const metaEl = document.createElement("div");
  metaEl.className = "pillar-meta mono";
  body.append(powerEl, metaEl);

  const footerNode = document.createElement("div");
  footerNode.className = "pillar-idle-hint";
  footerNode.textContent = "Chỉ bật điều khiển khi súng được cắm sạc";

  card.append(head, body, footerNode);
  grid.append(card);

  const ref = {
    card,
    idEl,
    hwEl,
    badgeEl,
    powerEl,
    metaEl,
    footerNode,
    lastFooterSig: "",
  };
  pillarCardRefs[idx] = ref;
  return ref;
}

function renderControlPage(tele, camInfo) {
  const locked = tele.latched || appState.pcccAlarm;
  const act = appState.actuators;

  const modePill = $("ctl-mode-pill");
  if (modePill) {
    if (locked) {
      modePill.textContent = "Đang khóa an toàn";
      setStateClass(modePill, "status-pill", "is-err");
    } else if (!tele.online) {
      modePill.textContent = "Mất Wi-Fi";
      setStateClass(modePill, "status-pill", "is-warn");
    } else {
      const board = getBoardProfile();
      const hasCamFuse =
        Boolean(appState.hwLink.camFusion) ||
        (appState.cloud.camLastMsgAt > 0 && Date.now() - appState.cloud.camLastMsgAt < 12000);
      modePill.textContent =
        appState.hwCfg?.mode === "mqtt" && appState.cloud.mqttStatus === "connected"
          ? `EMQX · ${appState.hwLink.reportedBoard || board.label}${hasCamFuse ? " + Camera AI" : ""}`
          : appState.hwCfg?.mode === "direct" && tele.hwOnline
            ? `Trực tiếp ${appState.hwLink.reportedBoard || board.label}`
            : appState.standalone
              ? "Xem thử cục bộ"
              : "Máy chủ LAN · 5V";
      setStateClass(modePill, "status-pill", "is-ok");
    }
  }

  const pinBar = $("ctl-pin-bar");
  if (pinBar) {
    pinBar.hidden = !isControlLockedByPin();
  }

  const lockBanner = $("ctl-lock-banner");
  if (lockBanner) {
    lockBanner.hidden = !locked;
    if (locked) {
      lockBanner.textContent = appState.pcccAlarm
        ? "BÁO ĐỘNG PCCC đang bật — tắt báo động PCCC và hoàn tất 2 bước mở khóa trước khi cấp điện."
        : "Hệ thống đang khóa an toàn — hoàn tất Bước 1 (Xác nhận) → Bước 2 (Bật điện) trước khi cấp tải.";
    }
  }

  const prio = computeEffectivePriority(tele, camInfo);
  const ctlPrioBar = $("ctl-priority-bar");
  if (ctlPrioBar) {
    setStateClass(ctlPrioBar, "priority-bar", prio.cls);
    if ($("ctl-prio-badge")) {
      $("ctl-prio-badge").textContent = prio.level;
      setStateClass($("ctl-prio-badge"), "prio-badge mono", prio.cls);
    }
    if ($("ctl-prio-title")) $("ctl-prio-title").textContent = prio.title;
    if ($("ctl-prio-reason")) $("ctl-prio-reason").textContent = prio.reason;
  }

  // Gate D13
  const gateVal = $("ctl-gate-val");
  if (gateVal) {
    gateVal.textContent =
      act.gateD13 === "LOCKED"
        ? "Mở thoát hiểm (0°)"
        : act.gateD13 === "OPEN"
          ? "Đang mở (0°)"
          : "Đang đóng (90°)";
    setStateClass(
      gateVal,
      "ctrl-state mono",
      act.gateD13 === "LOCKED" ? "is-err" : act.gateD13 === "OPEN" ? "is-nv" : ""
    );
  }
  if ($("btn-gate-close")) {
    $("btn-gate-close").disabled = prio.level === "P0" || act.gateD13 === "LOCKED";
  }

  // Relay D2 (hỗ trợ Standby Zero-Power khi 0/4 xe)
  const relayVal = $("ctl-relay-val");
  const hasAnyCar = (appState.parking?.slots || []).some(
    (s) => s.occupancy === "CHARGING" || s.occupancy === "PARKED"
  );
  const isStandbyZero =
    act.relayD22 === "OFF" && !locked && tele.fsmState === "NORMAL" && !hasAnyCar;
  if (relayVal) {
    relayVal.textContent =
      act.relayD22 === "TRIPPED"
        ? "Đã ngắt khóa"
        : act.relayD22 === "ON"
          ? "Đang bật"
          : isStandbyZero
            ? "Standby (0/4 xe)"
            : "Đang tắt";
    setStateClass(
      relayVal,
      "ctrl-state mono",
      act.relayD22 === "TRIPPED"
        ? "is-err"
        : act.relayD22 === "ON"
          ? "is-nv"
          : isStandbyZero
            ? ""
            : "is-warn"
    );
  }

  const canReset = tele.online && tele.latched && tele.safeForReset && !appState.pcccAlarm;
  const canArm =
    tele.online && !tele.latched && tele.fsmState === "STOPPED" && tele.safeForReset && !appState.pcccAlarm;
  if ($("btn-relay-reset")) {
    $("btn-relay-reset").disabled = !canReset;
    $("btn-relay-reset").className = canReset ? "btn btn-nv btn-sm" : "btn btn-outline btn-sm";
  }
  if ($("btn-relay-arm")) {
    $("btn-relay-arm").disabled = !canArm;
    $("btn-relay-arm").className = canArm ? "btn btn-nv btn-sm" : "btn btn-outline btn-sm";
  }

  // Fan D4 (5 mức: 0% / 25% / 50% / 75% / 100%, mặc định 25%)
  const fanPct = getEffectiveFanLevel(tele);
  const safetyMinFan = getAutoFanLevel(tele);
  if ($("ctl-fan-val")) {
    $("ctl-fan-val").textContent = fanLevelLabel(fanPct);
    setStateClass(
      $("ctl-fan-val"),
      "ctrl-state mono",
      fanPct >= 100 ? "is-err" : fanPct >= 75 ? "is-warn" : fanPct > 0 ? "is-nv" : ""
    );
  }
  document.querySelectorAll("button[data-fan-level]").forEach((btn) => {
    const lvl = Number(btn.dataset.fanLevel);
    const active = lvl === fanPct;
    btn.setAttribute("aria-pressed", String(active));
    btn.disabled = lvl < safetyMinFan;
    btn.className = active
      ? lvl >= 100
        ? "btn btn-danger btn-sm"
        : "btn btn-nv btn-sm"
      : "btn btn-outline btn-sm";
  });

  // Buzzer D33
  if ($("ctl-buzzer-val")) {
    $("ctl-buzzer-val").textContent = act.buzzerD33 === "ON" ? "Đang kêu" : "Tắt";
    setStateClass($("ctl-buzzer-val"), "ctrl-state mono", act.buzzerD33 === "ON" ? "is-err" : "");
  }
  if ($("btn-buzzer-toggle")) {
    $("btn-buzzer-toggle").textContent = act.buzzerD33 === "ON" ? "Tắt còi" : "Bật còi";
    $("btn-buzzer-toggle").disabled = prio.level === "P0" && act.buzzerD33 === "ON";
    $("btn-buzzer-toggle").className =
      act.buzzerD33 === "ON" ? "btn btn-danger btn-sm" : "btn btn-outline btn-sm";
  }

  // Per-Pillar Controls (A01–A04)
  const slots = appState.parking?.slots || [];
  const cam = camInfo || getCameraInfo();
  const pluggedCount = slots.filter((s) => isBayPlugged(s, cam)).length;
  if ($("ctl-pillars-summary")) {
    $("ctl-pillars-summary").textContent = `${pluggedCount}/4 trụ cắm súng`;
  }

  const pillarsGrid = $("ctl-pillars-grid");
  if (pillarsGrid) {
    slots.forEach((slot, idx) => {
      const ref = ensurePillarCard(pillarsGrid, idx);
      const isA01 = slot.id === "A01";
      const isPlugged = isBayPlugged(slot, cam);
      const slotLocked =
        locked ||
        tele.isAlarm ||
        slot.occupancy === "UNDER_REPAIR" ||
        act.relayD22 === "TRIPPED";
      const power = computeBayPower(slot, tele);
      const measuring = isBayMeasuringTemp(slot, tele, cam);
      const tempTxt = !measuring
        ? "-- °C"
        : tele.tempOk
          ? `${Number(slot.temperature).toFixed(1)} °C`
          : "Lỗi nhiệt";

      const bp = getBoardProfile();
      const hasPwm = bp.hasPerSlotPwm === true;
      const chargerPins = bp.pins.chargers || ["Relay D22 · LED A01", "Relay D22 · LED A02", "Relay D22 · LED A03", "Relay D22 · LED A04"];
      const rorTxt =
        Number.isFinite(Number(slot.ror)) && Math.abs(Number(slot.ror)) >= 0.01
          ? ` · RoR ${Number(slot.ror).toFixed(2)}°C/s`
          : "";
      const pwmPct = Number.isFinite(Number(slot.chargePower))
        ? Number(slot.chargePower)
        : slot.occupancy === "CHARGING" && act.relayD22 === "ON"
          ? Number(slot.temperature) >= 40
            ? 50
            : 100
          : 0;

      ref.card.dataset.pillar = slot.id;
      ref.idEl.textContent = `Trụ ${slot.id}`;
      ref.hwEl.textContent = hasPwm ? `PWM ${chargerPins[idx] || "5V"}` : `Relay ${bp.pins.relay} · Đèn ON/OFF`;

      let stateKey = "idle";
      let cardClass = "pillar-card is-idle";
      let badgeText = "Chưa phát hiện súng sạc";
      let powerText = "0 W";
      let powerClass = "pillar-power mono";
      const bayAlign = getBayAlignment(slot, cam);
      const bayBadAlign = Boolean(
        slot.alignBlocked || slot.stopReason === "MISALIGNED_BLOCK" || isBadAlignment(bayAlign)
      );
      let metaText =
        slot.occupancy === "PARKED"
          ? bayBadAlign
            ? `${ALIGN_LABEL[bayAlign] || "Đỗ lệch"} · Chưa đỗ đúng vị trí`
            : "Đỗ đúng · Chưa phát hiện súng sạc"
          : slot.occupancy === "RESERVED"
            ? "Đang giữ chỗ 5p"
            : bayBadAlign
              ? `${ALIGN_LABEL[bayAlign] || "Đỗ lệch"} · Chưa đỗ đúng vị trí`
              : "Ô trống · Chưa phát hiện súng sạc";

      const isSlotFault = isSlotSensorFault(slot);
      if (isSlotFault) {
        stateKey = locked || tele.isAlarm ? "locked" : "slot_fault";
        cardClass = "pillar-card is-locked";
        badgeText = locked || tele.isAlarm ? "Khóa · Lỗi 4/4" : "Khóa · Lỗi CB";
        powerText = "0 W";
        powerClass = "pillar-power mono";
        metaText = "Lỗi cảm biến nhiệt & siêu âm";
      } else if (slotLocked) {
        stateKey = "locked";
        cardClass = "pillar-card is-locked";
        badgeText = "Khóa an toàn";
        powerText = "0 W";
        powerClass = "pillar-power mono";
        metaText = `Pin ${Math.round(slot.soc)}% · ${tempTxt}`;
      } else if (bayBadAlign) {
        stateKey = "misaligned";
        cardClass = "pillar-card is-stopped";
        badgeText = "P2 · Chưa đỗ đúng vị trí";
        powerText = hasPwm ? "0% PWM" : "OFF";
        powerClass = "pillar-power mono";
        metaText = `${ALIGN_LABEL[bayAlign] || "Đỗ lệch"} · Bấm cấp sạc để kiểm tra`;
      } else if (!isPlugged) {
        stateKey = "idle";
      } else if (slot.chargeFull) {
        stateKey = "full";
        cardClass = "pillar-card is-plugged is-full";
        badgeText = "Đã sạc đầy";
        powerText = "0 W";
        powerClass = "pillar-power mono";
        metaText = `Pin ${Math.round(slot.soc)}% · Đã tự ngắt`;
      } else if (slot.occludedBlocked) {
        stateKey = "stopped";
        cardClass = "pillar-card is-stopped";
        badgeText = "P2 · Camera bị che";
        powerText = hasPwm ? "0% PWM" : "OFF";
        powerClass = "pillar-power mono";
        metaText = "Fail-Safe · Chặn sạc mới tới khi hết che";
      } else if (
        slot.occupancy === "CHARGING" &&
        act.relayD22 === "ON" &&
        power.watts > 0
      ) {
        stateKey = "plugged";
        cardClass = "pillar-card is-plugged";
        badgeText = hasPwm
          ? pwmPct <= 50
            ? "Giảm tốc · 50% PWM"
            : "Đã cắm · Sạc 100%"
          : pwmPct <= 50
            ? "Đang sạc · Cảnh báo P3"
            : "Đã cắm · Đèn báo sạc ON";
        powerText = hasPwm ? `${pwmPct}% PWM` : `ON (Relay ${bp.pins.relay})`;
        powerClass = pwmPct <= 50 ? "pillar-power mono is-warn" : "pillar-power mono is-nv";
        metaText = `Pin ${Math.round(slot.soc)}% / ${slot.targetSoc || 100}% · ${tempTxt}${rorTxt}`;
      } else {
        stateKey = "stopped";
        cardClass = "pillar-card is-stopped";
        badgeText = act.relayD22 !== "ON" ? `Relay ${bp.pins.relay} tắt` : "Đã cắm · Đã ngắt";
        powerText = hasPwm ? "0% PWM" : "OFF";
        powerClass = "pillar-power mono";
        metaText = `Pin ${Math.round(slot.soc)}% · ${tempTxt}${rorTxt}`;
      }

      if (ref.card.className !== cardClass) ref.card.className = cardClass;
      if (ref.badgeEl.textContent !== badgeText) ref.badgeEl.textContent = badgeText;
      if (ref.powerEl.textContent !== powerText) ref.powerEl.textContent = powerText;
      if (ref.powerEl.className !== powerClass) ref.powerEl.className = powerClass;
      if (ref.metaEl.textContent !== metaText) ref.metaEl.textContent = metaText;

      const relayOn = act.relayD22 === "ON";
      const footerSig = `${slot.id}|${stateKey}|${relayOn}|${slotLocked}`;
      if (ref.lastFooterSig !== footerSig) {
        ref.lastFooterSig = footerSig;
        let nextFooter;
        if (stateKey === "idle") {
          nextFooter = document.createElement("div");
          nextFooter.className = "pillar-idle-hint";
          nextFooter.textContent = "Chỉ bật điều khiển khi súng được cắm sạc";
        } else if (stateKey === "slot_fault") {
          nextFooter = document.createElement("div");
          nextFooter.className = "pillar-lock-note";
          nextFooter.textContent = "Chỉ khóa riêng trụ lỗi cảm biến · Các trụ khác bình thường";
        } else if (stateKey === "locked") {
          nextFooter = document.createElement("div");
          nextFooter.className = "pillar-lock-note";
          nextFooter.textContent = "Đã ngắt khóa an toàn · Mở tại Relay tổng";
        } else if (stateKey === "full") {
          nextFooter = document.createElement("div");
          nextFooter.className = "pillar-actions";
          const unplugBtn = document.createElement("button");
          unplugBtn.type = "button";
          unplugBtn.className = "btn btn-outline btn-sm";
          unplugBtn.textContent = "Rút dây sạc";
          unplugBtn.addEventListener("click", () => {
            if (!guardControlPin()) return;
            const curSlot = appState.parking?.slots?.[idx];
            if (!curSlot) return;
            curSlot.occupancy = "PARKED";
            curSlot.cableState = "NONE";
            curSlot.chargeFull = false;
            curSlot.stopReason = "CABLE_UNPLUGGED";
            recordUserChargeStop(curSlot, "CABLE_UNPLUGGED");
            sendHardwareCommand({ slotId: curSlot.id, pillarState: "STOP", reason: "CABLE_UNPLUGGED" });
            syncCameraFromSlots();
            syncA01LoadState(getTelemetry());
            appState.lastActionSig = "";
            pushBayHistoryStep(getTelemetry(), false);
            showToast(`Đã rút dây sạc Trụ ${curSlot.id}`, "warn");
            render();
          });
          nextFooter.append(unplugBtn);
        } else if (stateKey === "plugged") {
          nextFooter = document.createElement("div");
          nextFooter.className = "pillar-actions";
          const cutBtn = document.createElement("button");
          cutBtn.type = "button";
          cutBtn.className = "btn btn-danger btn-sm";
          cutBtn.textContent = "Ngắt sạc";
          cutBtn.addEventListener("click", () => {
            if (!guardControlPin()) return;
            const curSlot = appState.parking?.slots?.[idx];
            if (!curSlot) return;
            curSlot.occupancy = "PARKED";
            curSlot.stopReason = "PILLAR_CUTOFF";
            curSlot.cableState = "CONNECTED";
            recordUserChargeStop(curSlot, "PILLAR_CUTOFF");
            syncCameraFromSlots();
            syncA01LoadState(getTelemetry());
            sendHardwareCommand({ slotId: curSlot.id, pillarState: "STOP" });
            appState.lastActionSig = "";
            pushBayHistoryStep(getTelemetry(), false);
            showToast(`Đã ngắt sạc Trụ ${curSlot.id}`, "warn");
            render();
          });
          nextFooter.append(cutBtn);
        } else {
          nextFooter = document.createElement("div");
          nextFooter.className = "pillar-actions";
          const resumeBtn = document.createElement("button");
          resumeBtn.type = "button";
          resumeBtn.className = "btn btn-nv btn-sm";
          resumeBtn.textContent = stateKey === "misaligned" ? "Bắt đầu sạc" : "Cấp sạc lại";
          resumeBtn.disabled = slotLocked || (!relayOn && stateKey !== "misaligned");
          resumeBtn.addEventListener("click", () => {
            if (!guardControlPin()) return;
            const curSlot = appState.parking?.slots?.[idx];
            if (!curSlot) return;
            const curTele = getTelemetry();
            const curLocked =
              curTele.latched ||
              appState.pcccAlarm ||
              curTele.isAlarm ||
              curSlot.occupancy === "UNDER_REPAIR";
            if (curLocked) {
              showToast("Không thể cấp sạc khi hệ thống đang khóa khẩn cấp PCCC", "warn");
              return;
            }
            const curCam = getCameraInfo();
            const curAlign = getBayAlignment(curSlot, curCam);
            if (isBadAlignment(curAlign)) {
              triggerMisalignedChargeRejection(curSlot, curAlign, false);
              syncCameraFromSlots();
              syncA01LoadState(getTelemetry());
              render();
              return;
            }
            if (appState.actuators.relayD22 !== "ON") {
              showToast(`Không thể cấp sạc khi Relay ${getBoardProfile().pins.relay} đang tắt`, "warn");
              return;
            }
            if (isCameraOccluded() && curSlot.occupancy !== "CHARGING") {
              showToast(`P2 Fail-Safe: Camera đang bị che — tạm chặn cấp sạc mới tại ô ${curSlot.id}`, "warn");
              return;
            }
            if (!isBayPlugged(curSlot, curCam)) {
              showToast(`Chưa phát hiện súng sạc tại ô ${curSlot.id} — Vui lòng cắm dây sạc vào xe trước khi sạc`, "warn");
              return;
            }
            curSlot.occupancy = "CHARGING";
            curSlot.stopReason = null;
            curSlot.cableState = "CONNECTED";
            curSlot.chargeFull = false;
            if (curSlot.soc >= (curSlot.targetSoc || 100)) {
              curSlot.targetSoc = 100;
            }
            recordUserChargeStart(curSlot);
            syncCameraFromSlots();
            syncA01LoadState(getTelemetry());
            sendHardwareCommand({ slotId: curSlot.id, pillarState: "CHARGING" });
            appState.lastActionSig = "";
            pushBayHistoryStep(getTelemetry(), false);
            showToast(`Đã cấp sạc lại Trụ ${curSlot.id}`);
            render();
          });
          nextFooter.append(resumeBtn);
        }
        ref.card.replaceChild(nextFooter, ref.footerNode);
        ref.footerNode = nextFooter;
      }
    });
  }

  if ($("ctl-note")) {
    const board = getBoardProfile();
    $("ctl-note").textContent =
      appState.hwCfg?.mode === "mqtt" && appState.cloud.mqttStatus === "connected"
        ? `Đang gửi lệnh 2 chiều qua EMQX Cloud (${appState.cloudCfg.mqttPrefix}/control) tới ${appState.hwLink.reportedBoard || board.label}.`
        : appState.hwCfg?.mode === "direct" && tele.hwOnline
          ? `Đang gửi lệnh điều khiển trực tiếp tới mạch ${appState.hwLink.reportedBoard || board.label} qua Wi-Fi LAN (${getDirectEspBaseUrl()}).`
          : tele.hwOnline
            ? `Lệnh điều khiển áp dụng cho mô hình thử nghiệm 5V · ${board.label} đang kết nối trực tuyến.`
            : `Lệnh điều khiển áp dụng cho mô hình thử nghiệm 5V · ${board.label}: Chưa nối (cấu hình tại mục Cảm biến).`;
  }
}

/* ==================== RENDER: PAGE 4 (AN TOÀN) ==================== */
function setActuatorTile(id, text, toneClass) {
  const el = $(id);
  if (!el) return;
  el.textContent = text;
  setStateClass(el, "act-val mono", toneClass);
  const tile = el.closest(".act-tile");
  if (tile) setStateClass(tile, "act-tile", toneClass);
}

function renderSafetyPage(tele) {
  const badge = $("saf-state-badge");
  if (badge) {
    badge.textContent = appState.pcccAlarm
      ? "PCCC Khẩn cấp"
      : !tele.online
        ? "Mất Wi-Fi"
        : fsmVi(tele.fsmState);
    setStateClass(
      badge,
      "status-pill",
      !tele.online ? "is-warn" : tele.isAlarm ? "is-err" : tele.isWarn ? "is-warn" : "is-ok"
    );
  }

  // 6-State FSM Strip
  document.querySelectorAll("#fsm-strip .fsm-step").forEach((el) => {
    el.classList.toggle("is-active", el.dataset.fsm === tele.fsmState);
  });

  // 6-Tier Priority Engine Strip (P0 -> P5)
  const prio = computeEffectivePriority(tele, getCameraInfo());
  document.querySelectorAll("#prio-strip .prio-step").forEach((el) => {
    el.classList.toggle("is-active", el.dataset.prio === prio.level);
  });
  const safPrioReason = $("saf-prio-reason");
  if (safPrioReason) {
    safPrioReason.textContent = `${prio.level} · ${prio.reason}`;
    safPrioReason.className =
      "panel-meta mono " +
      (prio.level === "P0" || prio.level === "P1"
        ? "text-err"
        : prio.level === "P2" || prio.level === "P3"
          ? "text-warn"
          : "text-nv");
  }

  // Active Rule Highlight in Threshold Table (khớp mạch ESP32: 40°C / 60°C / RoR 0.5 / Gas 40% & 95%)
  const maxSlotRor = (appState.parking?.slots || []).reduce(
    (mx, s) => (Number.isFinite(Number(s.ror)) ? Math.max(mx, Number(s.ror)) : mx),
    0
  );
  let activeRule = "NORMAL";
  if (!tele.tempOk || !tele.gasOk || tele.fsmState === "FAULT") {
    activeRule = "FAULT";
  } else if (appState.pcccAlarm || (tele.gasOk && tele.gas >= 95)) {
    activeRule = "GAS";
  } else if ((tele.tempOk && tele.temp >= 60) || maxSlotRor >= 0.5) {
    activeRule = "HOT";
  } else if (tele.latched || tele.fsmState === "STOPPED") {
    activeRule = "RECOVERY";
  } else if (tele.fsmState === "WARNING" || (tele.tempOk && tele.temp >= 40) || (tele.gasOk && tele.gas >= 40)) {
    activeRule = "WARNING";
  }

  document.querySelectorAll(".threshold-table tbody tr[data-rule]").forEach((tr) => {
    tr.classList.toggle("is-active-rule", tr.dataset.rule === activeRule);
  });

  // 2-Step Recovery Controls & 5s Stability Countdown
  const canReset = tele.online && tele.latched && tele.safeForReset && !appState.pcccAlarm;
  const canArm =
    tele.online && !tele.latched && tele.fsmState === "STOPPED" && tele.safeForReset && !appState.pcccAlarm;

  const btnReset = $("saf-btn-reset");
  const btnArm = $("saf-btn-arm");
  if (btnReset) {
    btnReset.disabled = !canReset;
    btnReset.className = canReset ? "btn btn-nv" : "btn btn-outline";
  }
  if (btnArm) {
    btnArm.disabled = !canArm;
    btnArm.className = canArm ? "btn btn-nv" : "btn btn-outline";
  }

  const hint = $("saf-recovery-hint");
  if (hint) {
    if (appState.pcccAlarm) {
      hint.textContent = "Đang báo động PCCC · Tắt PCCC ở mục Mô phỏng để khôi phục";
      hint.className = "panel-meta mono text-err";
    } else if (!tele.online) {
      hint.textContent = `Mất Wi-Fi (${Math.round(tele.sampleAgeMs / 1000)}s) · Lõi tại chỗ: ${fsmVi(tele.localState)}`;
      hint.className = "panel-meta mono text-warn";
    } else if (tele.latched && !tele.safeForReset) {
      const waitSec = Math.max(1, Math.ceil(tele.resetWaitMs / 1000));
      const belowThresh = tele.tempOk && tele.temp < 40 && tele.gasOk && tele.gas < 40;
      hint.textContent = belowThresh
        ? `Đang ổn định an toàn: còn ${waitSec}s trước Bước 1`
        : "Đang khóa ngắt · Cần nhiệt < 40°C & khí < 40% rồi xác nhận";
      hint.className = "panel-meta mono text-warn";
    } else if (tele.latched && tele.safeForReset) {
      hint.textContent = "Đã an toàn · Bấm 1. Xác nhận an toàn";
      hint.className = "panel-meta mono text-nv";
    } else if (tele.fsmState === "STOPPED") {
      hint.textContent = "Đã mở khóa · Bấm 2. Bật cấp điện";
      hint.className = "panel-meta mono text-nv";
    } else if (tele.fsmState === "WARNING") {
      hint.textContent = "Cảnh báo ≥ 40°C (giảm sạc 50%) · Ngắt khẩn ở 60°C hoặc RoR ≥ 0,5°C/s";
      hint.className = "panel-meta mono text-warn";
    } else {
      hint.textContent = "Hệ thống an toàn";
      hint.className = "panel-meta mono text-nv";
    }
  }

  // Charging Vehicles List
  const slots = appState.parking?.slots || [];
  const chargingSlots = slots.filter(
    (s) => s.occupancy === "CHARGING" && !tele.isAlarm && !appState.pcccAlarm
  );
  const chgCountEl = $("saf-charging-count");
  if (chgCountEl) {
    chgCountEl.textContent = `${chargingSlots.length} xe`;
    chgCountEl.className = "mono " + (chargingSlots.length > 0 ? "text-nv" : "");
  }
  const chgList = $("saf-charging-list");
  if (chgList) {
    chgList.innerHTML = "";
    if (chargingSlots.length === 0) {
      const empty = document.createElement("div");
      empty.className = "charging-empty";
      empty.textContent = "Không có xe đang sạc";
      chgList.append(empty);
    } else {
      chargingSlots.forEach((slot) => {
        const power = computeBayPower(slot, tele);
        const item = document.createElement("div");
        item.className = "charging-item";

        const head = document.createElement("div");
        head.className = "charging-item-main";
        const bayName = document.createElement("strong");
        bayName.className = "mono";
        bayName.textContent = `Ô ${slot.id}`;
        const pill = document.createElement("span");
        pill.className = `status-pill ${power.watts > 0 ? "is-ok" : "is-warn"}`;
        pill.textContent = `${Math.round(slot.soc)}% / ${slot.targetSoc || 100}%`;
        head.append(bayName, pill);

        const meta = document.createElement("div");
        meta.className = "charging-item-meta mono";
        const tSpan = document.createElement("span");
        tSpan.textContent = tele.tempOk ? `${Number(slot.temperature).toFixed(1)} °C` : "Lỗi nhiệt";
        const pSpan = document.createElement("span");
        pSpan.className = power.watts > 0 ? "text-nv" : "text-warn";
        pSpan.textContent = power.text;
        const sSpan = document.createElement("span");
        sSpan.textContent = power.sub;
        meta.append(tSpan, pSpan, sSpan);

        item.append(head, meta);
        chgList.append(item);
      });
    }
  }

  // Independent Gas & Temperature Bars + Telemetry Summary
  const gasPct = tele.gasOk ? Math.max(0, Math.min(100, Math.round(tele.gas))) : 0;
  const tempIdle = isTempIdle(tele);
  const safGasVal = $("saf-gas-val");
  if (safGasVal) {
    const gTxt = tele.gasOk ? `Khí ${gasPct}%` : "Khí Lỗi";
    const tTxt = !tele.tempOk
      ? "Nhiệt Lỗi"
      : tempIdle || tele.temp === null
        ? "Nhiệt -- °C"
        : `${tele.temp.toFixed(1)} °C`;
    safGasVal.textContent = `${gTxt} · ${tTxt}`;
  }

  const safGasReading = $("saf-gas-reading");
  if (safGasReading) {
    safGasReading.textContent = tele.gasOk ? `${gasPct} %` : "Lỗi";
    setStateClass(
      safGasReading,
      "meter-reading mono",
      !tele.gasOk || gasPct >= 95 ? "is-err" : gasPct >= 40 ? "is-warn" : "is-nv"
    );
  }

  const safGasBar = $("saf-gas-bar");
  if (safGasBar) {
    safGasBar.style.width = `${gasPct}%`;
    setStateClass(
      safGasBar,
      "gas-meter-fill",
      !tele.gasOk || gasPct >= 95 ? "is-err" : gasPct >= 40 ? "is-warn" : ""
    );
  }

  const safTempReading = $("saf-temp-reading");
  const safTempBar = $("saf-temp-bar");
  if (!tele.tempOk) {
    if (safTempReading) {
      safTempReading.textContent = "Lỗi";
      setStateClass(safTempReading, "meter-reading mono", "is-err");
    }
    if (safTempBar) {
      safTempBar.style.width = "0%";
      setStateClass(safTempBar, "gas-meter-fill", "is-err");
    }
  } else if (tempIdle || tele.temp === null) {
    if (safTempReading) {
      safTempReading.textContent = "-- °C";
      setStateClass(safTempReading, "meter-reading mono", "is-muted");
    }
    if (safTempBar) {
      safTempBar.style.width = "0%";
      setStateClass(safTempBar, "gas-meter-fill", "");
    }
  } else {
    const tempPct = Math.max(0, Math.min(100, ((tele.temp - 20) / 50) * 100));
    const tempTone = tele.temp >= 60 ? "is-err" : tele.temp >= 40 ? "is-warn" : "";
    if (safTempReading) {
      safTempReading.textContent = `${tele.temp.toFixed(1)} °C`;
      setStateClass(safTempReading, "meter-reading mono", tempTone || "is-nv");
    }
    if (safTempBar) {
      safTempBar.style.width = `${tempPct.toFixed(1)}%`;
      setStateClass(safTempBar, "gas-meter-fill", tempTone);
    }
  }

  if (appState.activePage === "safety") {
    drawSparklineCanvas($("saf-sparkline"), tele, "both");
  }

  // 5 Actuator Tiles
  const act = appState.actuators;
  const safHasCar = slots.some((s) => s.occupancy === "CHARGING" || s.occupancy === "PARKED");
  const safStandbyZero =
    act.relayD22 === "OFF" && !tele.latched && tele.fsmState === "NORMAL" && !safHasCar;
  setActuatorTile(
    "act-relay",
    act.relayD22 === "TRIPPED"
      ? "Đã ngắt khóa"
      : act.relayD22 === "ON"
        ? "Đang bật"
        : safStandbyZero
          ? "Standby (0/4)"
          : "Đang tắt",
    act.relayD22 === "TRIPPED"
      ? "is-err"
      : act.relayD22 === "ON"
        ? "is-ok"
        : safStandbyZero
          ? "is-muted"
          : "is-warn"
  );
  const activeChargeCount = slots.filter((s) => s.occupancy === "CHARGING").length;
  setActuatorTile(
    "act-load",
    act.relayD22 === "TRIPPED"
      ? "Đã ngắt PCCC"
      : act.relayD22 !== "ON"
        ? safStandbyZero
          ? "Standby (0/4)"
          : "Đã ngắt"
        : activeChargeCount > 0
          ? `Đang cấp (${activeChargeCount}/4 trụ)`
          : "Chờ sạc (0/4)",
    act.relayD22 === "TRIPPED"
      ? "is-err"
      : activeChargeCount > 0 && act.relayD22 === "ON"
        ? "is-ok"
        : "is-muted"
  );
  const safFanPct = getEffectiveFanLevel(tele);
  setActuatorTile(
    "act-fan",
    fanLevelLabel(safFanPct),
    safFanPct >= 100 ? "is-err" : safFanPct >= 75 ? "is-warn" : safFanPct > 0 ? "is-ok" : "is-muted"
  );
  setActuatorTile(
    "act-buzzer",
    act.buzzerD33 === "ON" ? "Đang kêu" : "Tắt",
    act.buzzerD33 === "ON" ? "is-err" : "is-muted"
  );
  setActuatorTile(
    "act-gate",
    act.gateD13 === "LOCKED"
      ? "Mở thoát hiểm (0°)"
      : act.gateD13 === "OPEN"
        ? "Đang mở (0°)"
        : "Đóng (90°)",
    act.gateD13 === "LOCKED" ? "is-err" : act.gateD13 === "OPEN" ? "is-ok" : "is-muted"
  );

  // Supabase Cloud History Table
  const sbMeta = $("saf-cloud-meta");
  const sbBody = $("saf-cloud-tbody");
  if (sbMeta) {
    if (appState.cloud.sbStatus === "synced") {
      sbMeta.textContent = `Supabase · ${appState.cloud.sbLogs.length} mẫu · ${appState.cloud.sbEvents.length} sự kiện`;
    } else if (appState.cloud.sbStatus === "error") {
      sbMeta.textContent = `Lỗi Supabase: ${appState.cloud.sbError}`;
    } else {
      sbMeta.textContent = hasSupabaseConfig() ? "Sẵn sàng đồng bộ Supabase" : "Chưa cấu hình Supabase";
    }
  }
  if (sbBody) {
    const rows = appState.cloud.sbLogs.slice(0, 12);
    if (!rows.length) {
      sbBody.innerHTML =
        '<tr><td colspan="5" class="text-muted">Kết nối Supabase trong mục Cảm biến → Mạch ESP để xem &amp; lưu lịch sử 24/7.</td></tr>';
    } else {
      sbBody.innerHTML = "";
      rows.forEach((r) => {
        const tr = document.createElement("tr");
        const dt = r.created_at
          ? new Date(r.created_at).toLocaleString("vi-VN", { hour: "2-digit", minute: "2-digit", second: "2-digit", day: "2-digit", month: "2-digit" })
          : "--";
        const tStr = r.temp_c != null ? `${Number(r.temp_c).toFixed(1)}°C` : "--";
        const gStr = r.gas_pct != null ? `${r.gas_pct}%` : "--";
        const dStr = r.dist_cm != null ? `${Number(r.dist_cm).toFixed(1)}cm` : "--";
        const cells = [
          dt,
          `${r.slot_id || "--"} · ${r.board || "ESP"}`,
          `${OCC_LABEL[r.occupancy] || r.occupancy || "--"} · ${fsmVi(r.fsm_state || "NORMAL")}`,
          `${tStr} · Khí ${gStr} · ${dStr}`,
          `${r.fan_pct ?? 25}% · ${r.source || "cloud"}`,
        ];
        cells.forEach((txt, cIdx) => {
          const td = document.createElement("td");
          if (cIdx === 0 || cIdx === 3 || cIdx === 4) td.className = "mono";
          td.textContent = txt;
          tr.append(td);
        });
        sbBody.append(tr);
      });
    }
  }
}

/* ==================== RENDER: PAGE 6 (MÔ PHỎNG) ==================== */
function getSimTargetIndices() {
  if (appState.simTargetSlot === "all") return [0, 1, 2, 3];
  const idx = Math.max(0, Math.min(3, Number(appState.simTargetSlot) - 1));
  return [idx];
}

function renderSimulatePage(tele, camInfo) {
  document.querySelectorAll(".seg-btn[data-sim-slot]").forEach((btn) => {
    const active = btn.dataset.simSlot === appState.simTargetSlot;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", String(active));
  });

  const simSlots = appState.parking?.slots || [];
  const targetIndices = getSimTargetIndices();
  const targetSlots = targetIndices.map((i) => simSlots[i]).filter(Boolean);

  // Per-bay thermal active state (based on targeted bay(s))
  const maxTargetTemp = targetSlots.reduce(
    (mx, s) => (Number.isFinite(Number(s.temperature)) ? Math.max(mx, Number(s.temperature)) : mx),
    28
  );
  const activeThermal =
    !tele.online || appState.pcccAlarm
      ? ""
      : maxTargetTemp >= 60
        ? "DANGER"
        : maxTargetTemp >= 40
          ? "WARN"
          : "NORMAL";
  document.querySelectorAll("button[data-sim-thermal]").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.simThermal === activeThermal);
  });

  // Per-bay sensor connection active states (HC-SR04 & Temp independently)
  const allTargetUltraOk = targetSlots.length > 0 && targetSlots.every((s) => s.ultraSensorOk !== false);
  const allTargetUltraFault = targetSlots.length > 0 && targetSlots.every((s) => s.ultraSensorOk === false);
  const allTargetTempOk = targetSlots.length > 0 && targetSlots.every((s) => s.tempSensorOk !== false);
  const allTargetTempFault = targetSlots.length > 0 && targetSlots.every((s) => s.tempSensorOk === false);
  document.querySelectorAll("button[data-sim-unit]").forEach((btn) => {
    const v = btn.dataset.simUnit;
    const match =
      (v === "ultra:ok" && allTargetUltraOk) ||
      (v === "ultra:fault" && allTargetUltraFault) ||
      (v === "temp:ok" && allTargetTempOk) ||
      (v === "temp:fault" && allTargetTempFault);
    btn.classList.toggle("is-active", match);
  });

  // Lot-wide gas PCCC active state
  const activeGas =
    !tele.online || !tele.gasOk || appState.pcccAlarm
      ? ""
      : tele.gas >= 95
        ? "DANGER"
        : tele.gas >= 40
          ? "WARN"
          : "NORMAL";
  document.querySelectorAll("button[data-sim-gas]").forEach((btn) => {
    btn.classList.toggle("is-active", btn.dataset.simGas === activeGas);
  });

  // Lot-wide connectivity active states (Camera AI, ESP32, Gas Sensor)
  const camOkNow = Boolean(tele.online && camInfo.online);
  const camOccNow = isCameraOccluded();
  const espOkNow = Boolean(tele.hwOnline);
  const gasSensOkNow = Boolean(tele.online && tele.gasOk);
  document.querySelectorAll("button[data-sim-lot]").forEach((btn) => {
    const v = btn.dataset.simLot;
    const match =
      (v === "cam:ok" && camOkNow && !camOccNow) ||
      (v === "cam:occluded" && camOkNow && camOccNow) ||
      (v === "cam:fault" && !camOkNow) ||
      (v === "esp:ok" && espOkNow) ||
      (v === "esp:off" && !espOkNow) ||
      (v === "gas:ok" && gasSensOkNow) ||
      (v === "gas:fault" && !gasSensOkNow);
    btn.classList.toggle("is-active", match);
  });

  const faultedCount = getFaultedSlots().length;

  const pcccBtn = $("btn-sim-pccc");
  if (pcccBtn) {
    pcccBtn.classList.toggle("is-active", appState.pcccAlarm);
    pcccBtn.textContent = appState.pcccAlarm
      ? "TẮT BÁO ĐỘNG PCCC"
      : "BÁO ĐỘNG PCCC (CHÁY KHẨN CẤP)";
  }

  const pcccBanner = $("sim-pccc-banner");
  if (pcccBanner) pcccBanner.hidden = !appState.pcccAlarm;

  const statusTag = $("sim-status-tag");
  if (statusTag) {
    if (appState.pcccAlarm) {
      statusTag.textContent = "BÁO ĐỘNG PCCC";
      setStateClass(statusTag, "status-pill", "is-err");
    } else if (!tele.online) {
      statusTag.textContent = "Mất Wi-Fi";
      setStateClass(statusTag, "status-pill", "is-warn");
    } else if (tele.isFault) {
      statusTag.textContent = faultedCount === 0 && !tele.gasOk ? "Lỗi cảm biến khí MQ-135" : "Lỗi CB 4/4 · Nghiêm trọng";
      setStateClass(statusTag, "status-pill", "is-err");
    } else if (tele.isAlarm) {
      statusTag.textContent = "Nguy cơ cháy · Đã ngắt";
      setStateClass(statusTag, "status-pill", "is-err");
    } else if (tele.isWarn) {
      statusTag.textContent = "Cảnh báo T°";
      setStateClass(statusTag, "status-pill", "is-warn");
    } else if (faultedCount > 0) {
      statusTag.textContent = `Khóa ${faultedCount}/4 ô lỗi CB`;
      setStateClass(statusTag, "status-pill", "is-warn");
    } else {
      statusTag.textContent = "Bình thường";
      setStateClass(statusTag, "status-pill", "is-ok");
    }
  }

  const targetPill = $("sim-target-pill");
  if (targetPill) {
    targetPill.textContent =
      appState.simTargetSlot === "all"
        ? "Mục tiêu: Tất cả (A01–A04)"
        : `Mục tiêu: Ô ${appState.simTargetSlot} (A0${appState.simTargetSlot})`;
  }

  const prioInfo = computeEffectivePriority(tele, camInfo);
  const ioPrio = $("sim-io-prio");
  if (ioPrio) {
    ioPrio.textContent = `${prioInfo.level} · ${prioInfo.level === "P0" ? "PCCC" : prioInfo.level === "P1" ? "Khóa CB" : prioInfo.level === "P2" ? "Cổng sạc" : prioInfo.level === "P3" ? "Điều tiết" : prioInfo.level === "P4" ? "Thủ công" : "An toàn"}`;
    ioPrio.className = `sim-io-v mono ${prioInfo.level === "P0" || prioInfo.level === "P1" ? "is-err" : prioInfo.level === "P2" || prioInfo.level === "P3" ? "is-warn" : "is-ok"}`;
  }
  const ioRelay = $("sim-io-relay");
  if (ioRelay) {
    const rState = appState.actuators?.relayD22 || "OFF";
    ioRelay.textContent =
      rState === "TRIPPED" || appState.pcccAlarm
        ? "NGẮT PCCC"
        : rState === "ON"
          ? "ĐÓNG"
          : "TẮT";
    ioRelay.className = `sim-io-v mono ${rState === "TRIPPED" || appState.pcccAlarm ? "is-err" : rState === "ON" ? "is-ok" : "is-warn"}`;
  }
  const ioFan = $("sim-io-fan");
  if (ioFan) {
    const fanPct = getEffectiveFanLevel(tele);
    ioFan.textContent = `${fanPct}%`;
    ioFan.className = `sim-io-v mono ${fanPct >= 100 ? "is-err" : fanPct >= 50 ? "is-warn" : "is-ok"}`;
  }
  const ioGas = $("sim-io-gas");
  if (ioGas) {
    if (!tele.online) {
      ioGas.textContent = "--%";
      ioGas.className = "sim-io-v mono";
    } else if (!tele.gasOk) {
      ioGas.textContent = "Lỗi CB";
      ioGas.className = "sim-io-v mono is-err";
    } else {
      const g = Math.round(Number(tele.gas) || 0);
      ioGas.textContent = `${g}%`;
      ioGas.className = `sim-io-v mono ${g >= 95 ? "is-err" : g >= 40 ? "is-warn" : "is-ok"}`;
    }
  }

  const logEl = $("sim-log-line");
  if (logEl) logEl.textContent = appState.simLogText;

  const grid = $("sim-preview-grid");
  if (!grid) return;
  const slots = appState.parking?.slots || [];
  grid.innerHTML = "";

  slots.forEach((slot, idx) => {
    const occupied = slot.occupancy === "CHARGING" || slot.occupancy === "PARKED";
    const isFault = tele.isAlarm || appState.pcccAlarm || slot.occupancy === "UNDER_REPAIR";
    const isCharging = slot.occupancy === "CHARGING" && !isFault;
    const al = getBayAlignment(slot, camInfo);
    const cb = getBayCable(slot, camInfo);
    const isTarget = targetIndices.includes(idx);

    const card = document.createElement("button");
    card.type = "button";
    const cls = ["sim-bay"];
    if (isTarget) cls.push("is-target");
    if (appState.pcccAlarm) cls.push("is-pccc");
    else if (isFault) cls.push("is-danger");
    else if (tele.isWarn) cls.push("is-warn");

    if (!occupied) cls.push("is-empty");
    else if (al === "MISALIGNED") cls.push("is-misaligned");
    else if (al === "TILTED") cls.push("is-tilted");
    else cls.push("is-aligned");
    if (isCharging) cls.push("is-charging");

    card.className = cls.join(" ");
    card.dataset.previewSlot = String(idx + 1);

    const head = document.createElement("div");
    head.className = "sim-bay-head";
    const idEl = document.createElement("span");
    idEl.className = "sim-bay-id";
    idEl.textContent = `Ô ${idx + 1}`;
    const tagEl = document.createElement("span");
    tagEl.className = "sim-bay-tag mono";
    tagEl.textContent = slot.id;
    head.append(idEl, tagEl);

    const carWrap = document.createElement("div");
    carWrap.className = "sim-bay-car";
    carWrap.setAttribute("aria-hidden", "true");
    const evMode = isFault
      ? "FAULT"
      : isCharging
        ? "CHARGING"
        : slot.occupancy === "RESERVED"
          ? "RESERVED"
          : occupied
            ? "PARKED"
            : "EMPTY";
    carWrap.innerHTML = buildEvCarSvg(evMode, al);

    const statusEl = document.createElement("div");
    statusEl.className = "sim-bay-status";
    statusEl.textContent = appState.pcccAlarm
      ? "Báo động PCCC"
      : isFault
        ? "Đã ngắt khóa"
        : slot.chargeFull && cb === "CONNECTED"
          ? "Đã sạc đầy"
          : isCharging
            ? `Đang sạc · ${Math.round(slot.soc)}%`
            : occupied
              ? `${ALIGN_LABEL[al] || "Đúng vạch"}`
              : "Ô trống";

    const measuring = isBayMeasuringTemp(slot, tele, camInfo);
    const subEl = document.createElement("div");
    subEl.className = "sim-bay-sub mono";
    subEl.textContent =
      cb === "CONNECTED"
        ? !tele.tempOk
          ? "Lỗi cảm biến nhiệt"
          : measuring
            ? `Đã cắm · ${Number(slot.temperature).toFixed(1)}°C`
            : slot.chargeFull
              ? "Sạc đầy · -- °C"
              : "Đã cắm · -- °C"
        : occupied
          ? "Chưa cắm súng"
          : "Sẵn sàng đón xe";

    const extraEl = document.createElement("div");
    extraEl.className = "sim-bay-extra mono";
    const gasVal = tele.online && tele.gasOk ? `${Math.round(Number(tele.gas) || 0)}%` : !tele.gasOk ? "Lỗi khí" : "--%";
    const sensIssue = slot.ultraSensorOk === false || slot.tempSensorOk === false;
    extraEl.textContent = sensIssue
      ? `${slot.ultraSensorOk === false ? "Lỗi HC-SR04" : ""}${slot.ultraSensorOk === false && slot.tempSensorOk === false ? " · " : ""}${slot.tempSensorOk === false ? "Lỗi nhiệt" : ""}`
      : occupied
        ? `Pin ${Math.round(Number(slot.soc) || 0)}% · Khí ${gasVal}`
        : `Nhiệt -- °C · Khí ${gasVal}`;

    const infoWrap = document.createElement("div");
    infoWrap.className = "sim-bay-info";
    infoWrap.append(statusEl, subEl, extraEl);

    const bodyWrap = document.createElement("div");
    bodyWrap.className = "sim-bay-body";
    bodyWrap.append(carWrap, infoWrap);

    card.append(head, bodyWrap);
    card.addEventListener("click", () => {
      appState.simTargetSlot = String(idx + 1);
      appState.simLogText = `Đang chọn mục tiêu mô phỏng: Ô ${idx + 1} (${slot.id}).`;
      renderSimulatePage(getTelemetry(), getCameraInfo());
      requestAnimationFrame(() => {
        const curCard = $("sim-preview-grid")?.children?.[idx];
        if (curCard) centerSelectedElement(curCard, { block: "center", inline: "center", smooth: true });
      });
    });
    grid.append(card);
  });
}

/* ==================== MASTER RENDER ==================== */
function render() {
  if (!appState.parking) return;
  const tele = getTelemetry();
  syncA01LoadState(tele);
  const camInfo = getCameraInfo();
  renderGlobal(tele);
  switch (appState.activePage) {
    case "parking":
      renderParkingPage(tele, camInfo);
      break;
    case "sensors":
      renderSensorsPage(tele, camInfo);
      break;
    case "control":
      renderControlPage(tele, camInfo);
      break;
    case "safety":
      renderSafetyPage(tele);
      break;
    case "history":
      renderUserHistoryPage();
      break;
    case "simulate":
      renderSimulatePage(tele, camInfo);
      break;
    default:
      break;
  }
  broadcastAdminFeedIfNeeded(tele);
  monitorLiveIncidentPopups(tele, camInfo);
}
