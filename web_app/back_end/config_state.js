/* ============================================================================
 * SEPCS Web App — Back-End Module 1/4: Config, State Store & Slot Math
 * ============================================================================
 * Chịu trách nhiệm:
 * - Hằng số cấu hình phần cứng (ESP32/ESP8266), Cloud (EMQX/Supabase), Camera
 * - Lưu/đọc LocalStorage (theme, hardware config, cloud config, camera config)
 * - Kho trạng thái trung tâm `appState`, dữ liệu baseline & toán học công suất/quạt
 * ============================================================================ */
"use strict";

const $ = (id) => document.getElementById(id);

const PAGES = ["about", "parking", "sensors", "control", "safety", "history", "simulate"];
const GUEST_PAGES = ["about", "parking"];
const USER_PAGES = ["about", "parking", "history"];
const AUTH_SESSION_KEY = "sepcs_auth_session";
const CAM_CFG_KEY = "sepcs_cam_cfg";
const HW_CFG_KEY = "sepcs_hw_cfg";
const THEME_KEY = "sepcs_theme";

const HW_PROFILES = {
  esp32: {
    key: "esp32",
    label: "ESP32 + ESP8266",
    fullName: "ESP32 Slave + ESP8266 Master Gateway (Mạch thật)",
    adcBits: 12,
    adcMax: 3700,
    hasPerSlotPwm: false,
    pins: {
      gate: "D13",
      relay: "D22",
      fan: "D4",
      buzzer: "D33",
      temp: "D15",
      gas: "D34",
      trig: "D23",
      echo: ["D14", "D27", "D26", "D25"],
      oled: "ESP8266 D5(SCL)/D6(SDA)",
      chargers: ["Relay D22 · LED A01", "Relay D22 · LED A02", "Relay D22 · LED A03", "Relay D22 · LED A04"],
    },
    pinChips: [
      "ESP32 Slave · Barie: D13 (680–1200 µs)",
      "ESP32 Slave · Relay tổng: D22 (4 LED sạc ON/OFF)",
      "ESP32 Slave · Quạt PWM: D4 (IRF520, 5 mức)",
      "ESP32 Slave · Còi: D33 (Active-LOW)",
      "ESP32 Slave · DS18B20: D15 (4 ô)",
      "ESP32 Slave · Siêu âm: TRIG D23 · ECHO D14/D27/D26/D25",
      "ESP32 Slave · MQ-135: D34 (3700 ADC)",
      "ESP8266 Master (ESP-NOW v2) · OLED: D5(SCL)/D6(SDA) · EMQX Web",
    ],
  },
  esp32_wokwi: {
    key: "esp32",
    label: "ESP32 (Wokwi)",
    fullName: "ESP32 DevKit (38 chân · Wokwi Demo)",
    adcBits: 12,
    adcMax: 4095,
    hasPerSlotPwm: true,
    pins: {
      gate: "D13",
      relay: "D2",
      fan: "D4",
      buzzer: "D33",
      temp: "D15",
      gas: "D34",
      trig: "D12",
      echo: ["D14", "D27", "D26", "D25"],
      chargers: ["D5", "D18", "D19", "D21"],
    },
    pinChips: [
      "Barie: D13 (0°/90°)",
      "Relay: D2",
      "Quạt PWM: D4 (5 mức)",
      "Còi: D33",
      "DS18B20: D15",
      "MQ-135: D34 (12-bit)",
      "Sạc PWM: D5/D18/D19/D21",
    ],
  },
  esp8266: {
    key: "esp8266",
    label: "ESP8266",
    fullName: "ESP8266 NodeMCU / D1 Mini",
    adcBits: 10,
    adcMax: 1023,
    hasPerSlotPwm: false,
    pins: {
      gate: "D5",
      relay: "D1",
      fan: "D2",
      buzzer: "D6",
      temp: "D7",
      gas: "A0",
    },
    pinChips: [
      "Barie: D5 (GPIO14)",
      "Relay: D1 (GPIO5)",
      "Quạt PWM: D2 (GPIO4)",
      "Còi: D6 (GPIO12)",
      "DS18B20: D7",
      "MQ-135: A0 (10-bit)",
    ],
  },
};

const CLOUD_CFG_KEY = "sepcs_cloud_cfg";

function hashPin(pin) {
  const s = String(pin || "").trim();
  if (!s) return "";
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `fnv-${(h >>> 0).toString(16)}`;
}

