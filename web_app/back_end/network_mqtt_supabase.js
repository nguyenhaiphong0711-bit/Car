/* ============================================================================
 * SEPCS Web App — Back-End Module 3/4: HTTP/ESP32 Bridge, EMQX MQTT & Supabase
 * ============================================================================
 * Chịu trách nhiệm:
 * - Cầu nối HTTP tới Cloud Hub & mạch ESP32/ESP8266 trực tiếp (LAN/Wi-Fi)
 * - Client MQTT 3.1.1 thuần JavaScript qua WebSocket (EMQX Cloud TLS)
 * - Đồng bộ và ghi log lịch sử lên Supabase Cloud Database (PostgREST)
 * ============================================================================ */
"use strict";

/* ==================== NETWORK API + UNIVERSAL ESP32/ESP8266 BRIDGE ==================== */
function normalizeBaseUrl(rawHost) {
  const clean = String(rawHost || "").trim().replace(/\/+$/, "");
  if (!clean) return "";
  if (/^https?:\/\//i.test(clean)) return clean;
  return `http://${clean}`;
}

function getServerBaseUrl() {
  if (appState.hwCfg?.mode === "server") {
    return normalizeBaseUrl(appState.camCfg?.lanIp);
  }
  if (window.location.protocol === "file:") return "";
  return "";
}

function getDirectEspBaseUrl() {
  return normalizeBaseUrl(appState.hwCfg?.directHost);
}

async function rawFetch(path, body, options) {
  const optsArg = options || {};
  const base = optsArg.baseUrl !== undefined ? optsArg.baseUrl : getServerBaseUrl();
  const url = /^https?:\/\//i.test(path) ? path : `${base}${path}`;
  const isCrossOrigin = /^https?:\/\//i.test(url) && !url.startsWith(window.location.origin);
  const headers = {};
  if (body) headers["Content-Type"] = "application/json";
  const tok = String(appState.camCfg?.token || "").trim();
  if (tok.length >= 24 && (optsArg.useAuth || isCrossOrigin)) {
    headers.Authorization = `Bearer ${tok}`;
  }

  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timeoutMs = Number(optsArg.timeoutMs) || 2600;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  const fetchOpts = {
    method: body ? "POST" : "GET",
    credentials: isCrossOrigin ? "omit" : "same-origin",
    headers,
    signal: controller ? controller.signal : undefined,
  };
  if (body) fetchOpts.body = JSON.stringify(body);

  const t0 = performance.now();
  try {
    const res = await fetch(url, fetchOpts);
    const latencyMs = Math.max(1, Math.round(performance.now() - t0));
    let data = {};
    try {
      data = await res.json();
    } catch (_) {
      data = {};
    }
    return { ok: res.ok, status: res.status, data, latencyMs };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function recordHistorySample(tele) {
  const slots = appState.parking?.slots || [];
  if (!slots.length) return;
  const info = tele || getTelemetry();
  const board = getBoardProfile();
  const nowIso = new Date().toISOString();
  const fanPct = getEffectiveFanLevel(info);
  const camInfo = getCameraInfo();
  const src = appState.hwLink.source || (appState.standalone ? "local" : "server");
  slots.forEach((slot, i) => {
    const dist = appState.hwLink.distancesCm[i];
    appState.historyLog.push({
      time: nowIso,
      board: appState.hwLink.reportedBoard || board.label,
      source: src,
      slot: slot.id,
      status: slot.occupancy || "EMPTY",
      alignment: getBayAlignment(slot, camInfo),
      cable: getBayCable(slot, camInfo),
      tempC: slot.tempSensorOk !== false && Number.isFinite(Number(slot.temperature))
        ? Number(slot.temperature).toFixed(1)
        : "",
      gasPct: info.gasOk && Number.isFinite(info.gas) ? Math.round(info.gas) : "",
      distCm: Number.isFinite(dist) ? Number(dist).toFixed(1) : "",
      fanPct,
    });
  });
  if (appState.historyLog.length > 2400) {
    appState.historyLog.splice(0, appState.historyLog.length - 2400);
  }
}

function csvEscapeCell(val) {
  let s = val == null ? "" : String(val);
  if (/^[=+\-@\t\r]/.test(s)) {
    s = "'" + s;
  }
  return `"${s.replace(/"/g, '""')}"`;
}

function isSafeImageDataUrl(url) {
  const s = String(url || "").trim();
  return /^data:image\/(?:jpeg|jpg|png|webp);base64,[A-Za-z0-9+/=\s]+$/i.test(s);
}

function exportHistoryCsv() {
  const sbRows = (appState.cloud?.sbLogs || []).map((r) => ({
    time: r.created_at || "",
    board: r.board || getBoardProfile().label,
    source: r.source || "supabase",
    slot: r.slot_id || "",
    status: r.occupancy || "EMPTY",
    alignment: r.alignment || "NONE",
    cable: r.cable_state || "NONE",
    tempC: r.temp_c != null ? Number(r.temp_c).toFixed(1) : "",
    gasPct: r.gas_pct != null ? Math.round(r.gas_pct) : "",
    distCm: r.dist_cm != null ? Number(r.dist_cm).toFixed(1) : "",
    fanPct: r.fan_pct ?? 25,
  }));
  if (!appState.historyLog.length && !sbRows.length) recordHistorySample(getTelemetry());
  const combined = sbRows.length ? sbRows.concat(appState.historyLog) : appState.historyLog;
  const header = "time,board,source,slot,status,alignment,cable,temp_C,gas_pct,dist_cm,fan_pct";
  const lines = combined.map((r) =>
    [r.time, r.board, r.source, r.slot, r.status, r.alignment, r.cable, r.tempC, r.gasPct, r.distCm, r.fanPct]
      .map(csvEscapeCell)
      .join(",")
  );
  const csv = "\ufeff" + header + "\r\n" + lines.join("\r\n");
  const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `sepcs-${getBoardProfile().key}-log.csv`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 500);
  showToast(`Đã xuất ${combined.length} dòng lịch sử CSV`);
}

function ingestCameraAndBench(camPayload) {
  if (!camPayload || typeof camPayload !== "object") return;
  appState.cam = camPayload;
  const slots = appState.parking?.slots || [];
  const board = getBoardProfile();
  const dists = Array.isArray(camPayload.ultrasonicDistancesCm) ? camPayload.ultrasonicDistancesCm : null;
  if (dists) {
    for (let i = 0; i < 4; i++) {
      appState.hwLink.distancesCm[i] = Number.isFinite(Number(dists[i])) ? Number(dists[i]) : null;
    }
  }
  if (Number.isFinite(Number(camPayload.gateDistanceCm))) {
    appState.hwLink.gateDistanceCm = Number(camPayload.gateDistanceCm);
  }
  if (camPayload.benchMode) {
    appState.hwLink.benchMode = camPayload.benchMode;
  }

  const bench = camPayload.benchMeasurements;
  if (bench && typeof bench === "object") {
    if (Array.isArray(bench.temperaturesC)) {
      bench.temperaturesC.forEach((tc, i) => {
        const slot = slots[i];
        if (!slot) return;
        if (Number.isFinite(Number(tc))) {
          slot.temperature = Number(Number(tc).toFixed(1));
          slot.tempSensorOk = true;
        } else if (tc === null) {
          slot.tempSensorOk = false;
        }
      });
    }
    if (Number.isFinite(Number(bench.gasAdc))) {
      const adcMax = Number(bench.adcMax) || board.adcMax || 4095;
      const gasPct = Math.max(0, Math.min(100, Math.round((Number(bench.gasAdc) / adcMax) * 100)));
      if (!appState.safety) appState.safety = createBaselineSafety();
      if (!appState.safety.hardware) appState.safety.hardware = { online: true, telemetry: cloneObj(appState.safety.demo.telemetry) };
      if (!appState.safety.hardware.telemetry) appState.safety.hardware.telemetry = cloneObj(appState.safety.demo.telemetry);
      appState.safety.hardware.online = true;
      appState.safety.hardware.telemetry.sensors.gas = gasPct;
      appState.safety.hardware.telemetry.sensors.gas_ok = true;
    }
  }

  if (camPayload.ultrasonicFresh && appState.safety?.hardware?.telemetry) {
    appState.safety.hardware.online = true;
  }
}

function ingestDirectEspPayload(data, latencyMs, opts) {
  if (!data || typeof data !== "object") return;
  const options = opts && typeof opts === "object" ? opts : {};
  const sourceTag = String(options.sourceTag || "direct");
  const skipRender = Boolean(options.skipRender);
  if (!appState.parking) initStandaloneData();
  if (!appState.safety) appState.safety = createBaselineSafety();
  if (typeof data.profile === "string" && data.profile.trim()) {
    appState.hwLink.reportedProfile = data.profile.trim();
  }
  const board = getBoardProfile();
  const reported = String(data.board || board.label).trim();
  const adcMax = Number(data.adc_max || data.adcMax) || (/8266/i.test(reported) ? 1023 : board.adcMax);

  appState.standalone = false;
  appState.simOverrideActive = false;
  appState.offlineElapsedSec = 0;
  appState.hwLink.status = "connected";
  appState.hwLink.source = sourceTag;
  appState.hwLink.latencyMs = latencyMs;
  appState.hwLink.lastSyncAt = Date.now();
  appState.hwLink.reportedBoard = reported;
  appState.hwLink.adcMax = adcMax;
  appState.hwLink.camFusion = Boolean(data.camFusion);
  if (typeof data.localIp === "string" && data.localIp.trim() && data.localIp !== "0.0.0.0") {
    appState.hwLink.slaveIp = data.localIp.trim();
  }
  if (typeof data.espNowMaster === "boolean") {
    appState.hwLink.espNowMaster = data.espNowMaster;
  } else if (/ESP8266-MASTER/i.test(reported)) {
    appState.hwLink.espNowMaster = true;
  }
  if (typeof data.espNowPaired === "boolean") {
    appState.hwLink.espNowPaired = data.espNowPaired;
  } else if (typeof data.espNowMasterPaired === "boolean") {
    appState.hwLink.espNowPaired = data.espNowMasterPaired;
  }
  if (typeof data.masterIp === "string" && data.masterIp.trim() && data.masterIp !== "0.0.0.0") {
    appState.hwLink.masterIp = data.masterIp.trim();
  }
  if (typeof data.masterMac === "string" && data.masterMac.trim()) {
    appState.hwLink.masterMac = data.masterMac.trim();
  }
  if (Number.isFinite(Number(data.masterChannel)) && Number(data.masterChannel) > 0) {
    appState.hwLink.masterChannel = Number(data.masterChannel);
  }
  if (typeof data.masterDisplay === "string" && data.masterDisplay.trim()) {
    appState.hwLink.masterDisplay = data.masterDisplay.trim();
  }
  if (typeof data.masterPins === "string" && data.masterPins.trim()) {
    appState.hwLink.masterPins = data.masterPins.trim();
  }
  if (typeof data.edgePaired === "boolean") {
    appState.hwLink.fusionSynced = data.edgePaired;
    if (data.edgePaired && String(data.edgePeer || "").toLowerCase() === "camera_vision") {
      appState.hwLink.fusionMode = "direct_cam_esp_udp";
    } else if (!data.edgePaired && appState.hwLink.fusionMode === "direct_cam_esp_udp") {
      appState.hwLink.fusionMode = "";
    }
  }
  if (typeof data.camOccluded === "boolean") appState.hwLink.camOccluded = data.camOccluded;
  appState.hwLink.priorityLevel = typeof data.priorityLevel === "string" ? data.priorityLevel.toUpperCase() : "";
  appState.hwLink.priorityReason = typeof data.priorityReason === "string" ? data.priorityReason : "";
  appState.hwLink.lastError = "";

  const slots = appState.parking.slots || [];
  const inSlots = Array.isArray(data.slots) ? data.slots : [];
  const camFresh = Boolean(appState.cloud.camPayload) && Date.now() - appState.cloud.camLastMsgAt < 12000;
  const camLive = camFresh && !appState.cloud.camPayload?.occluded;
  const camDetails = camLive && Array.isArray(appState.cloud.camPayload.details) ? appState.cloud.camPayload.details : [];
  const validTemps = [];
  inSlots.forEach((raw, idx) => {
    const slot = slots.find((s) => s.id === raw.id) || slots[idx];
    if (!slot) return;
    const camD = camDetails[idx] || null;
    const keepReserved = slot.occupancy === "RESERVED" && Number(slot.reservedRemainingSec || 0) > 0;
    if (typeof raw.status === "string" && OCC_LABEL[raw.status]) {
      if (!(raw.status === "EMPTY" && keepReserved)) {
        slot.occupancy = raw.status;
        if (raw.status !== "EMPTY") slot.reservedRemainingSec = 0;
      }
    } else if (typeof raw.occupied === "boolean") {
      if (!raw.occupied) {
        if (!keepReserved) slot.occupancy = "EMPTY";
      } else if (slot.occupancy === "EMPTY" || slot.occupancy === "RESERVED") {
        slot.occupancy = raw.cable === "CONNECTED" ? "CHARGING" : "PARKED";
        slot.reservedRemainingSec = 0;
      }
    }
    if (camD && camD.cableState) {
      slot.cableState = camD.cableState;
    } else if (typeof raw.cable === "string") {
      slot.cableState = raw.cable;
    }
    if (camD && camD.alignment) {
      slot.alignment = camD.alignment;
    } else if (typeof raw.alignment === "string") {
      slot.alignment = raw.alignment;
    }
    if (Number.isFinite(Number(raw.soc))) slot.soc = Number(raw.soc);
    if (typeof raw.tempOk === "boolean") slot.tempSensorOk = raw.tempOk;
    if (typeof raw.tempActive === "boolean") {
      slot.tempActive = raw.tempActive;
    } else {
      slot.tempActive = slot.occupancy === "CHARGING";
    }
    if (raw.tempC !== null && raw.tempC !== undefined && Number.isFinite(Number(raw.tempC))) {
      slot.temperature = Number(Number(raw.tempC).toFixed(1));
      if (slot.tempSensorOk !== false && slot.tempActive !== false) validTemps.push(slot.temperature);
    }
    if (typeof raw.ultraOk === "boolean") slot.ultraSensorOk = raw.ultraOk;
    slot.ultraOutOfRange =
      Boolean(raw.ultraOor) ||
      (slot.ultraSensorOk !== false && Number.isFinite(Number(raw.distCm)) && Number(raw.distCm) >= 199.5);
    if (Number.isFinite(Number(raw.chargePower))) slot.chargePower = Number(raw.chargePower);
    if (Number.isFinite(Number(raw.ror))) slot.ror = Number(raw.ror);
    slot.alignBlocked = Boolean(raw.alignBlocked);
    if (slot.alignBlocked) {
      slot.stopReason = "MISALIGNED_BLOCK";
      if (!slot.alignment || slot.alignment === "NONE" || slot.alignment === "ALIGNED") {
        slot.alignment = "MISALIGNED";
      }
    } else if (slot.stopReason === "MISALIGNED_BLOCK") {
      slot.stopReason = "";
    }
    if (!slot.alignBlocked && (slot.occupancy === "EMPTY" || slot.alignment === "ALIGNED")) {
      if (appState.cloud.alignAlert?.slotId === slot.id) {
        appState.cloud.alignAlert = null;
      }
      if (String(appState.cloud.dismissedAlertKey || "").startsWith(`${slot.id}:`)) {
        appState.cloud.dismissedAlertKey = "";
      }
    }
    slot.occludedBlocked = Boolean(raw.occludedBlocked);
    appState.hwLink.distancesCm[slot.slotNum - 1] = Number.isFinite(Number(raw.distCm)) ? Number(raw.distCm) : null;
    if (Number.isFinite(Number(raw.confirmSec))) {
      if (!Array.isArray(appState.hwLink.confirmSec)) appState.hwLink.confirmSec = [0, 0, 0, 0];
      if (!Array.isArray(appState.hwLink.confirmBaseSec)) appState.hwLink.confirmBaseSec = [0, 0, 0, 0];
      if (!Array.isArray(appState.hwLink.confirmUpdatedAt)) appState.hwLink.confirmUpdatedAt = [0, 0, 0, 0];
      const secVal = Number(raw.confirmSec);
      const sIdx = slot.slotNum - 1;
      const prevDisp = Number(appState.hwLink.confirmSec[sIdx] || 0);
      // Chống tụt lùi 1-2s khi gói MQTT đến chậm hơn bộ làm mượt; chỉ reset về 0 khi ESP báo 0 thật sự
      if (secVal > 0 && prevDisp > secVal && prevDisp - secVal <= 3) {
        appState.hwLink.confirmBaseSec[sIdx] = secVal;
        appState.hwLink.confirmUpdatedAt[sIdx] = Date.now();
      } else {
        appState.hwLink.confirmSec[sIdx] = secVal;
        appState.hwLink.confirmBaseSec[sIdx] = secVal;
        appState.hwLink.confirmUpdatedAt[sIdx] = Date.now();
      }
    }
    if (Number.isFinite(Number(raw.confirmTargetSec))) {
      appState.hwLink.confirmTargetSec = Number(raw.confirmTargetSec);
    }
    ensureSlotFields(slot);
  });

  const anyProbeActive = slots.some((s) => s.tempActive === true);
  const hasTopTemp =
    data.temperature !== null && data.temperature !== undefined && Number.isFinite(Number(data.temperature));
  const maxTemp = validTemps.length ? Math.max(...validTemps) : hasTopTemp ? Number(data.temperature) : null;
  const tempOk = data.temp_ok !== false && (!anyProbeActive || maxTemp !== null);
  let gasPct = null;
  if (Number.isFinite(Number(data.gas_adc ?? data.gasAdc))) {
    appState.hwLink.gasAdc = Number(data.gas_adc ?? data.gasAdc);
  }
  if (Number.isFinite(Number(data.gas_pct ?? data.gasPct ?? data.gas))) {
    gasPct = Math.max(0, Math.min(100, Number(data.gas_pct ?? data.gasPct ?? data.gas)));
  } else if (Number.isFinite(Number(data.gas_adc ?? data.gasAdc))) {
    gasPct = Math.max(0, Math.min(100, Math.round((Number(data.gas_adc ?? data.gasAdc) / adcMax) * 100)));
  }
  const gasOk = data.gas_ok !== false && gasPct !== null;

  const fsmState = String(data.state || (data.latched ? "TRIPPED" : "NORMAL")).toUpperCase();
  const faultedCountNow = slots.filter((s) => s.tempSensorOk === false || s.ultraSensorOk === false).length;
  const isStationFault = fsmState === "FAULT" && (faultedCountNow >= 4 || gasOk === false);
  const latched = Boolean(data.latched) || fsmState === "TRIPPED" || isStationFault;
  const act = data.actuators || {};
  const teleObj = {
    sensors: {
      temperature: maxTemp,
      gas: gasPct,
      temp_ok: tempOk,
      gas_ok: gasOk,
    },
    controller: {
      state: fsmState === "FAULT" && !isStationFault ? "WARNING" : fsmState,
      reason: String(data.reason || "direct_esp"),
      latched,
      safe_for_reset: Boolean(data.safe_for_reset ?? (!latched || (tempOk && (maxTemp === null || maxTemp < 40) && gasOk && gasPct < 40))),
      reset_wait_ms: Number(data.reset_wait_ms ?? 0),
      relay_request: act.relay ? act.relay === "ON" : !latched,
      fan_request: Number(act.fanLevel || 25) > 25,
      buzzer_request: act.buzzer === "ON" || latched,
    },
  };
  appState.safety.demo.online = true;
  appState.safety.demo.telemetry = cloneObj(teleObj);
  appState.safety.hardware = { online: true, telemetry: teleObj };

  if (act.relay) appState.actuators.relayD22 = act.relay;
  if (Number.isFinite(Number(act.fanLevel))) {
    const fVal = Number(act.fanLevel);
    const snapped = [0, 25, 50, 75, 100].reduce((best, c) =>
      Math.abs(c - fVal) < Math.abs(best - fVal) ? c : best
    );
    appState.actuators.fanLevel = snapped;
    appState.actuators.fanD4 = snapped > 0 ? "ON" : "OFF";
  }
  if (act.buzzer) appState.actuators.buzzerD33 = act.buzzer;
  if (act.gate) {
    appState.actuators.gateD13 = act.gate;
    if (appState.parking?.protection) appState.parking.protection.servoD13 = act.gate;
  }

  syncCameraFromSlots();
  syncActuatorsFromSafety();
  syncA01LoadState(getTelemetry());
  seedBayHistories(false);
  recordHistorySample(getTelemetry());
  if (!skipRender) render();
}

async function pollDirectEsp(showFeedback) {
  const base = getDirectEspBaseUrl();
  if (!base) return false;
  try {
    const res = await rawFetch("/api/status", null, { baseUrl: base, timeoutMs: 2400 });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    ingestDirectEspPayload(res.data, res.latencyMs);
    if (showFeedback) {
      showToast(`Đã kết nối ${appState.hwLink.reportedBoard || getBoardProfile().label} (${res.latencyMs} ms)`);
    }
    return true;
  } catch (err) {
    appState.hwLink.status = "error";
    appState.hwLink.lastError = err?.name === "AbortError" ? "Quá thời gian phản hồi (timeout)" : (err?.message || "Không kết nối được bo mạch");
    if (appState.safety?.hardware) appState.safety.hardware.online = false;
    if (!appState.parking) initStandaloneData();
    if (showFeedback) {
      showToast(`Không nối được ${base} · ${appState.hwLink.lastError}`, "err");
    }
    render();
    return false;
  }
}

/* ==================== PURE-JS MQTT 3.1.1 OVER WEBSOCKET (EMQX CLOUD) ==================== */
function createMqttClient({ url, username, password, clientId, topics, onConnect, onMessage, onClose, onError }) {
  const enc = new TextEncoder();
  const dec = new TextDecoder();
  let ws = null;
  let buf = new Uint8Array(0);
  let pingTimer = null;
  let pktId = 1;
  let connected = false;
  let closedByUser = false;

  const nextId = () => {
    pktId = (pktId % 65535) + 1;
    return pktId;
  };

  const concatBytes = (parts) => {
    let total = 0;
    parts.forEach((p) => (total += p.length));
    const out = new Uint8Array(total);
    let off = 0;
    parts.forEach((p) => {
      out.set(p, off);
      off += p.length;
    });
    return out;
  };

  const encodeVarInt = (n) => {
    const out = [];
    let x = n;
    do {
      let b = x % 128;
      x = Math.floor(x / 128);
      if (x > 0) b |= 0x80;
      out.push(b);
    } while (x > 0);
    return new Uint8Array(out);
  };

  const encodeStr = (s) => {
    const b = enc.encode(String(s || ""));
    return concatBytes([new Uint8Array([(b.length >> 8) & 0xff, b.length & 0xff]), b]);
  };

  const buildConnect = () => {
    const hasUser = Boolean(username);
    const hasPass = Boolean(password);
    let flags = 0x02; // Clean Session
    if (hasUser) flags |= 0x80;
    if (hasPass) flags |= 0x40;
    const vh = new Uint8Array([0x00, 0x04, 0x4d, 0x51, 0x54, 0x54, 0x04, flags, 0x00, 30]);
    const payloadParts = [encodeStr(clientId || `sepcs-web-${randomHex(8)}`)];
    if (hasUser) payloadParts.push(encodeStr(username));
    if (hasPass) payloadParts.push(encodeStr(password));
    const body = concatBytes([vh, ...payloadParts]);
    return concatBytes([new Uint8Array([0x10]), encodeVarInt(body.length), body]);
  };

  const buildSubscribe = (topicList) => {
    const id = nextId();
    const parts = [new Uint8Array([(id >> 8) & 0xff, id & 0xff])];
    topicList.forEach((t) => {
      parts.push(encodeStr(t), new Uint8Array([0x01]));
    });
    const body = concatBytes(parts);
    return concatBytes([new Uint8Array([0x82]), encodeVarInt(body.length), body]);
  };

  const buildPublish = (topic, payloadStr, qos, retain) => {
    const q = qos ? 1 : 0;
    const tBytes = encodeStr(topic);
    const pBytes = enc.encode(String(payloadStr || ""));
    const parts = [tBytes];
    if (q === 1) {
      const id = nextId();
      parts.push(new Uint8Array([(id >> 8) & 0xff, id & 0xff]));
    }
    parts.push(pBytes);
    const body = concatBytes(parts);
    const hdr = 0x30 | (q << 1) | (retain ? 0x01 : 0x00);
    return concatBytes([new Uint8Array([hdr]), encodeVarInt(body.length), body]);
  };

  const sendBytes = (bytes) => {
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength));
      return true;
    }
    return false;
  };

  const drainBuffer = () => {
    while (buf.length >= 2) {
      const typeFlags = buf[0];
      const pktType = typeFlags >> 4;
      let mult = 1;
      let remLen = 0;
      let pos = 1;
      let validLen = false;
      while (pos < buf.length) {
        const b = buf[pos++];
        remLen += (b & 0x7f) * mult;
        if ((b & 0x80) === 0) {
          validLen = true;
          break;
        }
        mult *= 128;
        if (pos > 5) {
          buf = new Uint8Array(0);
          try {
            if (ws) ws.close();
          } catch (_) {}
          return;
        }
      }
      if (!validLen || buf.length < pos + remLen) return;
      const body = buf.subarray(pos, pos + remLen);
      buf = buf.subarray(pos + remLen);

      if (pktType === 2) {
        // CONNACK
        const rc = body.length >= 2 ? body[1] : 1;
        if (rc === 0) {
          connected = true;
          if (Array.isArray(topics) && topics.length) sendBytes(buildSubscribe(topics));
          clearInterval(pingTimer);
          pingTimer = setInterval(() => {
            sendBytes(new Uint8Array([0xc0, 0x00]));
          }, 24000);
          if (onConnect) onConnect();
        } else {
          if (onError) onError(`EMQX từ chối kết nối (CONNACK rc=${rc})`);
          disconnect();
        }
      } else if (pktType === 3) {
        // PUBLISH
        const qos = (typeFlags >> 1) & 0x03;
        const retained = Boolean(typeFlags & 0x01);
        if (body.length >= 2) {
          const tLen = (body[0] << 8) | body[1];
          let cursor = 2 + tLen;
          if (cursor <= body.length) {
            const topic = dec.decode(body.subarray(2, cursor));
            if (qos > 0 && cursor + 2 <= body.length) {
              const pid = (body[cursor] << 8) | body[cursor + 1];
              cursor += 2;
              const ackType = qos === 2 ? 0x50 : 0x40;
              sendBytes(new Uint8Array([ackType, 0x02, (pid >> 8) & 0xff, pid & 0xff]));
            }
            const text = dec.decode(body.subarray(cursor));
            if (onMessage) onMessage(topic, text, retained);
          }
        }
      }
    }
  };

  const connect = () => {
    try {
      ws = new WebSocket(url, ["mqtt"]);
      ws.binaryType = "arraybuffer";
    } catch (err) {
      if (onError) onError(err?.message || "URL WebSocket không hợp lệ");
      return;
    }
    ws.onopen = () => {
      sendBytes(buildConnect());
    };
    ws.onmessage = (ev) => {
      if (!(ev.data instanceof ArrayBuffer)) return;
      const chunk = new Uint8Array(ev.data);
      buf = concatBytes([buf, chunk]);
      drainBuffer();
    };
    ws.onerror = () => {
      if (!closedByUser && onError) onError("Không kết nối được EMQX WebSocket");
    };
    ws.onclose = () => {
      const wasConnected = connected;
      connected = false;
      clearInterval(pingTimer);
      if (onClose) onClose(closedByUser, wasConnected);
    };
  };

  const publish = (topic, payload, qos, retain) => {
    if (!connected) return false;
    const text = typeof payload === "string" ? payload : JSON.stringify(payload);
    return sendBytes(buildPublish(topic, text, qos, Boolean(retain)));
  };

  const disconnect = () => {
    closedByUser = true;
    connected = false;
    clearInterval(pingTimer);
    try {
      sendBytes(new Uint8Array([0xe0, 0x00]));
    } catch (_) {}
    try {
      if (ws) ws.close();
    } catch (_) {}
    ws = null;
  };

  connect();
  return {
    publish,
    disconnect,
    isConnected: () => connected,
  };
}