function loadHwConfig() {
  const fallback = {
    board: "esp32",
    mode: "mqtt",
    directHost: "192.168.1.55",
  };
  try {
    const raw = window.localStorage.getItem(HW_CFG_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return {
      board: parsed?.board === "esp8266" ? "esp8266" : "esp32",
      mode: ["auto", "server", "direct", "mqtt"].includes(parsed?.mode) ? parsed.mode : "mqtt",
      directHost: String(parsed?.directHost || "").trim() || fallback.directHost,
    };
  } catch (_) {
    return fallback;
  }
}

function saveHwConfig(cfg) {
  try {
    window.localStorage.setItem(HW_CFG_KEY, JSON.stringify(cfg));
  } catch (_) {}
}

function loadCloudConfig() {
  const fallback = {
    mqttUrl: "wss://m116b616.ala.asia-southeast1.emqxsl.com:8084/mqtt",
    mqttPrefix: "sepcs/v1/lot1",
    mqttUser: "sepcs_web",
    mqttPass: "",
    sbUrl: "https://sqadoiwublxjkuuubyku.supabase.co",
    sbKey: "",
    controlPin: "",
    pinHash: "fnv-58e6fba0",
  };
  try {
    const raw = window.localStorage.getItem(CLOUD_CFG_KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    const pin = String(parsed?.controlPin || "").trim();
    return {
      mqttUrl: String(parsed?.mqttUrl || "").trim() || fallback.mqttUrl,
      mqttPrefix: String(parsed?.mqttPrefix || "sepcs/v1/lot1").trim().replace(/^\/+|\/+$/g, "") || "sepcs/v1/lot1",
      mqttUser: String(parsed?.mqttUser || "").trim() || fallback.mqttUser,
      mqttPass: String(parsed?.mqttPass || "").trim() || fallback.mqttPass,
      sbUrl: String(parsed?.sbUrl || "").trim().replace(/\/+$/, "") || fallback.sbUrl,
      sbKey: String(parsed?.sbKey || "").trim() || fallback.sbKey,
      controlPin: pin,
      pinHash: pin ? hashPin(pin) : String(parsed?.pinHash || "").trim() || fallback.pinHash,
    };
  } catch (_) {
    return fallback;
  }
}

function saveCloudConfig(cfg) {
  try {
    window.localStorage.setItem(CLOUD_CFG_KEY, JSON.stringify(cfg));
  } catch (_) {}
}

function getBoardProfile() {
  if (appState.hwCfg?.board === "esp8266") return HW_PROFILES.esp8266;
  if (String(appState.hwLink?.reportedProfile || "").toUpperCase() === "WOKWI_DEMO") {
    return HW_PROFILES.esp32_wokwi;
  }
  return HW_PROFILES.esp32;
}

function loadTheme() {
  try {
    const saved = window.localStorage.getItem(THEME_KEY);
    if (saved === "dark" || saved === "light") return saved;
  } catch (_) {}
  return "dark";
}

function saveTheme(theme) {
  try {
    window.localStorage.setItem(THEME_KEY, theme);
  } catch (_) {}
}

function isLightTheme() {
  return appState.theme === "light";
}

function getChartPalette() {
  if (isLightTheme()) {
    return {
      bg: "#fafafa",
      grid: "#e6e6e6",
      green: "#4a7c00",
      greenFill: "rgba(118, 185, 0, 0.2)",
      greenRef: "rgba(74, 124, 0, 0.45)",
      warn: "#b45309",
      warnText: "#92400e",
      warnFill: "rgba(217, 119, 6, 0.16)",
      err: "#dc2626",
      errText: "#b91c1c",
      errLine: "rgba(220, 38, 38, 0.55)",
      errLineMuted: "rgba(220, 38, 38, 0.3)",
      errLabelMuted: "rgba(185, 28, 28, 0.65)",
      errFill: "rgba(220, 38, 38, 0.16)",
      muted: "#6b7280",
      mutedLine: "#9ca3af",
      fadeEnd: "rgba(250, 250, 250, 0)",
    };
  }
  return {
    bg: "#080808",
    grid: "#1c1c1c",
    green: "#76b900",
    greenFill: "rgba(118, 185, 0, 0.22)",
    greenRef: "rgba(118, 185, 0, 0.35)",
    warn: "#f5a623",
    warnText: "#ffd98a",
    warnFill: "rgba(245, 166, 35, 0.18)",
    err: "#ff4d4f",
    errText: "#ff8a8c",
    errLine: "rgba(255, 77, 79, 0.55)",
    errLineMuted: "rgba(255, 77, 79, 0.28)",
    errLabelMuted: "rgba(255, 138, 140, 0.55)",
    errFill: "rgba(255, 77, 79, 0.22)",
    muted: "#8c8c8c",
    mutedLine: "#666666",
    fadeEnd: "rgba(0, 0, 0, 0)",
  };
}

function applyTheme(theme, persist) {
  const next = theme === "dark" ? "dark" : "light";
  appState.theme = next;
  document.documentElement.dataset.theme = next;
  const meta = $("meta-theme-color");
  if (meta) meta.setAttribute("content", next === "light" ? "#ffffff" : "#000000");

  const btn = $("btn-theme");
  const icon = $("theme-icon");
  const label = $("theme-label");
  const isLight = next === "light";
  if (btn) btn.setAttribute("aria-pressed", String(isLight));
  if (label) label.textContent = isLight ? "Tối" : "Sáng";
  if (icon) {
    icon.innerHTML = isLight
      ? '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg>'
      : '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M4.93 19.07l1.41-1.41m11.32-11.32 1.41-1.41"/></svg>';
  }
  if (persist) saveTheme(next);
  bayCardRefs.forEach((ref) => {
    if (ref) ref.lastEvSig = "";
  });
  if (appState.parking) {
    render();
    requestAnimationFrame(() => drawVisibleCanvases());
  }
}

const OCC_LABEL = {
  EMPTY: "Trống",
  RESERVED: "Giữ 5p",
  PARKED: "Đang đỗ",
  CHARGING: "Đang sạc",
  UNDER_REPAIR: "Đã khóa",
};

const FSM_LABEL = {
  STARTUP: "Khởi động",
  STOPPED: "Đang chờ",
  NORMAL: "An toàn",
  WARNING: "Cảnh báo",
  TRIPPED: "Đã ngắt",
  FAULT: "Lỗi cảm biến",
};

const ALIGN_LABEL = {
  ALIGNED: "Đúng vạch",
  TILTED: "Đỗ chéo",
  MISALIGNED: "Đỗ lệch",
  NONE: "Trống",
};

const CABLE_LABEL = {
  CONNECTED: "Đã cắm súng sạc",
  IN_SLOT_UNPLUGGED: "Dây vào ô · Chưa phát hiện súng sạc",
  NONE: "Chưa phát hiện súng sạc",
};

function randomHex(len) {
  const chars = "0123456789abcdef";
  let out = "";
  if (window.crypto && window.crypto.getRandomValues) {
    const bytes = new Uint8Array(len);
    window.crypto.getRandomValues(bytes);
    for (let i = 0; i < len; i++) out += chars[bytes[i] % 16];
    return out;
  }
  for (let i = 0; i < len; i++) out += chars[Math.floor(Math.random() * 16)];
  return out;
}

function defaultLanIp() {
  const host = window.location.hostname || "";
  if (!host || host === "127.0.0.1" || host === "localhost") {
    return "10.11.189.120:18891";
  }
  return window.location.host || "10.11.189.120:18891";
}

function loadCamConfig() {
  const fallback = {
    lanIp: defaultLanIp(),
    endpoint: "/api/camera-slots",
    token: `sepcs-${randomHex(22)}`,
  };
  try {
    const raw = window.localStorage.getItem(CAM_CFG_KEY);
    if (!raw) {
      window.localStorage.setItem(CAM_CFG_KEY, JSON.stringify(fallback));
      return fallback;
    }
    const parsed = JSON.parse(raw);
    const cfg = {
      lanIp: String(parsed?.lanIp || "").trim() || fallback.lanIp,
      endpoint: "/api/camera-slots",
      token: String(parsed?.token || "").trim() || fallback.token,
    };
    if (!parsed?.token) {
      window.localStorage.setItem(CAM_CFG_KEY, JSON.stringify(cfg));
    }
    return cfg;
  } catch (_) {
    return fallback;
  }
}

function saveCamConfig(cfg) {
  try {
    window.localStorage.setItem(CAM_CFG_KEY, JSON.stringify(cfg));
  } catch (_) {}
}

const appState = {
  activePage: "parking",
  theme: loadTheme(),
  standalone: false,
  parking: null,
  safety: null,
  cam: null,
  actuators: {
    relayD22: "ON",
    load5v: "ON",
    fanD4: "ON",
    fanLevel: 25,
    buzzerD33: "OFF",
    gateD13: "CLOSED",
  },
  pcccAlarm: false,
  simCamOnline: true,
  simCamOccluded: false,
  simTargetSlot: "1",
  simLogText: "Chọn ô và tình huống bên dưới để xem thay đổi tức thì.",
  simOverrideActive: false,
  selectedIdx: 0,
  claimedBayIdx: null, // Guest & User: null = chưa chọn ô (ẩn biểu đồ), 0..3 = ô đang theo dõi
  claimedChargeStarted: false, // Đã tiến hành sạc -> khóa cứng không cho thoát cho tới khi xe rời ô (EMPTY)
  lastClaimedTapAt: 0, // Bấm 2 lần (< 650ms) vào ô hiện tại để thoát khi chưa tiến hành sạc
  selectedTargetSoc: 100,
  selectedSensor: "camera",
  camCfg: loadCamConfig(),
  hwCfg: loadHwConfig(),
  cloudCfg: loadCloudConfig(),
  cloud: {
    mqttStatus: "idle", // idle | connecting | connected | error
    mqttError: "",
    mqttLwt: "unknown", // unknown | online | offline
    hubLwt: "unknown", // unknown | online | offline
    mqttLastMsgAt: 0,
    mqttClient: null,
    camLastMsgAt: 0,
    camPayload: null,
    lastFusedTs: 0,
    lastFusedHubTs: 0,
    alignAlert: null,
    adminFeedActive: false,
    adminFeedAt: 0,
    lastAdminBroadcastAt: 0,
    lastAdminBroadcastSig: "",
    sbStatus: "idle", // idle | synced | error
    sbError: "",
    sbLastSyncAt: 0,
    sbLogs: [],
    sbEvents: [],
    pinUnlocked: false,
    auth: {
      role: "guest", // "guest" < "user" (tên đăng nhập + lịch sử + popup) < "admin" (toàn quyền)
      email: "",
      fullName: "",
      userId: "",
      notifyEmail: false,
      alertEmail: "",
      watchedSlot: "ALL",
      accessToken: "",
      refreshToken: "",
      expiresAt: 0,
      mode: "login",
      busy: false,
    },
    notifications: {
      items: [],
      unread: 0,
      lastKeyAt: {},
      prev: {
        inited: false,
        pccc: false,
        fault: false,
        warn: false,
        occluded: false,
        alignKey: "",
        fullSlots: {},
      },
    },
    userHistory: {
      items: [],
      filterSlot: "ALL",
      filterUser: "ALL",
      expandedId: null,
      syncState: "idle", // idle | syncing | cloud | local
      syncNote: "",
      activeBySlot: {},
    },
  },
  hwLink: {
    status: "idle",
    source: "local",
    latencyMs: null,
    lastSyncAt: 0,
    reportedBoard: "",
    lastError: "",
    blynkActive: false,
    distancesCm: [null, null, null, null],
    confirmSec: [0, 0, 0, 0],
    confirmBaseSec: [0, 0, 0, 0],
    confirmUpdatedAt: [0, 0, 0, 0],
    confirmTargetSec: 30,
    gateDistanceCm: null,
    benchMode: null,
    adcMax: null,
    camOccluded: false,
    fusionMode: "",
    fusionRttMs: null,
    fusionSynced: false,
    priorityLevel: "",
    priorityReason: "",
    espNowMaster: false,
    espNowPaired: false,
    slaveIp: "",
    masterIp: "",
    masterMac: "",
    masterChannel: 0,
    masterDisplay: "",
    masterPins: "",
  },
  historyLog: [],
  sse: null,
  pollInFlight: false,
  lastActionSig: "",
  toastTimer: null,
  tickCount: 0,
  offlineElapsedSec: 0,
  localSafeSince: Date.now() - 6000,
  reducedMotion: Boolean(
    window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches
  ),
  spark: {
    temps: [],
    gases: [],
    phase: 0,
  },
  bayHistory: {
    A01: { temps: [], powers: [] },
    A02: { temps: [], powers: [] },
    A03: { temps: [], powers: [] },
    A04: { temps: [], powers: [] },
  },
};

const bayCardRefs = [];
const pillarCardRefs = [];

/* ==================== HELPERS ==================== */
function fmtTimer(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

function fsmVi(code) {
  return FSM_LABEL[code] || code;
}

function setStateClass(el, baseClass, stateClass) {
  if (!el) return;
  el.className = stateClass ? `${baseClass} ${stateClass}` : baseClass;
}

function showToast(msg, variant) {
  const el = $("toast");
  if (!el) return;
  el.textContent = msg;
  el.className =
    "toast" + (variant === "err" ? " is-err" : variant === "warn" ? " is-warn" : "");
  el.hidden = false;
  clearTimeout(appState.toastTimer);
  appState.toastTimer = setTimeout(() => {
    el.hidden = true;
  }, 3000);
}

async function copyText(text, label) {
  const val = String(text || "");
  if (!val) {
    showToast(`Chưa có dữ liệu ${label}`, "warn");
    return;
  }
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(val);
      showToast(`Đã sao chép ${label}`);
      return;
    }
  } catch (_) {}

  try {
    const ta = document.createElement("textarea");
    ta.value = val;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, val.length);
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    if (ok) {
      showToast(`Đã sao chép ${label}`);
    } else {
      showToast(`Không thể sao chép ${label}`, "warn");
    }
  } catch (_) {
    showToast(`Không thể sao chép ${label}`, "warn");
  }
}

function cloneObj(obj) {
  if (typeof structuredClone === "function") return structuredClone(obj);
  return JSON.parse(JSON.stringify(obj));
}

/* ==================== BASELINE / STANDALONE STATE ==================== */
function createBaselineSlots() {
  return [
    {
      id: "A01",
      slotNum: 1,
      tempSensorOk: true,
      ultraSensorOk: true,
      occupancy: "CHARGING",
      soc: 76,
      targetSoc: 100,
      temperature: 29.4,
      gas: 12,
      reservedRemainingSec: 0,
      stopReason: null,
      ticketCode: "LOCAL-A01",
      alignment: "ALIGNED",
      cableState: "CONNECTED",
      chargeFull: false,
    },
    {
      id: "A02",
      slotNum: 2,
      tempSensorOk: true,
      ultraSensorOk: true,
      occupancy: "PARKED",
      soc: 54,
      targetSoc: 100,
      temperature: 28.6,
      gas: 11,
      reservedRemainingSec: 0,
      stopReason: null,
      ticketCode: "LOCAL-A02",
      alignment: "ALIGNED",
      cableState: "NONE",
      chargeFull: false,
    },
    {
      id: "A03",
      slotNum: 3,
      tempSensorOk: true,
      ultraSensorOk: true,
      occupancy: "EMPTY",
      soc: 0,
      targetSoc: 100,
      temperature: 27.9,
      gas: 10,
      reservedRemainingSec: 0,
      stopReason: null,
      ticketCode: null,
      alignment: "NONE",
      cableState: "NONE",
      chargeFull: false,
    },
    {
      id: "A04",
      slotNum: 4,
      tempSensorOk: true,
      ultraSensorOk: true,
      occupancy: "EMPTY",
      soc: 0,
      targetSoc: 100,
      temperature: 27.8,
      gas: 10,
      reservedRemainingSec: 0,
      stopReason: null,
      ticketCode: null,
      alignment: "NONE",
      cableState: "NONE",
      chargeFull: false,
    },
  ];
}