function disconnectEmqxMqtt(silent) {
  if (appState.cloud.mqttClient) {
    appState.cloud.mqttClient.disconnect();
    appState.cloud.mqttClient = null;
  }
  appState.cloud.mqttStatus = "idle";
  appState.cloud.mqttLwt = "unknown";
  if (!silent) {
    showToast("Đã ngắt kết nối EMQX Cloud");
    render();
  }
}

function connectEmqxMqtt(showFeedback) {
  const cfg = appState.cloudCfg;
  const url = String(cfg.mqttUrl || "").trim();
  if (!url || !/^wss?:\/\//i.test(url)) {
    if (showFeedback) {
      showToast("Nhập URL EMQX WebSocket hợp lệ (vd: wss://...emqxsl.com:8084/mqtt)", "warn");
    }
    return false;
  }
  disconnectEmqxMqtt(true);
  const prefix = cfg.mqttPrefix || "sepcs/v1/lot1";
  const topics = [
    `${prefix}/fused`,
    `${prefix}/status`,
    `${prefix}/lwt`,
    `${prefix}/hub_lwt`,
    `${prefix}/camera`,
    `${prefix}/alert_photo`,
    `${prefix}/admin_feed`,
  ];
  appState.cloud.mqttStatus = "connecting";
  appState.cloud.mqttError = "";
  render();

  const t0 = performance.now();
  appState.cloud.mqttClient = createMqttClient({
    url,
    username: cfg.mqttUser,
    password: cfg.mqttPass,
    clientId: `sepcs-web-${randomHex(8)}`,
    topics,
    onConnect: () => {
      const lat = Math.max(1, Math.round(performance.now() - t0));
      appState.cloud.mqttStatus = "connected";
      appState.cloud.mqttError = "";
      appState.hwLink.status = "connected";
      appState.hwLink.source = "mqtt";
      appState.hwLink.latencyMs = lat;
      appState.hwLink.lastError = "";
      if (showFeedback) showToast(`Đã kết nối EMQX Cloud (${lat} ms)`);
      render();
    },
    onMessage: (topic, text, retained) => {
      appState.cloud.mqttLastMsgAt = Date.now();
      if (topic.endsWith("/hub_lwt")) {
        const val = String(text || "").trim().toLowerCase();
        appState.cloud.hubLwt = val === "online" ? "online" : "offline";
        if (appState.cloud.hubLwt === "offline") {
          appState.cloud.camLastMsgAt = 0;
          appState.cloud.camPayload = null;
          appState.hwLink.camOccluded = false;
          syncCameraFromSlots();
        }
        render();
        return;
      }
      if (topic.endsWith("/lwt")) {
        const val = String(text || "").trim().toLowerCase();
        appState.cloud.mqttLwt = val === "online" ? "online" : "offline";
        if (val !== "online") {
          appState.hwLink.camFusion = false;
          appState.hwLink.lastSyncAt = 0;
          appState.hwLink.fusionSynced = false;
          appState.hwLink.fusionMode = "";
          appState.hwLink.espNowPaired = false;
          if (!appState.simOverrideActive) {
            initEmptyLiveState();
          }
          if (appState.safety?.hardware) {
            appState.safety.hardware.online = false;
          }
        } else if (appState.safety?.hardware?.telemetry) {
          appState.safety.hardware.online = true;
        }
        render();
        return;
      }
      let data = null;
      try {
        data = JSON.parse(text);
      } catch (_) {
        return;
      }
      if (topic.endsWith("/admin_feed")) {
        if (appState.simOverrideActive && isAdminUser()) return;
        if (!data.active || (data.ts && Date.now() - Number(data.ts) > 60000)) {
          if (appState.cloud.adminFeedActive) {
            appState.cloud.adminFeedActive = false;
            appState.cloud.adminFeedAt = 0;
            render();
          }
          return;
        }
        if (!appState.parking) initEmptyLiveState();
        appState.cloud.adminFeedActive = true;
        appState.cloud.adminFeedAt = Date.now();
        if (Array.isArray(data.slots)) {
          data.slots.forEach((s, idx) => {
            const dst = appState.parking.slots[idx];
            if (!dst || !s) return;
            if (s.occupancy) dst.occupancy = s.occupancy;
            if (Number.isFinite(Number(s.soc))) dst.soc = Number(s.soc);
            if (Number.isFinite(Number(s.targetSoc))) dst.targetSoc = Number(s.targetSoc);
            if (Number.isFinite(Number(s.temperature))) dst.temperature = Number(s.temperature);
            if (s.alignment) dst.alignment = s.alignment;
            if (s.cableState) dst.cableState = s.cableState;
            dst.tempSensorOk = s.tempSensorOk !== false;
            dst.ultraSensorOk = s.ultraSensorOk !== false;
          });
        }
        if (Number.isFinite(Number(data.fanLevel))) appState.actuators.fanLevel = Number(data.fanLevel);
        if (data.relayD22) appState.actuators.relayD22 = data.relayD22;
        if (data.gateD13) appState.actuators.gateD13 = data.gateD13;
        appState.pcccAlarm = Boolean(data.pcccAlarm);
        if (appState.safety?.demo?.telemetry) {
          const dt = appState.safety.demo.telemetry;
          if (dt.sensors) {
            if (Number.isFinite(Number(data.gas))) dt.sensors.gas = Number(data.gas);
            dt.sensors.gas_ok = data.gasOk !== false;
            if (Number.isFinite(Number(data.temp))) dt.sensors.temperature = Number(data.temp);
          }
          if (dt.controller && data.fsmState) {
            dt.controller.state = String(data.fsmState);
            dt.controller.latched = Boolean(data.latched || data.pcccAlarm);
            dt.controller.relay_request = data.relayD22 === "ON";
          }
        }
        syncCameraFromSlots();
        render();
        return;
      }
      if (topic.endsWith("/alert_photo")) {
        if (data.cleared) {
          if (!appState.cloud.alignAlert || !data.slotId || appState.cloud.alignAlert.slotId === data.slotId) {
            appState.cloud.alignAlert = null;
          }
          if (!data.slotId || String(appState.cloud.dismissedAlertKey || "").startsWith(`${data.slotId}:`)) {
            appState.cloud.dismissedAlertKey = "";
          }
        } else {
          const sid = String(data.slotId || "A01");
          const alCode = String(data.alignment || "MISALIGNED").toUpperCase();
          const prev = appState.cloud.alignAlert;
          const isUserAttempt = data.userChargeAttempt === true;
          const matchesActive = Boolean(prev && prev.slotId === sid);
          // Chỉ hiển thị thông báo & ảnh bằng chứng khi người dùng bấm cấp sạc (userChargeAttempt=true)
          // hoặc nâng cấp ảnh thật cho panel từ chối sạc đang mở trên cùng tab.
          if (!isUserAttempt && !matchesActive) {
            return;
          }
          const alertKey = `${sid}:${alCode}`;
          const isNewRemoteEvent = isUserAttempt && !matchesActive;
          const nextImg = isSafeImageDataUrl(data.imageDataUrl)
            ? String(data.imageDataUrl).trim()
            : prev?.slotId === sid && isSafeImageDataUrl(prev.imageDataUrl)
              ? prev.imageDataUrl
              : "";
          appState.cloud.dismissedAlertKey = "";
          appState.cloud.alignAlert = {
            slotId: sid,
            alignment: alCode,
            alignmentLabel: String(data.alignmentLabel || ALIGN_LABEL[alCode] || "Đỗ lệch"),
            reason: String(
              data.reason ||
                `Từ chối cấp nguồn sạc — Ô ${sid} đỗ chưa đúng vị trí. Vui lòng đỗ lại đúng giữa vạch sơn.`
            ),
            timeText: String(data.timeText || new Date().toLocaleString("vi-VN")),
            source: String(data.source || "camera_live"),
            userChargeAttempt: true,
            imageDataUrl: nextImg,
          };
          if (!appState.parking) initEmptyLiveState();
          const targetSlot = (appState.parking.slots || []).find((s) => s.id === sid);
          if (targetSlot) {
            targetSlot.alignment = alCode;
            targetSlot.alignBlocked = true;
            targetSlot.occupancy = "PARKED";
            targetSlot.stopReason = "MISALIGNED_BLOCK";
            targetSlot.tempActive = false;
          }
          if (isNewRemoteEvent && appState.cloud.dismissedAlertKey !== alertKey) {
            pushPopupNotification({
              key: `p2_align_${sid}`,
              title: "Đỗ chưa đúng vị trí · Chặn cấp sạc",
              body: appState.cloud.alignAlert.reason,
              severity: "warn",
              slotId: sid,
              force: true,
            });
            showToast(`Từ chối cấp sạc ${sid} — Xe chưa đỗ đúng vị trí`, "err");
          }
        }
        render();
      } else if (topic.endsWith("/fused")) {
        // Gói đồng bộ hợp nhất 1 nhịp (Camera AI <-> ESP32 đã bắt tay xong tại Cloud Hub trước khi lên Web!)
        if (appState.cloud.hubLwt === "offline") return;
        if (data.hubTs && Date.now() - Number(data.hubTs) > 120000) return;
        if (!appState.parking) initEmptyLiveState();
        appState.cloud.hubLwt = "online";
        appState.cloud.lastFusedTs = Date.now();
        appState.cloud.lastFusedHubTs = Number(data.hubTs || 0);

        const hs = data.handshake || {};
        appState.hwLink.fusionMode = String(hs.mode || "");
        appState.hwLink.fusionRttMs = Number.isFinite(Number(hs.rttMs)) ? Number(hs.rttMs) : null;
        appState.hwLink.fusionSynced = Boolean(hs.synced);

        // 1. Nạp phần trạng thái phần cứng ESP32 đã đồng bộ (nếu có và không trong mô phỏng)
        if (data.esp && typeof data.esp === "object" && !appState.simOverrideActive) {
          appState.cloud.mqttLwt = "online";
          const latVal = appState.hwLink.fusionRttMs != null ? Math.round(appState.hwLink.fusionRttMs) : appState.hwLink.latencyMs || 15;
          const srcTag =
            hs.mode === "direct_cam_esp_udp" || hs.mode === "lan_udp" || hs.mode === "lan_udp_event"
              ? "lan_fusion"
              : "mqtt";
          ingestDirectEspPayload(data.esp, latVal, { sourceTag: srcTag, skipRender: true });
        }

        // 2. Nạp đồng thời phần Camera AI trong cùng 1 chu kỳ rồi mới render đúng 1 lần (0 lệch pha!)
        const camData = data.camera;
        if (camData && typeof camData === "object") {
          appState.cloud.camLastMsgAt = Date.now();
          appState.cloud.camPayload = camData;
          appState.simCamOnline = true;
          const camOccluded = Boolean(camData.occluded);
          appState.hwLink.camOccluded = camOccluded;
          if (!camOccluded) {
            ingestCameraAndBench(camData);
            if (Array.isArray(camData.details)) {
              camData.details.forEach((d, idx) => {
                const slot = appState.parking.slots[idx];
                if (!slot || !d) return;
                slot.occludedBlocked = false;
                if (d.alignment) slot.alignment = d.alignment;
                if (d.cableState) slot.cableState = d.cableState;
                const badAlign = d.occupied && (d.alignment === "TILTED" || d.alignment === "MISALIGNED");
                slot.alignBlocked = Boolean(badAlign);
                if (badAlign) {
                  slot.occupancy = "PARKED";
                  slot.stopReason = "MISALIGNED_BLOCK";
                  slot.tempActive = false;
                } else if (!d.occupied || d.alignment === "ALIGNED") {
                  if (appState.cloud.alignAlert?.slotId === slot.id) {
                    appState.cloud.alignAlert = null;
                  }
                  if (String(appState.cloud.dismissedAlertKey || "").startsWith(`${slot.id}:`)) {
                    appState.cloud.dismissedAlertKey = "";
                  }
                }
                if (!badAlign && typeof d.occupied === "boolean" && !appState.safety?.hardware?.online) {
                  const keepRes = slot.occupancy === "RESERVED" && Number(slot.reservedRemainingSec || 0) > 0;
                  if (!d.occupied) {
                    if (!keepRes) slot.occupancy = "EMPTY";
                  } else {
                    slot.occupancy = d.cableState === "CONNECTED" ? "CHARGING" : "PARKED";
                    slot.reservedRemainingSec = 0;
                  }
                }
              });
            }
          }
          if (typeof camData.pcccAlarm === "boolean" && !appState.simOverrideActive) appState.pcccAlarm = camData.pcccAlarm;
        }
        syncActuatorsFromSafety();
        render();
      } else if (topic.endsWith("/camera")) {
        // Nếu gói /fused cùng hubTs vừa xử lý xong -> bỏ qua echo /camera để tránh render 2 nhịp!
        if (data.hubTs && Number(data.hubTs) === Number(appState.cloud.lastFusedHubTs || 0)) return;
        // Bỏ qua gói retained cũ nếu Hub đã offline hoặc timestamp quá cũ (>120s) tránh báo ảo Camera
        if (appState.cloud.hubLwt === "offline") return;
        if (data.hubTs && Date.now() - Number(data.hubTs) > 120000) return;
        if (!appState.parking) initEmptyLiveState();
        appState.cloud.hubLwt = "online";
        appState.cloud.camLastMsgAt = Date.now();
        appState.cloud.camPayload = data;
        appState.simCamOnline = true;
        const camOccluded = Boolean(data.occluded);
        appState.hwLink.camOccluded = camOccluded;
        if (!camOccluded) {
          ingestCameraAndBench(data);
          if (Array.isArray(data.details)) {
            data.details.forEach((d, idx) => {
              const slot = appState.parking.slots[idx];
              if (!slot || !d) return;
              slot.occludedBlocked = false;
              if (d.alignment) slot.alignment = d.alignment;
              if (d.cableState) slot.cableState = d.cableState;
              const badAlign = d.occupied && (d.alignment === "TILTED" || d.alignment === "MISALIGNED");
              slot.alignBlocked = Boolean(badAlign);
              if (badAlign) {
                slot.occupancy = "PARKED";
                slot.stopReason = "MISALIGNED_BLOCK";
                slot.tempActive = false;
              } else if (!d.occupied || d.alignment === "ALIGNED") {
                if (appState.cloud.alignAlert?.slotId === slot.id) {
                  appState.cloud.alignAlert = null;
                }
                if (String(appState.cloud.dismissedAlertKey || "").startsWith(`${slot.id}:`)) {
                  appState.cloud.dismissedAlertKey = "";
                }
              }
              if (!badAlign && typeof d.occupied === "boolean" && !appState.safety?.hardware?.online) {
                const keepRes = slot.occupancy === "RESERVED" && Number(slot.reservedRemainingSec || 0) > 0;
                if (!d.occupied) {
                  if (!keepRes) slot.occupancy = "EMPTY";
                } else {
                  slot.occupancy = d.cableState === "CONNECTED" ? "CHARGING" : "PARKED";
                  slot.reservedRemainingSec = 0;
                }
              }
            });
          }
        }
        if (typeof data.pcccAlarm === "boolean" && !appState.simOverrideActive) appState.pcccAlarm = data.pcccAlarm;
        syncActuatorsFromSafety();
        render();
      } else if (topic.endsWith("/status")) {
        if (appState.simOverrideActive) return;
        // Bỏ qua gói retained cũ trên EMQX khi ESP32 đang offline (chưa online LWT), tránh hiện số đo ma!
        if (retained && appState.cloud.mqttLwt !== "online") return;
        appState.cloud.mqttLwt = "online";
        const hasFreshCam = Boolean(appState.cloud.camPayload && !appState.cloud.camPayload.occluded && Date.now() - appState.cloud.camLastMsgAt < 12000);
        ingestDirectEspPayload(data, appState.hwLink.latencyMs || 15, { sourceTag: "mqtt", skipRender: hasFreshCam });
        if (hasFreshCam) {
          ingestCameraAndBench(appState.cloud.camPayload);
          render();
        }
      }
    },
    onError: (msg) => {
      appState.cloud.mqttStatus = "error";
      appState.cloud.mqttError = msg;
      appState.hwLink.status = "error";
      appState.hwLink.lastError = msg;
      if (showFeedback) showToast(`EMQX lỗi: ${msg}`, "err");
      render();
    },
    onClose: (byUser) => {
      if (!byUser && appState.cloud.mqttStatus !== "error") {
        appState.cloud.mqttStatus = "error";
        appState.cloud.mqttError = "Mất kết nối tới EMQX Cloud — đang thử kết nối lại...";
        if (appState.safety?.hardware) appState.safety.hardware.online = false;
        render();
      }
      if (!byUser && appState.hwCfg?.mode === "mqtt" && appState.cloudCfg?.mqttUrl) {
        clearTimeout(appState.cloud._mqttReconnectTimer);
        appState.cloud._mqttReconnectTimer = setTimeout(() => {
          if (appState.hwCfg?.mode === "mqtt" && appState.cloud.mqttStatus !== "connected") {
            connectEmqxMqtt(false);
          }
        }, 4000);
      }
    },
  });
  return true;
}