function createBaselineSafety() {
  const tele = {
    sensor_stale: false,
    sensors: { temperature: 29.4, gas: 12, temp_ok: true, gas_ok: true },
    controller: {
      state: "NORMAL",
      reason: "monitoring",
      latched: false,
      safe_for_reset: true,
      reset_wait_ms: 0,
      relay_request: true,
      fan_request: false,
      buzzer_request: false,
    },
  };
  return {
    demo: {
      online: true,
      scenario: "normal",
      sample_age_ms: 0,
      telemetry: tele,
      local_instrument: cloneObj(tele),
    },
    hardware: { online: false, telemetry: null },
    series: [],
  };
}

function initStandaloneData() {
  appState.standalone = true;
  appState.pcccAlarm = false;
  appState.simCamOnline = true;
  appState.simCamOccluded = false;
  appState.simOverrideActive = false;
  appState.offlineElapsedSec = 0;
  appState.localSafeSince = Date.now() - 6000;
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
  syncCameraFromSlots();
  seedBayHistories(true);
}

function initEmptyLiveState() {
  // Khởi tạo khung rỗng khi chạy EMQX thật — TUYỆT ĐỐI KHÔNG chèn xe demo giả tránh báo ảo!
  appState.standalone = false;
  appState.pcccAlarm = false;
  appState.simCamOnline = false;
  appState.simCamOccluded = false;
  appState.simOverrideActive = false;
  appState.offlineElapsedSec = 0;
  appState.localSafeSince = Date.now() - 6000;
  appState.parking = {
    protection: { servoD13: "CLOSED" },
    slots: [0, 1, 2, 3].map((i) => ({
      id: `A0${i + 1}`,
      slotNum: i + 1,
      tempSensorOk: true,
      ultraSensorOk: true,
      tempActive: false,
      occupancy: "EMPTY",
      soc: 0,
      targetSoc: 100,
      temperature: 25.0,
      gas: 0,
      ror: 0,
      chargePower: null,
      reservedRemainingSec: 0,
      stopReason: null,
      ticketCode: null,
      alignment: "NONE",
      cableState: "NONE",
      chargeFull: false,
    })),
  };
  const emptyTele = {
    sensor_stale: false,
    sensors: { temperature: null, gas: 0, temp_ok: true, gas_ok: true },
    controller: {
      state: "NORMAL",
      reason: "waiting_mqtt",
      latched: false,
      safe_for_reset: true,
      reset_wait_ms: 0,
      relay_request: false,
      fan_request: false,
      buzzer_request: false,
    },
  };
  appState.safety = {
    demo: {
      online: true,
      scenario: "normal",
      sample_age_ms: 0,
      telemetry: emptyTele,
      local_instrument: cloneObj(emptyTele),
    },
    hardware: { online: false, telemetry: null },
    series: [],
  };
  appState.actuators = {
    relayD22: "OFF",
    load5v: "OFF",
    fanD4: "ON",
    fanLevel: 25,
    buzzerD33: "OFF",
    gateD13: "CLOSED",
  };
  syncCameraFromSlots();
  seedBayHistories(true);
}

function ensureSlotFields(slot) {
  if (!slot) return;
  const occupied = slot.occupancy === "CHARGING" || slot.occupancy === "PARKED";
  if (!slot.alignment) {
    slot.alignment = occupied ? "ALIGNED" : "NONE";
  }
  if (!slot.cableState) {
    slot.cableState = slot.occupancy === "CHARGING" ? "CONNECTED" : "NONE";
  }
  if (!Number.isFinite(Number(slot.temperature))) slot.temperature = 28.5;
  if (!Number.isFinite(Number(slot.gas))) slot.gas = 12;
  if (!Number.isFinite(Number(slot.soc))) slot.soc = 0;
  if (!Number.isFinite(Number(slot.targetSoc))) slot.targetSoc = 100;
  if (typeof slot.tempSensorOk !== "boolean") slot.tempSensorOk = true;
  if (typeof slot.ultraSensorOk !== "boolean") slot.ultraSensorOk = true;
  if (typeof slot.ultraOutOfRange !== "boolean") slot.ultraOutOfRange = false;
  if (typeof slot.chargeFull !== "boolean") slot.chargeFull = false;
  if (slot.occupancy === "EMPTY" || slot.occupancy === "RESERVED" || slot.cableState !== "CONNECTED") {
    slot.chargeFull = false;
  }
}