/* ==================== SUPABASE CLOUD DATABASE (POSTGREST) ==================== */
function hasSupabaseConfig() {
  return Boolean(appState.cloudCfg.sbUrl && appState.cloudCfg.sbKey);
}

async function supabaseRequest(path, method, body) {
  const base = String(appState.cloudCfg.sbUrl || "").trim().replace(/\/+$/, "");
  const key = String(appState.cloudCfg.sbKey || "").trim();
  if (!base || !key) throw new Error("Chưa cấu hình Supabase URL / Anon Key");
  const headers = {
    apikey: key,
    "Content-Type": "application/json",
  };
  if (key.startsWith("eyJ")) {
    headers.Authorization = `Bearer ${key}`;
  }
  if (method === "POST") headers.Prefer = "return=representation";
  const controller = typeof AbortController === "function" ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), 4500) : null;
  try {
    const res = await fetch(`${base}/rest/v1/${path}`, {
      method: method || "GET",
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal: controller ? controller.signal : undefined,
    });
    let data = [];
    try {
      data = await res.json();
    } catch (_) {
      data = [];
    }
    if (!res.ok) {
      throw new Error(data?.message || data?.hint || `HTTP ${res.status}`);
    }
    return data;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function syncSupabaseHistory(showFeedback) {
  if (!hasSupabaseConfig()) {
    if (showFeedback) showToast("Vui lòng nhập Supabase Project URL và Anon Key", "warn");
    return false;
  }
  try {
    const [logs, events] = await Promise.all([
      supabaseRequest("telemetry_logs?select=*&order=created_at.desc&limit=40", "GET"),
      supabaseRequest("safety_events?select=*&order=created_at.desc&limit=15", "GET").catch(() => []),
    ]);
    appState.cloud.sbLogs = Array.isArray(logs) ? logs : [];
    appState.cloud.sbEvents = Array.isArray(events) ? events : [];
    appState.cloud.sbStatus = "synced";
    appState.cloud.sbError = "";
    appState.cloud.sbLastSyncAt = Date.now();

    // Chỉ nạp snapshot cũ từ Supabase khi KHÔNG ở chế độ realtime EMQX (tránh hiện xe cũ như báo ảo khi mạch đang offline)
    if (
      appState.hwCfg?.mode !== "mqtt" &&
      !appState.safety?.hardware?.online &&
      appState.cloud.sbLogs.length &&
      appState.parking?.slots
    ) {
      const seen = new Set();
      appState.cloud.sbLogs.forEach((row) => {
        if (seen.has(row.slot_id)) return;
        const slot = appState.parking.slots.find((s) => s.id === row.slot_id);
        if (!slot) return;
        seen.add(row.slot_id);
        if (OCC_LABEL[row.occupancy]) slot.occupancy = row.occupancy;
        if (row.alignment) slot.alignment = row.alignment;
        if (row.cable_state) slot.cableState = row.cable_state;
        if (Number.isFinite(Number(row.temp_c))) {
          slot.temperature = Number(row.temp_c);
          slot.tempSensorOk = true;
        }
        if (Number.isFinite(Number(row.dist_cm))) {
          appState.hwLink.distancesCm[slot.slotNum - 1] = Number(row.dist_cm);
        }
      });
      const newest = appState.cloud.sbLogs[0];
      if (newest && Number.isFinite(Number(newest.gas_pct)) && appState.safety?.demo?.telemetry?.sensors) {
        appState.safety.demo.telemetry.sensors.gas = Number(newest.gas_pct);
      }
      syncCameraFromSlots();
    }

    if (showFeedback) {
      showToast(`Đã đồng bộ Supabase (${appState.cloud.sbLogs.length} mẫu · ${appState.cloud.sbEvents.length} sự kiện)`);
    }
    render();
    return true;
  } catch (err) {
    appState.cloud.sbStatus = "error";
    appState.cloud.sbError = err?.name === "AbortError" ? "Quá thời gian phản hồi" : (err?.message || "Lỗi kết nối Supabase");
    if (showFeedback) showToast(`Supabase lỗi: ${appState.cloud.sbError}`, "err");
    render();
    return false;
  }
}

async function pushCurrentSnapshotToSupabase(showFeedback) {
  if (!hasSupabaseConfig()) {
    if (showFeedback) showToast("Chưa cấu hình Supabase URL / Anon Key", "warn");
    return false;
  }
  const tele = getTelemetry();
  const camInfo = getCameraInfo();
  const board = getBoardProfile();
  const fanPct = getEffectiveFanLevel(tele);
  const slots = appState.parking?.slots || [];
  const rows = slots.map((slot, i) => ({
    lot_id: "lot1",
    board: appState.hwLink.reportedBoard || board.label,
    slot_id: slot.id,
    occupancy: slot.occupancy || "EMPTY",
    alignment: getBayAlignment(slot, camInfo),
    cable_state: getBayCable(slot, camInfo),
    temp_c: slot.tempSensorOk !== false ? Number(Number(slot.temperature).toFixed(1)) : null,
    gas_pct: tele.gasOk ? Math.round(tele.gas) : null,
    dist_cm: Number.isFinite(appState.hwLink.distancesCm[i]) ? Number(appState.hwLink.distancesCm[i].toFixed(1)) : null,
    fan_pct: fanPct,
    fsm_state: tele.fsmState || "NORMAL",
    source: appState.hwLink.source || "web",
  }));
  try {
    await supabaseRequest("telemetry_logs", "POST", rows);
    if (showFeedback) showToast(`Đã ghi 4 mẫu ô A01–A04 lên Supabase`);
    await syncSupabaseHistory(false);
    return true;
  } catch (err) {
    if (showFeedback) showToast(`Ghi Supabase lỗi: ${err?.message || "bị từ chối"}`, "err");
    return false;
  }
}