function isRealCameraFresh() {
  if (appState.simOverrideActive) return appState.simCamOnline !== false;
  const isLiveMqtt = appState.hwCfg?.mode === "mqtt" && !appState.standalone;
  if (isLiveMqtt) {
    if (appState.hwLink.camFusion && appState.safety?.hardware?.online) return true;
    if (appState.cloud.hubLwt === "offline") return false;
    const freshMsg = appState.cloud.camLastMsgAt > 0 && Date.now() - appState.cloud.camLastMsgAt < 12000;
    return Boolean(freshMsg);
  }
  return appState.safety?.demo?.online !== false && appState.simCamOnline !== false;
}

function syncCameraFromSlots() {
  const slots = appState.parking?.slots || [];
  slots.forEach(ensureSlotFields);
  appState.cam = {
    cameraFresh: isRealCameraFresh(),
    ultrasonicFresh: Boolean(appState.safety?.hardware?.online),
    slots: slots.map((s) => (s.occupancy === "CHARGING" || s.occupancy === "PARKED" ? 1 : 0)),
    details: slots.map((s) => {
      const occ = s.occupancy === "CHARGING" || s.occupancy === "PARKED";
      return {
        id: s.id,
        occupied: occ,
        alignment: occ ? s.alignment || "ALIGNED" : "NONE",
        cableState: occ ? s.cableState || (s.occupancy === "CHARGING" ? "CONNECTED" : "NONE") : "NONE",
      };
    }),
    fusion: slots.map((s) => ({
      slotId: s.id,
      status:
        s.occupancy === "CHARGING" || s.occupancy === "PARKED"
          ? "CONFIRMED_OCCUPIED"
          : "CONFIRMED_EMPTY",
    })),
  };
}

function syncA01LoadState(tele) {
  const info = tele || getTelemetry();
  const slots = appState.parking?.slots || [];
  const locked =
    info.isAlarm ||
    appState.pcccAlarm ||
    appState.actuators.relayD22 !== "ON" ||
    !info.relayReq;
  const anyCharging = slots.some((s) => s.occupancy === "CHARGING");
  appState.actuators.load5v = !locked && anyCharging ? "ON" : "OFF";
}

function isSlotSensorFault(slot) {
  return Boolean(slot && (slot.tempSensorOk === false || slot.ultraSensorOk === false));
}

function getFaultedSlots() {
  return (appState.parking?.slots || []).filter(isSlotSensorFault);
}

function allSlotsSensorFaulted() {
  const slots = appState.parking?.slots || [];
  return slots.length > 0 && slots.every(isSlotSensorFault);
}

function getAutoFanLevel(tele) {
  const info = tele || getTelemetry();
  const maxRor = (appState.parking?.slots || []).reduce(
    (mx, s) => (Number.isFinite(Number(s.ror)) ? Math.max(mx, Number(s.ror)) : mx),
    0
  );
  if (
    appState.pcccAlarm ||
    info.fsmState === "TRIPPED" ||
    (info.tempOk && info.temp >= 60) ||
    maxRor >= 0.5 ||
    (info.gasOk && info.gas >= 95)
  ) {
    return 100;
  }
  if (
    info.fsmState === "FAULT" ||
    !info.tempOk ||
    !info.gasOk ||
    (info.tempOk && info.temp >= 50) ||
    (info.gasOk && info.gas >= 70)
  ) {
    return 75;
  }
  if (
    info.fsmState === "WARNING" ||
    (info.tempOk && info.temp >= 40) ||
    (info.gasOk && info.gas >= 40)
  ) {
    return 50;
  }
  return 0; // Bình thường: cho phép tắt tay 0%, mặc định chạy ở 25%
}

function getEffectiveFanLevel(tele) {
  const safetyMin = getAutoFanLevel(tele);
  const raw = Number(appState.actuators.fanLevel);
  const manualLevel = Number.isFinite(raw) ? raw : 25;
  return Math.max(safetyMin, manualLevel);
}

function fanLevelLabel(pct) {
  if (pct >= 100) return "100% · Khẩn cấp";
  if (pct >= 75) return "75% · Cảnh báo cao";
  if (pct >= 50) return "50% · Tăng cường";
  if (pct >= 25) return "25% · Mặc định";
  return "0% · Tắt";
}

function syncActuatorsFromSafety() {
  const tele = getTelemetry();
  const safetyMin = getAutoFanLevel(tele);
  const curFan = Number.isFinite(Number(appState.actuators.fanLevel))
    ? Number(appState.actuators.fanLevel)
    : 25;
  if (safetyMin > curFan) {
    appState.actuators.fanLevel = safetyMin;
  }
  appState.actuators.fanD4 = getEffectiveFanLevel(tele) > 0 ? "ON" : "OFF";
  if (appState.pcccAlarm || tele.latched || tele.fsmState === "TRIPPED" || tele.fsmState === "FAULT") {
    appState.actuators.relayD22 = "TRIPPED";
    appState.actuators.load5v = "OFF";
    appState.actuators.gateD13 = "LOCKED"; // Cưỡng bức MỞ thoát hiểm (0°) khi cháy
    if (appState.pcccAlarm) {
      appState.actuators.fanLevel = 100;
      appState.actuators.fanD4 = "ON";
      appState.actuators.buzzerD33 = "ON";
    } else {
      if (tele.buzzerReq) appState.actuators.buzzerD33 = "ON";
    }
  } else if (tele.fsmState === "STOPPED" || !tele.relayReq) {
    appState.actuators.relayD22 = "OFF";
    appState.actuators.load5v = "OFF";
    if (appState.actuators.gateD13 === "LOCKED") appState.actuators.gateD13 = "CLOSED";
  } else {
    appState.actuators.relayD22 = "ON";
    if (appState.actuators.gateD13 === "LOCKED") appState.actuators.gateD13 = "CLOSED";
  }
  syncA01LoadState(tele);
  if (appState.parking && appState.parking.protection) {
    appState.parking.protection.servoD13 = appState.actuators.gateD13;
  }
}

function computeBayPower(slot, tele) {
  const isFault =
    slot.occupancy === "UNDER_REPAIR" || tele.isAlarm || appState.pcccAlarm;
  if (isFault || appState.actuators.relayD22 === "TRIPPED") {
    return { watts: 0, text: "0 W", sub: "Đã ngắt nguồn PCCC", tone: "is-err" };
  }
  const hasAnyCar = (appState.parking?.slots || []).some(
    (s) => s.occupancy === "CHARGING" || s.occupancy === "PARKED"
  );
  if (appState.actuators.relayD22 === "OFF" || !tele.relayReq) {
    if (!hasAnyCar && tele.fsmState === "NORMAL" && !tele.latched) {
      return { watts: 0, text: "0 W", sub: "Standby Zero-Power (0/4 xe)", tone: "" };
    }
    return { watts: 0, text: "0 W", sub: `Relay ${getBoardProfile().pins.relay} đang tắt`, tone: "is-warn" };
  }
  if (slot.chargeFull && slot.cableState === "CONNECTED" && slot.occupancy !== "EMPTY" && slot.occupancy !== "RESERVED") {
    return { watts: 0, text: "0 W", sub: "Đã sạc đầy", tone: "is-nv" };
  }
  if (slot.occupancy !== "CHARGING") {
    const sub = slot.stopReason === "PILLAR_CUTOFF" ? "Đã ngắt từ trụ" : "Không sạc";
    return { watts: 0, text: "0 W", sub, tone: "" };
  }
  const board = getBoardProfile();
  const hasPwm = board.hasPerSlotPwm === true;
  const chargerPins = board.pins.chargers || ["Relay D22 · LED A01", "Relay D22 · LED A02", "Relay D22 · LED A03", "Relay D22 · LED A04"];
  const pinLbl = chargerPins[(slot.slotNum || 1) - 1] || `Relay ${board.pins.relay}`;
  const hasExplicitPwm =
    slot.chargePower !== null &&
    slot.chargePower !== undefined &&
    Number.isFinite(Number(slot.chargePower)) &&
    !appState.simOverrideActive;
  const pwmPct = hasExplicitPwm
    ? Number(slot.chargePower)
    : Number(slot.temperature) >= 40 || Number(tele.gas) >= 40
      ? 50
      : 100;
  if (pwmPct <= 0) {
    return {
      watts: 0,
      text: "0 W",
      sub: hasPwm ? `${pinLbl} · Khóa sạc 0%` : `Relay ${board.pins.relay} · Ngắt trụ`,
      tone: "is-warn",
    };
  }
  appState.actuators.load5v = "ON";
  if (!hasPwm) {
    const isP3Warn = Number(slot.temperature) >= 40 || Number(tele.gas) >= 40;
    if (isP3Warn) {
      return {
        watts: 2.5,
        text: "Đèn ON",
        sub: `Relay ${board.pins.relay} ON · Cảnh báo nhiệt/khí (Quạt tăng tốc)`,
        tone: "is-warn",
      };
    }
    return {
      watts: 2.5,
      text: "Đèn ON",
      sub: `Relay ${board.pins.relay} ON · Đèn báo đang sạc`,
      tone: "is-nv",
    };
  }
  if (pwmPct <= 50) {
    return { watts: 1.25, text: "1.25 W", sub: `${pinLbl} · PWM 50% (≥40°C / P3)`, tone: "is-warn" };
  }
  return { watts: 2.5, text: "2.5 W", sub: `${pinLbl} · PWM 100%`, tone: "is-nv" };
}

function isBayMeasuringTemp(slot, tele, camInfo) {
  // Đầu đo DS18B20 gắn trên súng sạc: chỉ đo khi đang cắm sạc, còn lại ở chế độ ngủ (-- °C)
  if (!slot || isSlotSensorFault(slot)) return false;
  if (typeof slot.tempActive === "boolean" && !appState.simOverrideActive) {
    return slot.tempActive;
  }
  const info = tele || getTelemetry();
  const cam = camInfo || getCameraInfo();
  if (!isBayPlugged(slot, cam)) return false;
  if (slot.chargeFull) return false;
  if (computeBayPower(slot, info).watts > 0) return true;
  return Boolean(info.isWarn || info.isAlarm || appState.pcccAlarm);
}

function getBayStage(slot, tele, camInfo, power) {
  const info = tele || getTelemetry();
  const isFault = slot.occupancy === "UNDER_REPAIR" || info.isAlarm || appState.pcccAlarm;
  const pw = power || computeBayPower(slot, info);
  if (slot.occupancy === "EMPTY" || slot.occupancy === "RESERVED") return "EMPTY";
  if (!isBayPlugged(slot, camInfo || getCameraInfo())) return "UNPLUGGED";
  if (isFault) return "LOCKED";
  if (slot.chargeFull) return "FULL";
  return pw.watts > 0 ? "CHARGING" : "PLUGGED";
}

function describeTempIdle(slot, tele, camInfo) {
  const cam = camInfo || getCameraInfo();
  if (!isBayPlugged(slot, cam)) return "Chưa phát hiện súng sạc";
  if (slot.chargeFull) return "Đã sạc đầy · Ngừng đo nhiệt";
  return "Chưa có điện · Chưa đo nhiệt";
}
