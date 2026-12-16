/* ============================================================================
 * SEPCS Web App — Back-End Module 4/4: Auth, OS Notification, History & Safety
 * ============================================================================
 * Chịu trách nhiệm:
 * - Phân quyền 3 cấp (Guest < User < Admin) qua Supabase Auth
 * - Động cơ thông báo hệ điều hành thực (Windows / Android / macOS / iOS PWA)
 * - Quản lý lịch sử sạc cá nhân, từ chối đỗ lệch + ảnh camera, lệnh an toàn P0-P5
 * ============================================================================ */
"use strict";

/* ==================== 3-TIER AUTH (GUEST < USER < ADMIN) ==================== */
const VIRTUAL_EMAIL_DOMAIN = "sepcs.vn";

function resolveLoginEmail(rawInput) {
  const cleaned = String(rawInput || "").trim().toLowerCase();
  if (!cleaned) throw new Error("Vui lòng nhập Tên đăng nhập");
  if (cleaned.includes("@")) return cleaned;
  if (!/^[a-z0-9._-]{3,32}$/.test(cleaned)) {
    throw new Error("Tên đăng nhập gồm 3–32 ký tự không dấu (chữ, số, ., _, -)");
  }
  return `${cleaned}@${VIRTUAL_EMAIL_DOMAIN}`;
}

function formatDisplayUsername(emailOrUser) {
  const s = String(emailOrUser || "").trim();
  if (!s) return "--";
  if (s.toLowerCase().endsWith(`@${VIRTUAL_EMAIL_DOMAIN}`)) {
    return s.slice(0, -(VIRTUAL_EMAIL_DOMAIN.length + 1));
  }
  return s;
}

function isAdminUser() {
  return appState.cloud?.auth?.role === "admin";
}

function isSignedInUser() {
  const r = appState.cloud?.auth?.role;
  return r === "user" || r === "admin";
}

function getAllowedPages() {
  if (isAdminUser()) return PAGES;
  return isSignedInUser() ? USER_PAGES : GUEST_PAGES;
}

function saveAuthSession() {
  try {
    const a = appState.cloud.auth;
    if (a && (a.role === "admin" || a.role === "user") && a.accessToken) {
      window.localStorage.setItem(
        AUTH_SESSION_KEY,
        JSON.stringify({
          role: a.role,
          email: a.email,
          fullName: a.fullName,
          userId: a.userId,
          notifyEmail: Boolean(a.notifyEmail),
          alertEmail: a.alertEmail || "",
          watchedSlot: a.watchedSlot || "ALL",
          accessToken: a.accessToken,
          refreshToken: a.refreshToken,
          expiresAt: a.expiresAt,
        })
      );
    } else {
      window.localStorage.removeItem(AUTH_SESSION_KEY);
    }
  } catch (_) {}
}

function clearAuthSession(silent = false) {
  const wasAdminSim = isAdminUser() && appState.simOverrideActive;
  appState.cloud.auth = {
    role: "guest",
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
  };
  appState.cloud.pinUnlocked = false;
  appState.simOverrideActive = false;
  appState.claimedBayIdx = null;
  appState.claimedChargeStarted = false;
  appState.lastClaimedTapAt = 0;
  clearSavedClaimedBay();
  if (wasAdminSim) clearAdminFeedBroadcast();
  appState.cloud.userHistory = {
    items: [],
    filterSlot: "ALL",
    filterUser: "ALL",
    expandedId: null,
    syncState: "idle",
    syncNote: "",
    activeBySlot: {},
  };
  saveAuthSession();
  applyRoleVisibility();
  if (!GUEST_PAGES.includes(appState.activePage)) {
    setActivePage("parking");
  }
  if (!silent) {
    showToast("Đã đăng xuất · Quay về chế độ Khách (Guest)");
  }
  render();
}

function applyRoleVisibility() {
  const admin = isAdminUser();
  const signedIn = isSignedInUser();
  const isRegularUser = signedIn && !admin;
  document.querySelectorAll('[data-admin-only="true"]').forEach((el) => {
    el.hidden = !admin;
  });
  document.querySelectorAll('[data-signed-in-only="true"]').forEach((el) => {
    el.hidden = !signedIn;
  });
  const dispName = formatDisplayUsername(appState.cloud.auth.email);
  const authBtn = $("btn-auth");
  const authLbl = $("btn-auth-label");
  if (authBtn) {
    authBtn.classList.toggle("is-admin", admin);
    authBtn.classList.toggle("is-user", isRegularUser);
    authBtn.title = admin
      ? `Quản trị viên (${dispName})`
      : isRegularUser
        ? `Tài khoản ${dispName} · Cài đặt Popup & Email`
        : "Sign In · Đăng nhập / Đăng ký";
    authBtn.setAttribute("aria-label", authBtn.title);
  }
  if (authLbl) {
    authLbl.textContent = admin ? "ADMIN" : isRegularUser ? dispName : "Sign In";
  }
  const drawerPill = $("drawer-role-pill");
  const drawerBtn = $("btn-drawer-auth");
  if (drawerPill) {
    drawerPill.textContent = admin
      ? `Quản trị viên · ${dispName}`
      : isRegularUser
        ? `User · ${dispName}`
        : "Chế độ: Khách (Guest)";
    drawerPill.classList.toggle("is-admin", admin);
    drawerPill.classList.toggle("is-user", isRegularUser);
  }
  if (drawerBtn) {
    drawerBtn.textContent = admin
      ? "Tài khoản Admin / Đăng xuất"
      : isRegularUser
        ? "Tài khoản & Thông báo"
        : "Sign In / Đăng ký";
  }
  const guestView = $("auth-guest-view");
  const accView = $("auth-account-view");
  if (guestView) guestView.hidden = signedIn;
  if (accView) accView.hidden = !signedIn;
  if (signedIn) {
    if ($("auth-acc-email")) $("auth-acc-email").textContent = dispName;
    const roleEl = $("auth-acc-role");
    if (roleEl) {
      roleEl.textContent = admin ? "ADMIN" : "USER";
      roleEl.classList.toggle("is-ok", admin);
      roleEl.classList.toggle("is-user-role", isRegularUser);
    }
    if ($("auth-acc-scope")) {
      $("auth-acc-scope").textContent = admin
        ? "Toàn bộ 8 trang & Quản trị hệ thống"
        : "4 trang (+ Lịch sử riêng) · Popup sự cố";
    }
    // Mục liên kết Email là tùy chọn chỉ dành cho User (ẩn với Admin)
    if ($("auth-email-link-box")) $("auth-email-link-box").hidden = admin;
    const notifyChk = $("auth-notify-email");
    if (notifyChk) notifyChk.checked = Boolean(appState.cloud.auth.notifyEmail);
    if ($("auth-alert-email")) $("auth-alert-email").value = appState.cloud.auth.alertEmail || "";
    if ($("auth-alert-email-wrap")) $("auth-alert-email-wrap").hidden = !Boolean(appState.cloud.auth.notifyEmail);
    if ($("auth-watched-slot")) $("auth-watched-slot").value = appState.cloud.auth.watchedSlot || "ALL";
    if ($("auth-modal-title")) {
      $("auth-modal-title").textContent = admin ? "Tài khoản Quản trị viên" : "Tài khoản Người dùng (User)";
    }
    updateBrowserNotifStatusUI();
  } else {
    setAuthModalMode(appState.cloud.auth.mode || "login");
  }
}

function setAuthModalMode(mode) {
  const nextMode = mode === "signup" ? "signup" : "login";
  appState.cloud.auth.mode = nextMode;
  const isSignup = nextMode === "signup";
  $("auth-tab-login")?.classList.toggle("is-active", !isSignup);
  $("auth-tab-signup")?.classList.toggle("is-active", isSignup);
  $("auth-tab-login")?.setAttribute("aria-selected", String(!isSignup));
  $("auth-tab-signup")?.setAttribute("aria-selected", String(isSignup));
  if ($("auth-name-wrap")) $("auth-name-wrap").hidden = !isSignup;
  if ($("auth-signup-notify-wrap")) $("auth-signup-notify-wrap").hidden = !isSignup;
  if ($("auth-password")) {
    $("auth-password").setAttribute("autocomplete", isSignup ? "new-password" : "current-password");
  }
  if (!isSignedInUser()) {
    if ($("auth-modal-title")) {
      $("auth-modal-title").textContent = isSignup ? "Đăng ký tài khoản User" : "Đăng nhập SEPCS";
    }
    if ($("btn-auth-submit") && !appState.cloud.auth.busy) {
      $("btn-auth-submit").textContent = isSignup ? "Tạo tài khoản User" : "Đăng nhập";
    }
  }
  const msg = $("auth-msg");
  if (msg) {
    msg.hidden = true;
    msg.textContent = "";
    msg.classList.remove("is-ok");
  }
}

function openAuthModal() {
  closeMobileDrawer();
  applyRoleVisibility();
  ["auth-msg", "auth-prefs-msg"].forEach((id) => {
    const m = $(id);
    if (m) {
      m.hidden = true;
      m.textContent = "";
      m.classList.remove("is-ok");
    }
  });
  const modal = $("auth-modal");
  if (modal) {
    modal.hidden = false;
    if (!isSignedInUser()) {
      setTimeout(() => $("auth-email")?.focus(), 40);
    }
  }
}

function closeAuthModal() {
  const modal = $("auth-modal");
  if (modal) modal.hidden = true;
}

function showAuthMsg(text, ok = false, targetId = "auth-msg") {
  const msg = $(targetId);
  if (!msg) return;
  msg.textContent = text;
  msg.classList.toggle("is-ok", Boolean(ok));
  msg.hidden = false;
}

async function fetchSupabaseUserRole(userId, accessToken) {
  const sbUrl = String(appState.cloudCfg?.sbUrl || "").replace(/\/+$/, "");
  const sbKey = String(appState.cloudCfg?.sbKey || "").trim();
  if (!sbUrl || !sbKey || !userId || !accessToken) return null;
  const headers = { apikey: sbKey, Authorization: `Bearer ${accessToken}` };
  const fullUrl = `${sbUrl}/rest/v1/user_profiles?id=eq.${encodeURIComponent(userId)}&select=role,full_name,email,notify_email,alert_email,watched_slot`;
  let res = await fetch(fullUrl, { headers });
  if (res.status === 400) {
    const midUrl = `${sbUrl}/rest/v1/user_profiles?id=eq.${encodeURIComponent(userId)}&select=role,full_name,email,notify_email,watched_slot`;
    res = await fetch(midUrl, { headers });
  }
  if (res.status === 400) {
    const legacyUrl = `${sbUrl}/rest/v1/user_profiles?id=eq.${encodeURIComponent(userId)}&select=role,full_name,email`;
    res = await fetch(legacyUrl, { headers });
  }
  if (!res.ok) {
    if (res.status === 404 || res.status === 400) {
      throw new Error("Chưa tạo bảng user_profiles trên Supabase (hãy chạy file supabase_auth_roles.sql)");
    }
    throw new Error(`Không kiểm tra được phân quyền Supabase (HTTP ${res.status})`);
  }
  const rows = await res.json();
  if (!Array.isArray(rows) || !rows.length) {
    return { role: "user", full_name: "", notify_email: false, alert_email: "", watched_slot: "ALL" };
  }
  return rows[0];
}

function applySignedInSession(userObj, tokenObj, prof, fallbackEmail) {
  const role = String(prof?.role || "user").toLowerCase() === "admin" ? "admin" : "user";
  const watched = ["ALL", "A01", "A02", "A03", "A04"].includes(String(prof?.watched_slot || "ALL"))
    ? String(prof.watched_slot)
    : "ALL";
  const authEmail = String(userObj?.email || fallbackEmail || "");
  const dispName = formatDisplayUsername(authEmail);
  const linkedEmail = String(prof?.alert_email || "").trim();
  appState.cloud.auth = {
    role,
    email: authEmail,
    fullName: String(prof?.full_name || userObj?.user_metadata?.full_name || dispName),
    userId: String(userObj?.id || ""),
    notifyEmail: Boolean(prof?.notify_email && linkedEmail),
    alertEmail: linkedEmail,
    watchedSlot: watched,
    accessToken: String(tokenObj?.access_token || ""),
    refreshToken: String(tokenObj?.refresh_token || ""),
    expiresAt: Date.now() + Number(tokenObj?.expires_in || 3600) * 1000,
    mode: "login",
    busy: false,
  };
  appState.cloud.pinUnlocked = role === "admin";
  appState.cloud.userHistory = {
    items: [],
    filterSlot: "ALL",
    filterUser: "ALL",
    expandedId: null,
    syncState: "idle",
    syncNote: "",
    activeBySlot: {},
  };
  saveAuthSession();
  applyRoleVisibility();
  closeAuthModal();
  if (role === "admin") {
    showToast(`Đăng nhập Admin thành công (${dispName})`);
  } else {
    showToast(`Đăng nhập thành công (${dispName}) · Đã mở Lịch sử sạc riêng`);
  }
  loadUserChargingHistory(false);
  render();
}

async function signInAdminSupabase(rawUserOrEmail, password) {
  const email = resolveLoginEmail(rawUserOrEmail);
  const sbUrl = String(appState.cloudCfg?.sbUrl || "").replace(/\/+$/, "");
  const sbKey = String(appState.cloudCfg?.sbKey || "").trim();
  if (!sbUrl || !sbKey) {
    throw new Error("Chưa cấu hình Supabase URL / Key");
  }
  const res = await fetch(`${sbUrl}/auth/v1/token?grant_type=password`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: sbKey,
    },
    body: JSON.stringify({ email, password }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data?.access_token || !data?.user?.id) {
    const errRaw = String(data?.error_description || data?.msg || data?.message || "").toLowerCase();
    if (errRaw.includes("invalid login")) {
      throw new Error("Sai tên đăng nhập hoặc mật khẩu");
    }
    if (errRaw.includes("email not confirmed")) {
      throw new Error("Tài khoản chưa được xác nhận — hãy tắt Confirm Email trong Supabase");
    }
    throw new Error(data?.error_description || data?.msg || "Đăng nhập thất bại");
  }

  const prof = await fetchSupabaseUserRole(data.user.id, data.access_token);
  applySignedInSession(data.user, data, prof, email);
}

async function signUpUserSupabase(rawUserOrEmail, password) {
  const email = resolveLoginEmail(rawUserOrEmail);
  const dispName = formatDisplayUsername(email);
  const sbUrl = String(appState.cloudCfg?.sbUrl || "").replace(/\/+$/, "");
  const sbKey = String(appState.cloudCfg?.sbKey || "").trim();
  if (!sbUrl || !sbKey) {
    throw new Error("Chưa cấu hình Supabase URL / Key");
  }
  const res = await fetch(`${sbUrl}/auth/v1/signup`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: sbKey,
    },
    body: JSON.stringify({
      email,
      password,
      data: {
        username: dispName,
        full_name: dispName,
        notify_email: false,
        alert_email: "",
        watched_slot: "ALL",
      },
    }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const errRaw = String(data?.error_description || data?.msg || data?.message || "").toLowerCase();
    if (errRaw.includes("already registered")) {
      throw new Error("Tên đăng nhập này đã tồn tại — hãy chuyển sang tab Đăng nhập");
    }
    throw new Error(data?.error_description || data?.msg || data?.message || "Đăng ký tài khoản thất bại");
  }
  if (data?.access_token && data?.user?.id) {
    let prof = { role: "user", full_name: dispName, notify_email: false, alert_email: "", watched_slot: "ALL" };
    try {
      prof = await fetchSupabaseUserRole(data.user.id, data.access_token);
    } catch (_) {}
    applySignedInSession(data.user, data, prof, email);
    return;
  }
  showAuthMsg(
    "Đăng ký thành công! Hãy tắt Confirm Email trên Supabase (Authentication → Providers → Email) để đăng nhập ngay.",
    true
  );
}

async function saveUserAlertPrefsSupabase() {
  if (!isSignedInUser() || !appState.cloud.auth.userId || !appState.cloud.auth.accessToken) return;
  const sbUrl = String(appState.cloudCfg?.sbUrl || "").replace(/\/+$/, "");
  const sbKey = String(appState.cloudCfg?.sbKey || "").trim();
  const notifyEmail = Boolean($("auth-notify-email")?.checked);
  const alertEmail = String($("auth-alert-email")?.value || "").trim();
  const watchedSlot = String($("auth-watched-slot")?.value || "ALL");

  if (notifyEmail && (!alertEmail || !alertEmail.includes("@"))) {
    showAuthMsg("Nhập địa chỉ Email thật của bạn để bật gửi thêm thông báo qua Email", false, "auth-prefs-msg");
    $("auth-alert-email")?.focus();
    return;
  }

  const btn = $("btn-auth-save-prefs");
  if (btn) {
    btn.disabled = true;
    btn.textContent = "Đang lưu...";
  }
  try {
    const patchUrl = `${sbUrl}/rest/v1/user_profiles?id=eq.${encodeURIComponent(appState.cloud.auth.userId)}`;
    const headers = {
      "Content-Type": "application/json",
      apikey: sbKey,
      Authorization: `Bearer ${appState.cloud.auth.accessToken}`,
      Prefer: "return=minimal",
    };
    let res = await fetch(patchUrl, {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        notify_email: notifyEmail,
        alert_email: alertEmail,
        watched_slot: watchedSlot,
      }),
    });
    if (res.status === 400) {
      // Fallback nếu chưa chạy SQL thêm cột alert_email
      res = await fetch(patchUrl, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ notify_email: notifyEmail, watched_slot: watchedSlot }),
      });
    }
    if (!res.ok) {
      throw new Error(`Lưu cài đặt thất bại (HTTP ${res.status})`);
    }
    appState.cloud.auth.notifyEmail = notifyEmail;
    appState.cloud.auth.alertEmail = alertEmail;
    appState.cloud.auth.watchedSlot = watchedSlot;
    saveAuthSession();
    showAuthMsg(
      notifyEmail
        ? `Đã lưu · Liên kết email ${alertEmail} (${watchedSlot === "ALL" ? "tất cả 4 ô" : "ô " + watchedSlot})`
        : `Đã lưu · Theo dõi Popup (${watchedSlot === "ALL" ? "tất cả 4 ô" : "ô " + watchedSlot})`,
      true,
      "auth-prefs-msg"
    );
  } catch (err) {
    showAuthMsg(err?.message || "Không thể lưu cài đặt thông báo", false, "auth-prefs-msg");
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.textContent = "Lưu cài đặt";
    }
  }
}

async function restoreAuthSession() {
  let saved = null;
  try {
    const raw = window.localStorage.getItem(AUTH_SESSION_KEY);
    if (raw) saved = JSON.parse(raw);
  } catch (_) {}
  if (!saved || (saved.role !== "admin" && saved.role !== "user") || !saved.accessToken) {
    applyRoleVisibility();
    return;
  }

  const sbUrl = String(appState.cloudCfg?.sbUrl || "").replace(/\/+$/, "");
  const sbKey = String(appState.cloudCfg?.sbKey || "").trim();
  let token = String(saved.accessToken || "");
  let refreshToken = String(saved.refreshToken || "");
  let userId = String(saved.userId || "");
  let email = String(saved.email || "");
  let expiresAt = Number(saved.expiresAt || 0);

  try {
    if (expiresAt > 0 && Date.now() > expiresAt - 60000 && refreshToken && sbUrl && sbKey) {
      const r = await fetch(`${sbUrl}/auth/v1/token?grant_type=refresh_token`, {
        method: "POST",
        headers: { "Content-Type": "application/json", apikey: sbKey },
        body: JSON.stringify({ refresh_token: refreshToken }),
      });
      const rd = await r.json().catch(() => ({}));
      if (r.ok && rd?.access_token) {
        token = String(rd.access_token);
        refreshToken = String(rd.refresh_token || refreshToken);
        userId = String(rd.user?.id || userId);
        email = String(rd.user?.email || email);
        expiresAt = Date.now() + Number(rd.expires_in || 3600) * 1000;
      } else {
        clearAuthSession(true);
        return;
      }
    }

    const prof = await fetchSupabaseUserRole(userId, token);
    const role = String(prof?.role || "user").toLowerCase() === "admin" ? "admin" : "user";
    const watched = ["ALL", "A01", "A02", "A03", "A04"].includes(String(prof?.watched_slot || "ALL"))
      ? String(prof.watched_slot)
      : "ALL";
    const linkedEmail = String(prof?.alert_email || saved.alertEmail || "").trim();
    appState.cloud.auth = {
      role,
      email,
      fullName: String(prof?.full_name || saved.fullName || formatDisplayUsername(email)),
      userId,
      notifyEmail: Boolean(prof?.notify_email && linkedEmail),
      alertEmail: linkedEmail,
      watchedSlot: watched,
      accessToken: token,
      refreshToken,
      expiresAt,
      mode: "login",
      busy: false,
    };
    appState.cloud.pinUnlocked = role === "admin";
    saveAuthSession();
    applyRoleVisibility();
    loadUserChargingHistory(false);
    render();
  } catch (_) {
    if (expiresAt > Date.now()) {
      appState.cloud.auth = { ...saved, role: "user", mode: "login", busy: false };
      appState.cloud.pinUnlocked = false;
      applyRoleVisibility();
      loadUserChargingHistory(false);
    } else {
      clearAuthSession(true);
    }
  }
}

async function logoutAdminSupabase() {
  const sbUrl = String(appState.cloudCfg?.sbUrl || "").replace(/\/+$/, "");
  const sbKey = String(appState.cloudCfg?.sbKey || "").trim();
  const token = appState.cloud.auth?.accessToken;
  if (sbUrl && sbKey && token) {
    fetch(`${sbUrl}/auth/v1/logout`, {
      method: "POST",
      headers: { apikey: sbKey, Authorization: `Bearer ${token}` },
    }).catch(() => {});
  }
  closeAuthModal();
  clearAuthSession(false);
}

/* ==================== REAL OS NOTIFICATION ENGINE (WINDOWS / ANDROID / MACOS / iOS PWA) ==================== */
let sepcsSwReg = null;
const OS_NOTIF_DISMISS_KEY = "sepcs_os_notif_dismissed";
const OS_NOTIF_INLINE_ICON =
  "data:image/svg+xml,%3Csvg%20xmlns%3D%27http%3A%2F%2Fwww.w3.org%2F2000%2Fsvg%27%20viewBox%3D%270%200%20192%20192%27%3E%3Crect%20width%3D%27192%27%20height%3D%27192%27%20rx%3D%2728%27%20fill%3D%27%2376b900%27%2F%3E%3Cpath%20d%3D%27M110%2022L42%20108h50L78%20170l72-88h-50L110%2022z%27%20fill%3D%27%230a0a0a%27%2F%3E%3C%2Fsvg%3E";

function isSecureOriginForOsNotif() {
  if (typeof window === "undefined") return false;
  const proto = String(window.location?.protocol || "");
  const host = String(window.location?.hostname || "");
  return proto === "https:" || host === "localhost" || host === "127.0.0.1";
}

async function registerNotificationServiceWorker() {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return null;
  if (!isSecureOriginForOsNotif()) return null;
  try {
    sepcsSwReg = await navigator.serviceWorker.register("./sw.js", { scope: "./" });
    return sepcsSwReg;
  } catch (_) {
    return null;
  }
}

function getBrowserNotifPermission() {
  if (typeof window === "undefined" || !("Notification" in window)) return "unsupported";
  return String(window.Notification.permission || "default");
}

function isOsNotifBarDismissed() {
  try {
    return window.sessionStorage.getItem(OS_NOTIF_DISMISS_KEY) === "1";
  } catch (_) {
    return false;
  }
}

function updateBrowserNotifStatusUI() {
  const perm = getBrowserNotifPermission();
  const map = {
    granted: ["Đã cấp quyền (OS)", "is-ok", "Đã bật"],
    denied: ["Trình duyệt đang chặn", "is-err", "Đang bị chặn"],
    default: ["Chưa cấp quyền", "is-warn", "Cho phép"],
    unsupported: ["Chưa hỗ trợ OS", "is-warn", "Không hỗ trợ"],
  };
  const [text, cls, btnTxt] = map[perm] || map.default;
  const authPill = $("auth-push-status");
  if (authPill) {
    authPill.textContent = text;
    authPill.className = `status-pill ${cls}`;
  }
  const popSub = $("notif-perm-state");
  if (popSub) popSub.textContent = text;
  [$("btn-auth-enable-push"), $("btn-notif-enable")].forEach((b) => {
    if (!b) return;
    b.textContent = btnTxt;
    b.disabled = perm === "granted" || perm === "unsupported";
  });

  const hintEl = $("notif-os-hint");
  if (hintEl) {
    if (perm === "granted") {
      hintEl.textContent =
        "Thông báo gửi trực tiếp ra hệ điều hành (Windows / Android). Nếu Windows chưa hiện banner, kiểm tra Settings → System → Notifications → Google Chrome = Bật & tắt Do Not Disturb.";
    } else if (perm === "denied") {
      hintEl.textContent =
        "Chrome đang chặn thông báo: bấm biểu tượng cài đặt bên trái thanh địa chỉ → Site settings → Notifications → Allow rồi tải lại trang.";
    } else if (perm === "default") {
      hintEl.textContent =
        "Bấm Cho phép để trình duyệt mở hộp thoại cấp quyền thông báo thực của máy tính / điện thoại.";
    } else {
      hintEl.textContent =
        "Trên iPhone/iPad: bấm Chia sẻ → Thêm vào Màn hình chính để bật thông báo gốc của hệ điều hành.";
    }
  }

  const promptBar = $("os-notif-prompt-bar");
  if (promptBar) {
    promptBar.hidden = !(isSecureOriginForOsNotif() && perm === "default" && !isOsNotifBarDismissed());
  }
}

async function sendRealOsNotification(entry) {
  if (getBrowserNotifPermission() !== "granted") return false;
  const iconUrl = isSecureOriginForOsNotif() ? "./icon-192.png" : OS_NOTIF_INLINE_ICON;
  const opts = {
    body: `${entry.body} (${entry.timeText})`,
    icon: iconUrl,
    badge: iconUrl,
    tag: `sepcs-${entry.key}-${entry.ts}`,
    renotify: true,
    requireInteraction: entry.severity === "err",
    silent: false,
    vibrate: entry.severity === "err" ? [300, 120, 300, 120, 300] : [180, 80, 180],
    data: { url: window.location?.href || "./", slotId: entry.slotId || "ALL" },
  };

  // 1. Ưu tiên ServiceWorkerRegistration.showNotification (bắt buộc cho Android Chrome & iOS PWA, chạy tốt trên Windows/macOS)
  try {
    if (typeof navigator !== "undefined" && "serviceWorker" in navigator && isSecureOriginForOsNotif()) {
      const reg = sepcsSwReg || (await navigator.serviceWorker.getRegistration("./"));
      if (reg && reg.active && typeof reg.showNotification === "function") {
        await reg.showNotification(entry.title, opts);
        return true;
      }
    }
  } catch (_) {}

  // 2. Fallback trực tiếp bằng window.Notification (Windows / macOS Desktop khi SW chưa kích hoạt)
  try {
    const osNotif = new window.Notification(entry.title, {
      body: opts.body,
      icon: opts.icon,
      tag: opts.tag,
      renotify: true,
      requireInteraction: opts.requireInteraction,
    });
    osNotif.onclick = () => {
      try {
        window.focus();
        osNotif.close();
      } catch (_) {}
    };
    return true;
  } catch (_) {
    return false;
  }
}

async function requestBrowserNotificationPermission(sendConfirmOsNotif = true) {
  const perm = getBrowserNotifPermission();
  if (perm === "unsupported") {
    showToast("Trình duyệt này chưa hỗ trợ Web Notifications gốc (iPhone cần Thêm vào Màn hình chính)", "warn");
    updateBrowserNotifStatusUI();
    return false;
  }
  if (perm === "denied") {
    showToast("Chrome đang chặn — bấm biểu tượng bên trái thanh địa chỉ → Site settings → Notifications → Allow", "warn");
    updateBrowserNotifStatusUI();
    return false;
  }
  if (perm === "granted") {
    updateBrowserNotifStatusUI();
    return true;
  }
  try {
    const res = await window.Notification.requestPermission();
    updateBrowserNotifStatusUI();
    if (res === "granted") {
      await registerNotificationServiceWorker();
      if (sendConfirmOsNotif) {
        pushPopupNotification({
          key: `perm_enabled_${Date.now()}`,
          title: "SEPCS · Đã bật thông báo hệ thống",
          body: "Cảnh báo PCCC, đỗ lệch và sạc đầy sẽ hiển thị trực tiếp qua thông báo của máy tính & điện thoại.",
          severity: "ok",
          slotId: "ALL",
          force: true,
        });
      }
      return true;
    }
    showToast("Bạn chưa chọn Cho phép (Allow) nên trình duyệt chưa thể gửi thông báo hệ thống", "warn");
    return false;
  } catch (_) {
    updateBrowserNotifStatusUI();
    return false;
  }
}

function renderNotificationCenter() {
  const nf = appState.cloud?.notifications;
  if (!nf) return;
  const badge = $("notif-badge");
  const bell = $("btn-notif-bell");
  if (badge) {
    badge.hidden = nf.unread <= 0;
    badge.textContent = nf.unread > 9 ? "9+" : String(nf.unread);
  }
  if (bell) {
    bell.classList.toggle("has-unread", nf.unread > 0);
  }
  updateBrowserNotifStatusUI();

  const listEl = $("notif-list");
  if (!listEl) return;
  listEl.innerHTML = "";
  if (!nf.items.length) {
    const emp = document.createElement("div");
    emp.className = "notif-empty";
    emp.textContent = "Chưa có thông báo sự cố nào trong phiên này.";
    listEl.append(emp);
    return;
  }
  nf.items.forEach((item) => {
    const card = document.createElement("div");
    card.className =
      "notif-item" + (item.severity === "err" ? " is-err" : item.severity === "warn" ? " is-warn" : "");
    const head = document.createElement("div");
    head.className = "notif-item-head";
    const tSpan = document.createElement("span");
    tSpan.textContent = item.title;
    const tmSpan = document.createElement("span");
    tmSpan.className = "notif-item-time mono";
    tmSpan.textContent = item.timeText;
    head.append(tSpan, tmSpan);
    const body = document.createElement("div");
    body.className = "notif-item-body";
    body.textContent = item.body;
    card.append(head, body);
    listEl.append(card);
  });
}

let activeHudPopupTimer = null;

function formatPopupSlotLabel(slotId) {
  const s = String(slotId || "ALL").trim().toUpperCase();
  return !s || s === "ALL" ? "Toàn bãi" : s;
}

function buildCompactHudSummary(item) {
  const rawTitle = String(item?.title || "").replace(/^SEPCS\s*·\s*/i, "").trim();
  const rawBody = String(item?.body || "").trim();
  // Ưu tiên 1 câu ngắn trọng tâm (không lặp tên ô vì đã có huy hiệu ô phía trước)
  const slotLbl = formatPopupSlotLabel(item?.slotId);
  let cleanTitle = rawTitle
    .replace(new RegExp(`\\s*\\((?:Ô\\s*)?${slotLbl.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:\\s*\\([^)]*\\))?\\)`, "gi"), "")
    .replace(new RegExp(`^Ô\\s*${slotLbl}\\s+`, "i"), "")
    .trim();
  if (!cleanTitle) cleanTitle = rawBody.slice(0, 64);
  return cleanTitle;
}

function spawnFloatingPopupCard(item) {
  const stack = $("live-popup-stack");
  if (!stack) return;
  if (activeHudPopupTimer) {
    clearTimeout(activeHudPopupTimer);
    activeHudPopupTimer = null;
  }
  // Tối đa 1 thẻ HUD gọn duy nhất — thông báo cũ hơn tự động lưu trong Chuông thông báo
  stack.innerHTML = "";

  const sev = item.severity === "err" ? "err" : item.severity === "warn" ? "warn" : "ok";
  const ttlMs = sev === "err" ? 6000 : 4000;

  const pill = document.createElement("div");
  pill.className = `live-popup-card is-${sev}`;
  pill.setAttribute("role", "status");
  pill.title = item.body || item.title || "";
  pill.style.setProperty("--hud-ttl", `${ttlMs}ms`);

  const dot = document.createElement("span");
  dot.className = "live-popup-dot";
  dot.setAttribute("aria-hidden", "true");

  const slotTag = document.createElement("span");
  slotTag.className = "live-popup-slot mono";
  slotTag.textContent = formatPopupSlotLabel(item.slotId);

  const textEl = document.createElement("span");
  textEl.className = "live-popup-title";
  textEl.textContent = buildCompactHudSummary(item);

  const timeEl = document.createElement("span");
  timeEl.className = "live-popup-meta mono";
  timeEl.textContent = String(item.timeText || "").slice(0, 5);

  const closeBtn = document.createElement("button");
  closeBtn.type = "button";
  closeBtn.className = "live-popup-close";
  closeBtn.setAttribute("aria-label", "Đóng thông báo");
  closeBtn.textContent = "×";

  const dismiss = () => {
    if (!pill.isConnected) return;
    pill.classList.add("is-leaving");
    setTimeout(() => {
      if (pill.isConnected) pill.remove();
    }, 180);
  };

  closeBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    if (activeHudPopupTimer) {
      clearTimeout(activeHudPopupTimer);
      activeHudPopupTimer = null;
    }
    dismiss();
  });

  // Bấm vào thanh HUD mở ngay danh sách chuông để xem chi tiết đầy đủ
  pill.addEventListener("click", (e) => {
    e.stopPropagation();
    dismiss();
    toggleNotifPopover(true);
  });

  pill.append(dot, slotTag, textEl, timeEl, closeBtn);
  stack.append(pill);

  activeHudPopupTimer = setTimeout(() => {
    activeHudPopupTimer = null;
    dismiss();
  }, ttlMs);
}

function pushPopupNotification({ key, title, body, severity = "warn", slotId = "ALL", force = false }) {
  const nf = appState.cloud?.notifications;
  if (!nf) return;
  const now = Date.now();
  const k = String(key || title);
  if (!force && nf.lastKeyAt[k] && now - nf.lastKeyAt[k] < 15000) return;
  nf.lastKeyAt[k] = now;

  // Nếu User chọn lọc riêng 1 ô theo dõi (không phải ALL), bỏ qua cảnh báo mức thấp của ô khác (luôn hiện PCCC toàn trạm!)
  const watched = isSignedInUser() && !isAdminUser() ? appState.cloud.auth?.watchedSlot || "ALL" : "ALL";
  if (!force && severity !== "err" && slotId !== "ALL" && watched !== "ALL" && slotId !== watched) {
    return;
  }

  const timeText = new Date(now).toLocaleTimeString("vi-VN", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const entry = { key: k, title, body, severity, slotId, timeText, ts: now };
  nf.items = [entry, ...nf.items].slice(0, 30);
  const pop = $("notif-popover");
  if (!pop || pop.hidden) nf.unread += 1;
  renderNotificationCenter();

  // 1. Luôn hiển thị thẻ Pop-up nổi ngay trên màn hình (hoạt động trên mọi trình duyệt & điện thoại)
  spawnFloatingPopupCard(entry);

  // 2. Đồng thời gửi thông báo hệ điều hành thực (Windows / macOS / Android / iOS PWA) khi đã cấp quyền
  if (getBrowserNotifPermission() === "granted") {
    sendRealOsNotification(entry);
  }
}

function toggleNotifPopover(forceState) {
  const pop = $("notif-popover");
  const bell = $("btn-notif-bell");
  if (!pop) return;
  const willOpen = typeof forceState === "boolean" ? forceState : pop.hidden;
  pop.hidden = !willOpen;
  if (bell) bell.setAttribute("aria-expanded", String(willOpen));
  if (willOpen && appState.cloud?.notifications) {
    appState.cloud.notifications.unread = 0;
    renderNotificationCenter();
  }
}

function monitorLiveIncidentPopups(tele, camInfo) {
  const nf = appState.cloud?.notifications;
  if (!nf || !hasLiveStationFeed()) return;
  const prev = nf.prev;
  const slots = appState.parking?.slots || [];
  const curPccc = Boolean(appState.pcccAlarm || tele.fsmState === "TRIPPED");
  const curFault = Boolean(tele.isFault || getFaultedSlots().length > 0);
  const curWarn = Boolean(tele.isWarn);
  const curOcc = Boolean(isCameraOccluded());
  const al = appState.cloud.alignAlert;
  const curAlignKey = al && al.slotId ? `${al.slotId}:${al.alignment}:${al.timeText || ""}` : "";

  if (!prev.inited) {
    prev.inited = true;
    prev.pccc = curPccc;
    prev.fault = curFault;
    prev.warn = curWarn;
    prev.occluded = curOcc;
    prev.alignKey = curAlignKey;
    slots.forEach((s) => {
      prev.fullSlots[s.id] = Boolean(s.chargeFull);
    });
    return;
  }

  if (curPccc && !prev.pccc) {
    pushPopupNotification({
      key: "p0_pccc",
      title: "PCCC · Quá nhiệt / Khí gas — Đã ngắt Relay",
      body: "Phát hiện nguy cơ cháy nổ pin EV — Đã ngắt Relay tổng, mở Barie thoát hiểm & bật quạt 100%.",
      severity: "err",
      slotId: "ALL",
    });
  }
  if (curFault && !prev.fault) {
    const fList = getFaultedSlots().map((s) => s.id).join(", ") || "ALL";
    pushPopupNotification({
      key: `p1_fault_${fList}`,
      title: "Lỗi cảm biến an toàn (P1)",
      body: `Phát hiện lỗi đầu đo tại ${fList === "ALL" ? "toàn bãi" : fList} — Đã khóa bảo vệ ô bị ảnh hưởng.`,
      severity: "err",
      slotId: fList.includes(",") ? "ALL" : fList,
    });
  }
  // Thông báo đỗ chưa đúng vị trí chỉ phát trực tiếp trong triggerMisalignedChargeRejection() khi người dùng bấm cấp sạc.
  if (curOcc && !prev.occluded) {
    pushPopupNotification({
      key: "p2_occluded",
      title: "Camera AI bị che khuất (Fail-Safe)",
      body: "Giữ nguyên xe đang sạc và tạm chặn cấp sạc mới cho tới khi hết che.",
      severity: "warn",
      slotId: "ALL",
    });
  }
  if (curWarn && !prev.warn && !curPccc) {
    const detail =
      tele.temp !== null && tele.temp >= 40
        ? `Nhiệt độ ${tele.temp.toFixed(1)} °C — Tăng quạt & giảm dòng sạc.`
        : `Khí gas ${Math.round(tele.gas || 0)}% — Đã tăng tốc quạt hút.`;
    pushPopupNotification({
      key: "p3_warn",
      title: tele.temp !== null && tele.temp >= 40 ? `Quá nhiệt ${tele.temp.toFixed(1)} °C (P3)` : `Khí gas cao ${Math.round(tele.gas || 0)}% (P3)`,
      body: detail,
      severity: "warn",
      slotId: "ALL",
    });
  }
  slots.forEach((s) => {
    const isFullNow = Boolean(s.chargeFull);
    if (isFullNow && !prev.fullSlots[s.id]) {
      pushPopupNotification({
        key: `full_${s.id}`,
        title: `Sạc đầy ${s.targetSoc || 100}% · Đã tự ngắt điện`,
        body: `Pin xe tại ô ${s.id} đã đạt mức mục tiêu và tự động ngắt nguồn sạc an toàn.`,
        severity: "ok",
        slotId: s.id,
      });
    }
    prev.fullSlots[s.id] = isFullNow;
  });

  prev.pccc = curPccc;
  prev.fault = curFault;
  prev.warn = curWarn;
  prev.occluded = curOcc;
  prev.alignKey = curAlignKey;
}

/* ==================== USER PERSONAL CHARGING HISTORY ==================== */
let userHistorySeq = 0;
const ADMIN_CLOUD_HISTORY_CACHE_KEY = "sepcs_admin_cloud_history_cache";

function getUserHistoryStorageKey(userId) {
  return `sepcs_user_history_${String(userId || "anon")}`;
}

function getHistoryRowKey(row) {
  if (!row) return "";
  if (row.dbId != null) return `db_${row.dbId}`;
  if (row.id != null) return `id_${row.id}`;
  return `ts_${row.started_at || ""}_${row.slot_id || ""}_${row.user_id || ""}`;
}

function isRowOwnedByAuth(row, auth) {
  if (!row || !auth) return false;
  if (auth.userId && row.user_id) {
    return String(row.user_id) === String(auth.userId);
  }
  const authName = formatDisplayUsername(auth.email || "");
  const rowName = formatDisplayUsername(row.user_email || "");
  return Boolean(authName && authName !== "--" && rowName === authName);
}

function mergeHistoryItems(primaryRows, secondaryRows, limit = 200) {
  const map = new Map();
  const pushRow = (row) => {
    if (!row || !row.slot_id) return;
    const key = getHistoryRowKey(row);
    const altKey = `sig_${row.user_id || ""}_${row.slot_id}_${row.started_at || ""}`;
    if (map.has(key) || map.has(altKey)) return;
    map.set(key, row);
    map.set(altKey, row);
  };
  (primaryRows || []).forEach(pushRow);
  (secondaryRows || []).forEach(pushRow);
  const uniq = Array.from(new Set(map.values()));
  return uniq
    .sort((a, b) => new Date(b.started_at || 0).getTime() - new Date(a.started_at || 0).getTime())
    .slice(0, limit);
}

function loadLocalUserHistory(userId) {
  if (!userId) return [];
  try {
    if (userId === "admin_all") {
      const collected = [];
      const prefix = "sepcs_user_history_";
      for (let i = 0; i < window.localStorage.length; i += 1) {
        const k = window.localStorage.key(i);
        if (!k || (!k.startsWith(prefix) && k !== ADMIN_CLOUD_HISTORY_CACHE_KEY)) continue;
        try {
          const raw = window.localStorage.getItem(k);
          const arr = raw ? JSON.parse(raw) : [];
          if (Array.isArray(arr)) collected.push(...arr);
        } catch (_) {}
      }
      return mergeHistoryItems(collected, [], 200);
    }
    const raw = window.localStorage.getItem(getUserHistoryStorageKey(userId));
    const arr = raw ? JSON.parse(raw) : [];
    if (!Array.isArray(arr)) return [];
    return arr.filter((row) => !row?.user_id || String(row.user_id) === String(userId));
  } catch (_) {
    return [];
  }
}

function saveLocalUserHistory(userId, items) {
  if (!userId) return;
  try {
    const key = userId === "admin_all" ? ADMIN_CLOUD_HISTORY_CACHE_KEY : getUserHistoryStorageKey(userId);
    window.localStorage.setItem(key, JSON.stringify((items || []).slice(0, 200)));
  } catch (_) {}
}

function formatDurationVi(secRaw) {
  const sec = Math.max(0, Math.round(Number(secRaw) || 0));
  if (sec < 60) return `${sec}s`;
  const mins = Math.floor(sec / 60);
  const remS = sec % 60;
  if (mins < 60) return remS > 0 ? `${mins}p ${remS}s` : `${mins}p`;
  const hrs = Math.floor(mins / 60);
  const remM = mins % 60;
  return `${hrs}g ${remM}p`;
}

function formatHistoryTime(isoStr) {
  try {
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return "--";
    return d.toLocaleString("vi-VN", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch (_) {
    return "--";
  }
}

function formatHistoryClockOnly(isoStr) {
  try {
    const d = new Date(isoStr);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleTimeString("vi-VN", {
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch (_) {
    return "";
  }
}

async function loadUserChargingHistory(showFeedback = false) {
  const auth = appState.cloud?.auth;
  const uh = appState.cloud?.userHistory;
  if (!uh) return;
  if (!isSignedInUser() || !auth?.userId) {
    uh.items = [];
    uh.expandedId = null;
    uh.syncState = "idle";
    uh.syncNote = "";
    renderUserHistoryPage();
    return;
  }

  const admin = isAdminUser();
  const cacheId = admin ? "admin_all" : auth.userId;
  const cached = loadLocalUserHistory(cacheId);
  const ownedCurrent = admin ? uh.items || [] : (uh.items || []).filter((r) => isRowOwnedByAuth(r, auth));
  uh.items = mergeHistoryItems(ownedCurrent, cached, admin ? 200 : 100);

  const sbUrl = String(appState.cloudCfg?.sbUrl || "").replace(/\/+$/, "");
  const sbKey = String(appState.cloudCfg?.sbKey || "").trim();
  if (!sbUrl || !sbKey || !auth.accessToken) {
    uh.syncState = "local";
    uh.syncNote = "Lưu cục bộ trên thiết bị";
    renderUserHistoryPage();
    return;
  }

  uh.syncState = "syncing";
  renderUserHistoryPage();
  try {
    const url = admin
      ? `${sbUrl}/rest/v1/user_charging_history?order=started_at.desc&limit=200`
      : `${sbUrl}/rest/v1/user_charging_history?user_id=eq.${encodeURIComponent(auth.userId)}&order=started_at.desc&limit=100`;
    const res = await fetch(url, {
      headers: {
        apikey: sbKey,
        Authorization: `Bearer ${auth.accessToken}`,
      },
    });
    if (!res.ok) {
      if (res.status === 404 || res.status === 400) {
        uh.syncState = "local";
        uh.syncNote = "Lưu cục bộ (chạy SQL tạo bảng user_charging_history để đồng bộ Cloud)";
        renderUserHistoryPage();
        return;
      }
      throw new Error(`HTTP ${res.status}`);
    }
    const rows = await res.json();
    if (Array.isArray(rows)) {
      const scopedRows = admin ? rows : rows.filter((r) => isRowOwnedByAuth(r, auth));
      uh.items = mergeHistoryItems(scopedRows, cached, admin ? 200 : 100);
      saveLocalUserHistory(cacheId, uh.items);
    }
    uh.syncState = "cloud";
    uh.syncNote = admin ? "Đã đồng bộ toàn hệ thống" : "Đã đồng bộ Supabase";
    if (showFeedback) {
      showToast(admin ? "Đã làm mới lịch sử sạc tất cả người dùng" : "Đã làm mới lịch sử sạc cá nhân");
    }
  } catch (_) {
    uh.syncState = "local";
    uh.syncNote = "Đang dùng bộ nhớ tạm cục bộ";
  }
  renderUserHistoryPage();
}

function recordUserChargeStart(slot) {
  if (!isSignedInUser() || !slot?.id) return;
  const auth = appState.cloud.auth;
  const uh = appState.cloud.userHistory;
  if (!auth?.userId || !uh) return;

  // Tránh tạo trùng 2 bản ghi cho cùng 1 phiên đang sạc tại cùng ô & tài khoản
  const existingActive = uh.activeBySlot[slot.id];
  if (existingActive && existingActive.status === "CHARGING" && isRowOwnedByAuth(existingActive, auth)) {
    return;
  }

  userHistorySeq += 1;
  const nowIso = new Date().toISOString();
  const localKey = `loc_${Date.now()}_${userHistorySeq}_${slot.id}`;
  const entry = {
    id: localKey,
    dbId: null,
    user_id: auth.userId,
    user_email: auth.email || "",
    lot_id: String(appState.cloudCfg?.lotId || "lot1"),
    slot_id: slot.id,
    started_at: nowIso,
    ended_at: null,
    start_soc: Math.round(Number(slot.soc) || 0),
    end_soc: Math.round(Number(slot.soc) || 0),
    target_soc: Math.round(Number(slot.targetSoc) || 100),
    energy_kwh: 0,
    duration_sec: 0,
    status: "CHARGING",
    stop_reason: null,
    max_temp_c: Number.isFinite(Number(slot.temperature)) ? Number(Number(slot.temperature).toFixed(1)) : null,
  };

  const admin = isAdminUser();
  const cacheId = admin ? "admin_all" : auth.userId;
  uh.items = [entry, ...(uh.items || []).filter((x) => x.id !== localKey)].slice(0, admin ? 200 : 100);
  uh.activeBySlot[slot.id] = entry;
  // Luôn lưu vào kho riêng của chính tài khoản này (và cập nhật kho Admin nếu đang là Admin)
  const ownList = loadLocalUserHistory(auth.userId);
  saveLocalUserHistory(auth.userId, mergeHistoryItems([entry], ownList, 100));
  if (admin) saveLocalUserHistory("admin_all", uh.items);
  if (appState.activePage === "history") renderUserHistoryPage();

  const sbUrl = String(appState.cloudCfg?.sbUrl || "").replace(/\/+$/, "");
  const sbKey = String(appState.cloudCfg?.sbKey || "").trim();
  if (!sbUrl || !sbKey || !auth.accessToken) return;

  fetch(`${sbUrl}/rest/v1/user_charging_history`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      apikey: sbKey,
      Authorization: `Bearer ${auth.accessToken}`,
      Prefer: "return=representation",
    },
    body: JSON.stringify({
      user_id: entry.user_id,
      user_email: entry.user_email,
      lot_id: entry.lot_id,
      slot_id: entry.slot_id,
      started_at: entry.started_at,
      start_soc: entry.start_soc,
      end_soc: entry.end_soc,
      target_soc: entry.target_soc,
      energy_kwh: entry.energy_kwh,
      duration_sec: 0,
      status: "CHARGING",
      max_temp_c: entry.max_temp_c,
    }),
  })
    .then((r) => (r.ok ? r.json() : null))
    .then((rows) => {
      if (Array.isArray(rows) && rows[0]?.id != null) {
        entry.dbId = rows[0].id;
        entry.id = rows[0].id;
        uh.syncState = "cloud";
        uh.syncNote = admin ? "Đã đồng bộ toàn hệ thống" : "Đã đồng bộ Supabase";
        saveLocalUserHistory(auth.userId, (uh.items || []).filter((r) => isRowOwnedByAuth(r, auth)));
        if (admin) saveLocalUserHistory(cacheId, uh.items);
        // Nếu phiên đã dừng TRƯỚC KHI POST trả về dbId, gửi ngay PATCH đóng phiên để không bị treo CHARGING
        if (entry.status !== "CHARGING" && entry.ended_at) {
          fetch(`${sbUrl}/rest/v1/user_charging_history?id=eq.${encodeURIComponent(entry.dbId)}`, {
            method: "PATCH",
            headers: {
              "Content-Type": "application/json",
              apikey: sbKey,
              Authorization: `Bearer ${auth.accessToken}`,
              Prefer: "return=minimal",
            },
            body: JSON.stringify({
              ended_at: entry.ended_at,
              end_soc: entry.end_soc,
              duration_sec: entry.duration_sec,
              energy_kwh: entry.energy_kwh,
              max_temp_c: entry.max_temp_c,
              status: entry.status,
              stop_reason: entry.stop_reason,
            }),
          }).catch(() => {});
        }
        if (appState.activePage === "history") renderUserHistoryPage();
      }
    })
    .catch(() => {});
}

function closeAllActiveUserChargeSessions(reason = "PCCC_TRIP") {
  const slots = appState.parking?.slots || [];
  slots.forEach((slot) => {
    if (slot && (slot.occupancy === "CHARGING" || appState.cloud?.userHistory?.activeBySlot?.[slot.id])) {
      recordUserChargeStop(slot, reason);
    }
  });
}

function recordUserChargeStop(slot, reason = "MANUAL") {
  if (!isSignedInUser() || !slot?.id) return;
  const auth = appState.cloud.auth;
  const uh = appState.cloud.userHistory;
  if (!auth?.userId || !uh) return;

  const entry =
    uh.activeBySlot[slot.id] ||
    (uh.items || []).find((x) => x.slot_id === slot.id && x.status === "CHARGING" && isRowOwnedByAuth(x, auth));
  if (!entry) return;
  delete uh.activeBySlot[slot.id];

  const nowMs = Date.now();
  const startMs = new Date(entry.started_at).getTime() || nowMs;
  const durSec = Math.max(1, Math.round((nowMs - startMs) / 1000));
  const endSoc = Math.max(entry.start_soc, Math.round(Number(slot.soc) || entry.end_soc || entry.start_soc));
  const deltaSoc = Math.max(0, endSoc - entry.start_soc);
  // Ước tính năng lượng từ % pin tăng (giả định pack 60 kWh) hoặc tối thiểu theo thời lượng sạc
  const estKwh = Number(Math.max(deltaSoc * 0.6, (durSec / 3600) * 7.2).toFixed(3));
  const curTemp = Number.isFinite(Number(slot.temperature)) ? Number(Number(slot.temperature).toFixed(1)) : null;
  const maxTemp = curTemp !== null && (entry.max_temp_c == null || curTemp > entry.max_temp_c) ? curTemp : entry.max_temp_c;
  const status =
    reason === "TARGET_REACHED" || endSoc >= entry.target_soc
      ? "COMPLETED"
      : reason === "PCCC_TRIP" || reason === "FAULT"
        ? "FAULT"
        : "STOPPED";

  entry.ended_at = new Date(nowMs).toISOString();
  entry.end_soc = endSoc;
  entry.duration_sec = durSec;
  entry.energy_kwh = estKwh;
  entry.max_temp_c = maxTemp;
  entry.status = status;
  entry.stop_reason = String(reason || "MANUAL");
  saveLocalUserHistory(auth.userId, (uh.items || []).filter((r) => isRowOwnedByAuth(r, auth)));
  if (isAdminUser()) saveLocalUserHistory("admin_all", uh.items);
  if (appState.activePage === "history") renderUserHistoryPage();

  const sbUrl = String(appState.cloudCfg?.sbUrl || "").replace(/\/+$/, "");
  const sbKey = String(appState.cloudCfg?.sbKey || "").trim();
  const rowId = entry.dbId != null ? entry.dbId : typeof entry.id === "number" ? entry.id : null;
  if (!sbUrl || !sbKey || !auth.accessToken || rowId == null) return;

  fetch(`${sbUrl}/rest/v1/user_charging_history?id=eq.${encodeURIComponent(rowId)}`, {
    method: "PATCH",
    headers: {
      "Content-Type": "application/json",
      apikey: sbKey,
      Authorization: `Bearer ${auth.accessToken}`,
      Prefer: "return=minimal",
    },
    body: JSON.stringify({
      ended_at: entry.ended_at,
      end_soc: entry.end_soc,
      duration_sec: entry.duration_sec,
      energy_kwh: entry.energy_kwh,
      max_temp_c: entry.max_temp_c,
      status: entry.status,
      stop_reason: entry.stop_reason,
    }),
  }).catch(() => {});
}

function renderSlotUsageStats(baseItems, admin) {
  const panel = $("uh-slot-stats-panel");
  const grid = $("uh-slot-stats-grid");
  const titleEl = $("uh-slot-stats-title");
  const subEl = $("uh-slot-stats-sub");
  if (!panel || !grid) return;

  const slotIds = ["A01", "A02", "A03", "A04"];
  const stats = slotIds.map((sid) => {
    const rows = (baseItems || []).filter((r) => r.slot_id === sid);
    const count = rows.length;
    const active = rows.filter((r) => r.status === "CHARGING").length;
    const kwh = rows.reduce((s, r) => s + (Number(r.energy_kwh) || 0), 0);
    const totalSec = rows.reduce((s, r) => s + (Number(r.duration_sec) || 0), 0);
    const users = new Set(
      rows.map((r) => formatDisplayUsername(r.user_email || r.user_id || "")).filter((u) => u && u !== "--")
    ).size;
    return { sid, count, active, kwh, totalSec, users };
  });

  const totalCount = stats.reduce((s, x) => s + x.count, 0);
  const maxCount = Math.max(1, ...stats.map((x) => x.count));
  const curFilterSlot = appState.cloud?.userHistory?.filterSlot || "ALL";

  if (titleEl) {
    titleEl.textContent = admin
      ? "Thống kê lượt sử dụng từng ô (A01–A04)"
      : "Thống kê các ô bạn đã sạc (A01–A04)";
  }
  if (subEl) {
    subEl.textContent = `${totalCount} lượt`;
  }

  grid.innerHTML = "";
  stats.forEach((st) => {
    const card = document.createElement("button");
    card.type = "button";
    const isActiveFilter = curFilterSlot === st.sid;
    card.className = `uh-slot-stat-card${isActiveFilter ? " is-active" : ""}${st.count > 0 ? " has-usage" : ""}`;
    card.dataset.statSlot = st.sid;
    card.setAttribute("aria-pressed", String(isActiveFilter));

    const head = document.createElement("div");
    head.className = "uh-slot-stat-head";
    const idBadge = document.createElement("span");
    idBadge.className = "uh-slot-badge mono";
    idBadge.textContent = st.sid;
    const cntEl = document.createElement("strong");
    cntEl.className = "uh-slot-stat-count mono";
    cntEl.textContent = `${st.count} lượt`;
    head.append(idBadge, cntEl);

    const bar = document.createElement("div");
    bar.className = "uh-slot-bar";
    const fill = document.createElement("div");
    fill.className = "uh-slot-bar-fill";
    const pct = totalCount > 0 ? Math.round((st.count / maxCount) * 100) : 0;
    fill.style.width = `${pct}%`;
    bar.append(fill);

    const sharePct = totalCount > 0 ? Math.round((st.count / totalCount) * 100) : 0;
    const meta = document.createElement("div");
    meta.className = "uh-slot-stat-meta mono";
    meta.textContent = admin
      ? `${sharePct}% · ${st.kwh.toFixed(2)} kWh · ${st.users} user`
      : `${sharePct}% · ${st.kwh.toFixed(2)} kWh · ${formatDurationVi(st.totalSec)}`;

    card.append(head, bar, meta);
    card.addEventListener("click", () => {
      const uh = appState.cloud?.userHistory;
      if (!uh) return;
      uh.filterSlot = uh.filterSlot === st.sid ? "ALL" : st.sid;
      if ($("uh-slot-filter")) $("uh-slot-filter").value = uh.filterSlot;
      renderUserHistoryPage();
      requestAnimationFrame(() => {
        const refreshed = document.querySelector(`#uh-slot-stats-grid .uh-slot-stat-card[data-stat-slot="${st.sid}"]`);
        if (refreshed) centerSelectedElement(refreshed, { block: "center", inline: "center", smooth: true });
      });
    });
    grid.append(card);
  });
}

function renderUserHistoryPage() {
  if (appState.activePage !== "history") return;
  const auth = appState.cloud?.auth;
  const uh = appState.cloud?.userHistory;
  if (!uh) return;

  const admin = isAdminUser();
  const rawItems = Array.isArray(uh.items) ? uh.items : [];
  // Giao diện Người dùng: CHỈ giữ đúng các phiên thuộc tài khoản hiện tại
  const allItems = admin ? rawItems : rawItems.filter((r) => isRowOwnedByAuth(r, auth));
  const distinctUsers = Array.from(
    new Set(allItems.map((r) => formatDisplayUsername(r.user_email || r.user_id || "")).filter((u) => u && u !== "--"))
  ).sort();

  if ($("uh-page-title")) {
    $("uh-page-title").textContent = admin ? "Lịch sử sạc toàn hệ thống" : "Lịch sử sạc của tôi";
  }
  if ($("uh-panel-title")) {
    $("uh-panel-title").textContent = admin
      ? "Danh sách tracking vắn tắt (Bấm vào dòng để xem tên User & chi tiết)"
      : "Danh sách lượt sạc cá nhân theo từng ô";
  }
  if ($("uh-account-sub")) {
    $("uh-account-sub").textContent = admin
      ? `Chế độ Admin · Tracking ${allItems.length} phiên từ ${distinctUsers.length} tài khoản`
      : auth?.email
        ? `Tài khoản: ${formatDisplayUsername(auth.email)} · Chỉ hiển thị lượt sạc của tài khoản này`
        : "--";
  }

  // Admin: bảng vắn tắt 3 cột (Thời gian | Ô sạc | Trạng thái & Chi tiết); User: hiện đủ cột + số thứ tự Lần #
  if ($("uh-col-turn")) $("uh-col-turn").hidden = admin;
  if ($("uh-col-soc")) $("uh-col-soc").hidden = admin;
  if ($("uh-col-dur")) $("uh-col-dur").hidden = admin;
  if ($("uh-col-energy")) $("uh-col-energy").hidden = admin;
  if ($("uh-col-temp")) $("uh-col-temp").hidden = admin;

  const userFilterEl = $("uh-user-filter");
  if (userFilterEl) {
    userFilterEl.hidden = !admin;
    if (admin) {
      const curVal = uh.filterUser || "ALL";
      const expectedKeys = ["ALL", ...distinctUsers].join("|");
      if (userFilterEl.dataset.keys !== expectedKeys) {
        userFilterEl.dataset.keys = expectedKeys;
        userFilterEl.innerHTML = "";
        const optAll = document.createElement("option");
        optAll.value = "ALL";
        optAll.textContent = `Tất cả người dùng (${distinctUsers.length})`;
        userFilterEl.append(optAll);
        distinctUsers.forEach((u) => {
          const opt = document.createElement("option");
          opt.value = u;
          opt.textContent = u;
          userFilterEl.append(opt);
        });
      }
      userFilterEl.value = distinctUsers.includes(curVal) ? curVal : "ALL";
      uh.filterUser = userFilterEl.value;
    }
  }

  const syncPill = $("uh-sync-pill");
  if (syncPill) {
    if (uh.syncState === "syncing") {
      syncPill.textContent = "Đang đồng bộ...";
      syncPill.className = "status-pill is-warn";
    } else if (uh.syncState === "cloud") {
      syncPill.textContent = admin ? "Tổng hợp toàn hệ thống" : "Đã đồng bộ Supabase";
      syncPill.className = "status-pill is-ok";
    } else if (uh.syncState === "local") {
      syncPill.textContent = uh.syncNote || "Lưu cục bộ";
      syncPill.className = "status-pill is-warn";
    } else {
      syncPill.textContent = "Sẵn sàng";
      syncPill.className = "status-pill is-ok";
    }
  }

  const filterSlot = uh.filterSlot || "ALL";
  const filterUser = admin ? uh.filterUser || "ALL" : "ALL";
  const userScopedItems = allItems.filter((r) => {
    if (filterUser !== "ALL" && formatDisplayUsername(r.user_email || r.user_id || "") !== filterUser) return false;
    return true;
  });
  const items = userScopedItems.filter((r) => {
    if (filterSlot !== "ALL" && r.slot_id !== filterSlot) return false;
    return true;
  });

  // Luôn cập nhật thống kê lượt sử dụng từng ô ở phía dưới danh sách
  renderSlotUsageStats(userScopedItems, admin);

  const activeCnt = items.filter((r) => r.status === "CHARGING").length;
  const totalKwh = items.reduce((acc, r) => acc + (Number(r.energy_kwh) || 0), 0);
  const doneItems = items.filter((r) => Number(r.duration_sec) > 0);
  const avgDur = doneItems.length
    ? doneItems.reduce((acc, r) => acc + Number(r.duration_sec || 0), 0) / doneItems.length
    : 0;

  if ($("uh-total")) $("uh-total").textContent = String(items.length);
  if ($("uh-active")) $("uh-active").textContent = String(activeCnt);
  if ($("uh-energy")) $("uh-energy").textContent = `${totalKwh.toFixed(2)} kWh`;
  if ($("uh-avg-dur")) $("uh-avg-dur").textContent = formatDurationVi(avgDur);

  const emptyBox = $("uh-empty-box");
  const tableWrap = $("uh-table-wrap");
  const tbody = $("uh-table-body");
  if (!emptyBox || !tableWrap || !tbody) return;

  if ($("uh-empty-msg")) {
    $("uh-empty-msg").textContent = admin
      ? "Chưa có phiên sạc nào của người dùng được ghi nhận trên hệ thống."
      : "Chưa có phiên sạc nào được ghi cho tài khoản này. Khi bạn đang đăng nhập và sạc tại trang Bãi đỗ (ví dụ lần 1 ô A01, lần 2 ô A04), mọi lượt sẽ tự động lưu riêng tại đây.";
  }

  if (!items.length) {
    emptyBox.hidden = false;
    tableWrap.hidden = true;
    tbody.innerHTML = "";
    return;
  }

  emptyBox.hidden = true;
  tableWrap.hidden = false;
  tbody.innerHTML = "";

  const STATUS_LABEL = {
    CHARGING: ["Đang sạc", "is-ok"],
    COMPLETED: ["Sạc đầy", "is-ok"],
    STOPPED: ["Đã dừng", "is-warn"],
    FAULT: ["Ngắt sự cố", "is-err"],
  };
  const REASON_LABEL = {
    MANUAL: "Người dùng dừng",
    TARGET_REACHED: "Đạt mục tiêu pin",
    CABLE_UNPLUGGED: "Đã rút dây",
    EXIT_GATE: "Xe rời ô",
    VEHICLE_DEPARTED: "Xe rời khỏi ô",
    PCCC_TRIP: "Ngắt PCCC",
  };

  // Đánh số thứ tự lượt sạc theo thời gian (Lần 1 là cũ nhất -> Lần N là mới nhất)
  const totalUserTurns = items.length;

  items.forEach((row, idx) => {
    const rowKey = getHistoryRowKey(row);
    const isExpanded = admin && uh.expandedId === rowKey;
    const [stText, stCls] = STATUS_LABEL[row.status] || [row.status || "--", "is-warn"];
    const rTxt = row.stop_reason && REASON_LABEL[row.stop_reason] ? REASON_LABEL[row.stop_reason] : "";

    const tr = document.createElement("tr");
    tr.className = `uh-row-main${admin ? " is-clickable" : ""}${isExpanded ? " is-expanded" : ""}`;
    tr.dataset.rowKey = rowKey;

    if (admin) {
      // Admin: ghi vắn tắt (Thời gian tracking | Vị trí ô | Trạng thái + Chi tiết)
      tr.tabIndex = 0;
      tr.setAttribute("role", "button");
      tr.setAttribute("aria-expanded", String(isExpanded));

      const tdTime = document.createElement("td");
      tdTime.className = "mono";
      const endClock = row.ended_at ? formatHistoryClockOnly(row.ended_at) : "";
      tdTime.textContent = endClock ? `${formatHistoryTime(row.started_at)} → ${endClock}` : formatHistoryTime(row.started_at);

      const tdSlot = document.createElement("td");
      const slotBadge = document.createElement("span");
      slotBadge.className = "uh-slot-badge mono";
      slotBadge.textContent = row.slot_id || "--";
      tdSlot.append(slotBadge);

      const tdSt = document.createElement("td");
      const stWrap = document.createElement("div");
      stWrap.className = "uh-admin-st-wrap";
      const pill = document.createElement("span");
      pill.className = `status-pill ${stCls}`;
      pill.textContent = stText;
      const expandHint = document.createElement("span");
      expandHint.className = "uh-expand-hint";
      expandHint.textContent = isExpanded ? "Thu gọn ▴" : "Chi tiết ▾";
      stWrap.append(pill, expandHint);
      tdSt.append(stWrap);

      tr.append(tdTime, tdSlot, tdSt);

      const toggleExpand = () => {
        uh.expandedId = uh.expandedId === rowKey ? null : rowKey;
        renderUserHistoryPage();
        requestAnimationFrame(() => {
          const safeKey = typeof CSS !== "undefined" && typeof CSS.escape === "function" ? CSS.escape(rowKey) : rowKey.replace(/"/g, '\\"');
          const targetRow = document.querySelector(`#uh-table-body tr.uh-row-main[data-row-key="${safeKey}"]`);
          if (targetRow) centerSelectedElement(targetRow, { block: "center", inline: "nearest", smooth: true });
        });
      };
      tr.addEventListener("click", toggleExpand);
      tr.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          toggleExpand();
        }
      });
      tbody.append(tr);

      if (isExpanded) {
        const detailTr = document.createElement("tr");
        detailTr.className = "uh-detail-row";
        const detailTd = document.createElement("td");
        detailTd.colSpan = 3;

        const card = document.createElement("div");
        card.className = "uh-detail-card";
        const dispUser = formatDisplayUsername(row.user_email || row.user_id || "--");
        const detailPairs = [
          ["Tài khoản (User)", dispUser],
          ["Vị trí ô & Khu vực", `${row.slot_id || "--"} · ${row.lot_id || "lot1"}`],
          ["Bắt đầu", formatHistoryTime(row.started_at)],
          ["Kết thúc / Thời lượng", row.status === "CHARGING" ? "Đang diễn ra" : `${row.ended_at ? formatHistoryTime(row.ended_at) : "--"} (${formatDurationVi(row.duration_sec)})`],
          ["Mức pin (SoC)", `${row.start_soc ?? 0}% → ${row.end_soc ?? row.start_soc ?? 0}% (MT ${row.target_soc ?? 100}%)`],
          ["Điện năng ước tính", `${Number(row.energy_kwh || 0).toFixed(2)} kWh`],
          ["Nhiệt độ cực đại", row.max_temp_c != null ? `${Number(row.max_temp_c).toFixed(1)} °C` : "--"],
          ["Lý do / Ghi chú", rTxt ? `${stText} · ${rTxt}` : stText],
        ];
        const gridEl = document.createElement("div");
        gridEl.className = "uh-detail-grid";
        detailPairs.forEach(([k, v]) => {
          const box = document.createElement("div");
          box.className = "uh-detail-item";
          const lbl = document.createElement("span");
          lbl.className = "uh-detail-k";
          lbl.textContent = k;
          const val = document.createElement("strong");
          val.className = "uh-detail-v mono";
          val.textContent = v;
          box.append(lbl, val);
          gridEl.append(box);
        });
        card.append(gridEl);
        detailTd.append(card);
        detailTr.append(detailTd);
        tbody.append(detailTr);
      }
      return;
    }

    // Giao diện Người dùng: hiển thị rõ từng lượt sạc riêng (#1, #2...) tại từng ô
    const turnNum = totalUserTurns - idx;
    const tdTurn = document.createElement("td");
    tdTurn.className = "mono uh-turn-cell";
    tdTurn.textContent = `Lần ${turnNum}`;

    const tdTime = document.createElement("td");
    tdTime.className = "mono";
    tdTime.textContent = formatHistoryTime(row.started_at);

    const tdSlot = document.createElement("td");
    const slotBadge = document.createElement("span");
    slotBadge.className = "uh-slot-badge mono";
    slotBadge.textContent = row.slot_id || "--";
    tdSlot.append(slotBadge);

    const tdSoc = document.createElement("td");
    tdSoc.className = "mono";
    tdSoc.textContent = `${row.start_soc ?? 0}% → ${row.end_soc ?? row.start_soc ?? 0}% (MT ${row.target_soc ?? 100}%)`;

    const tdDur = document.createElement("td");
    tdDur.className = "mono";
    tdDur.textContent = row.status === "CHARGING" ? "Đang diễn ra" : formatDurationVi(row.duration_sec);

    const tdKwh = document.createElement("td");
    tdKwh.className = "mono";
    tdKwh.textContent = `${Number(row.energy_kwh || 0).toFixed(2)} kWh`;

    const tdTemp = document.createElement("td");
    tdTemp.className = "mono";
    tdTemp.textContent = row.max_temp_c != null ? `${Number(row.max_temp_c).toFixed(1)} °C` : "--";

    const tdSt = document.createElement("td");
    const pill = document.createElement("span");
    pill.className = `status-pill ${stCls}`;
    pill.textContent = rTxt ? `${stText} · ${rTxt}` : stText;
    tdSt.append(pill);

    tr.append(tdTurn, tdTime, tdSlot, tdSoc, tdDur, tdKwh, tdTemp, tdSt);
    tr.addEventListener("click", () => {
      centerSelectedElement(tr, { block: "center", inline: "nearest", smooth: true });
    });
    tbody.append(tr);
  });
}

function isControlLockedByPin() {
  if (isAdminUser()) return false;
  const hash = appState.cloudCfg?.pinHash || hashPin(appState.cloudCfg?.controlPin);
  return Boolean(hash) && !appState.cloud.pinUnlocked;
}

function guardControlPin() {
  if (isAdminUser()) return true;
  if (!isControlLockedByPin()) return true;
  showToast("Chỉ Admin mới có quyền điều khiển thiết bị", "warn");
  openAuthModal();
  return false;
}

function buildGroupShareUrl() {
  const cfg = {
    b: appState.hwCfg.board,
    m: appState.hwCfg.mode,
    mu: appState.cloudCfg.mqttUrl,
    mp: appState.cloudCfg.mqttPrefix,
    mn: appState.cloudCfg.mqttUser,
    su: appState.cloudCfg.sbUrl,
    sk: appState.cloudCfg.sbKey,
    ph: appState.cloudCfg.pinHash || hashPin(appState.cloudCfg.controlPin),
  };
  const jsonStr = JSON.stringify(cfg);
  const bytes = new TextEncoder().encode(jsonStr);
  let bin = "";
  bytes.forEach((b) => (bin += String.fromCharCode(b)));
  const b64 = btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const base = window.location.href.split("?")[0].split("#")[0];
  return `${base}?cfg=${b64}`;
}

function isTrustedEndpointUrl(rawUrl, kind) {
  try {
    const u = new URL(String(rawUrl || "").trim());
    if (kind === "sb") {
      return u.protocol === "https:" && u.hostname.endsWith(".supabase.co");
    }
    if (kind === "mqtt") {
      return (u.protocol === "wss:" || u.protocol === "ws:") && (u.hostname.endsWith(".emqxsl.com") || u.hostname === "localhost" || u.hostname === "127.0.0.1");
    }
    return false;
  } catch (_) {
    return false;
  }
}

function applySharedUrlConfig() {
  try {
    const sp = new URLSearchParams(window.location.search || "");
    const raw = sp.get("cfg");
    if (!raw) return;
    const b64 = raw.replace(/-/g, "+").replace(/_/g, "/");
    const bin = atob(b64);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    const parsed = JSON.parse(new TextDecoder().decode(bytes));
    if (parsed.b === "esp8266" || parsed.b === "esp32") appState.hwCfg.board = parsed.b;
    if (["auto", "server", "direct", "mqtt"].includes(parsed.m)) appState.hwCfg.mode = parsed.m;
    if (parsed.mu && isTrustedEndpointUrl(parsed.mu, "mqtt")) appState.cloudCfg.mqttUrl = String(parsed.mu);
    if (parsed.mp) appState.cloudCfg.mqttPrefix = String(parsed.mp);
    if (parsed.mn) appState.cloudCfg.mqttUser = String(parsed.mn);
    if (parsed.mw) appState.cloudCfg.mqttPass = String(parsed.mw);
    if (parsed.su && isTrustedEndpointUrl(parsed.su, "sb")) appState.cloudCfg.sbUrl = String(parsed.su);
    if (parsed.sk) appState.cloudCfg.sbKey = String(parsed.sk);
    if (parsed.ph) {
      appState.cloudCfg.pinHash = String(parsed.ph);
      appState.cloudCfg.controlPin = "";
      appState.cloud.pinUnlocked = false;
    }
    saveHwConfig(appState.hwCfg);
    saveCloudConfig(appState.cloudCfg);
  } catch (_) {}
}

async function sendHardwareCommand(cmd) {
  if (appState.hwCfg?.mode === "mqtt") {
    const client = appState.cloud.mqttClient;
    if (!client || !client.isConnected()) {
      showToast("Chưa kết nối EMQX Cloud · Lệnh chỉ áp dụng cục bộ", "warn");
      return false;
    }
    const topic = `${appState.cloudCfg.mqttPrefix || "sepcs/v1/lot1"}/control`;
    const ok = client.publish(topic, { ...cmd, ts: Date.now() }, 1);
    if (!ok) showToast("Gửi lệnh qua EMQX thất bại", "warn");
    return ok;
  }
  if (appState.hwCfg?.mode === "direct") {
    const base = getDirectEspBaseUrl();
    if (!base) return false;
    try {
      const res = await rawFetch("/api/control", cmd, { baseUrl: base, timeoutMs: 2400, useAuth: true });
      if (!res.ok) throw new Error(res.data?.error || `HTTP ${res.status}`);
      if (res.data && typeof res.data === "object" && (res.data.slots || res.data.actuators || res.data.state)) {
        ingestDirectEspPayload(res.data, res.latencyMs);
      }
      return true;
    } catch (err) {
      showToast(`Gửi lệnh tới ${getBoardProfile().label} thất bại (${err?.message || "mất nối"})`, "warn");
      return false;
    }
  }
  return false;
}

function initBlynkBridge() {
  if (typeof window.BlynkBridge !== "function") return;
  try {
    const bridge = new window.BlynkBridge({ logEnabled: false });
    if (!bridge.isBridgeAvailable()) {
      bridge.destroy();
      return;
    }
    appState.hwLink.blynkActive = true;
    appState.hwLink.source = "blynk";
    appState.hwLink.status = "connected";
    const fields = ["status", "temperature", "gas"];
    const applyPacket = (packet) => {
      if (!packet || !Number.isInteger(packet.index) || packet.index < 0 || packet.index >= 12) return;
      const idx = Math.floor(packet.index / 3);
      const field = fields[packet.index % 3];
      if (packet.label && packet.label !== `slot_${idx + 1}_${field}`) return;
      if (!appState.parking) initStandaloneData();
      const slot = appState.parking.slots[idx];
      if (!slot) return;
      if (field === "status" && typeof packet.value === "string") {
        const st = packet.value.toUpperCase();
        slot.occupancy = st === "ALERT" || st === "FAULT" ? "UNDER_REPAIR" : OCC_LABEL[st] ? st : slot.occupancy;
        slot.cableState = st === "CHARGING" ? "CONNECTED" : st === "EMPTY" ? "NONE" : slot.cableState;
      } else if (field === "temperature" && Number.isFinite(Number(packet.value))) {
        slot.temperature = Number(Number(packet.value).toFixed(1));
        slot.tempSensorOk = true;
      } else if (field === "gas" && Number.isFinite(Number(packet.value))) {
        if (!appState.safety.hardware) appState.safety.hardware = { online: true, telemetry: cloneObj(appState.safety.demo.telemetry) };
        appState.safety.hardware.online = true;
        appState.safety.hardware.telemetry.sensors.gas = Math.max(0, Math.min(100, Number(packet.value)));
        appState.safety.hardware.telemetry.sensors.gas_ok = true;
      }
      appState.standalone = false;
      appState.hwLink.lastSyncAt = Date.now();
      syncCameraFromSlots();
      recordHistorySample(getTelemetry());
      render();
    };
    bridge.setCallbacks({ onValueUpdated: applyPacket });
    bridge.getValues().then((vals) => Array.isArray(vals) && vals.forEach(applyPacket)).catch(() => {});
  } catch (_) {}
}

function detachSseStream() {
  if (appState.sse) {
    try {
      appState.sse.close();
    } catch (_) {}
    appState.sse = null;
  }
}

function attachSseStream() {
  if (appState.sse || typeof window.EventSource !== "function") return;
  if (window.location.protocol === "file:" || appState.hwCfg?.mode === "direct") return;
  if (appState.standalone) return;
  try {
    const es = new EventSource(`${getServerBaseUrl()}/api/parking/stream`);
    es.onmessage = (ev) => {
      if (appState.simOverrideActive || appState.hwCfg?.mode === "direct") return;
      try {
        const data = JSON.parse(ev.data);
        if (data && Array.isArray(data.slots)) {
          mergeParkingPreservingState(data);
          syncActuatorsFromSafety();
          render();
        }
      } catch (_) {}
    };
    es.onerror = () => {
      detachSseStream();
    };
    appState.sse = es;
  } catch (_) {}
}

/* ==================== ALIGNMENT REJECTION & CAMERA SNAPSHOT ==================== */
function isBadAlignment(al) {
  const u = String(al || "").toUpperCase();
  return u === "TILTED" || u === "MISALIGNED";
}

function renderSyntheticCameraSnapshot(slot, alignment) {
  try {
    const c = document.createElement("canvas");
    c.width = 560;
    c.height = 350;
    const ctx = c.getContext("2d");
    if (!ctx) return "";

    // Nền mặt sân bãi đỗ xe từ góc nhìn Camera AI trên cao
    ctx.fillStyle = "#161a20";
    ctx.fillRect(0, 0, c.width, c.height);

    // Thanh cảnh báo đỏ trên cùng
    const alCode = String(alignment || "MISALIGNED").toUpperCase();
    const alVi = alCode === "TILTED" ? "ĐỖ CHÉO" : "ĐỖ LỆCH VẠCH";
    ctx.fillStyle = "#c81e1e";
    ctx.fillRect(0, 0, c.width, 46);
    ctx.fillStyle = "#ffffff";
    ctx.font = "700 15px ui-monospace, Menlo, Consolas, monospace";
    ctx.fillText(`TỪ CHỐI CẤP SẠC · Ô ${slot.id}: ${alVi}`, 14, 21);
    ctx.font = "500 11px ui-monospace, Menlo, Consolas, monospace";
    ctx.fillStyle = "#fee2e2";
    const nowTxt = new Date().toLocaleString("vi-VN");
    ctx.fillText(`CAMERA AI SNAPSHOT · ${nowTxt} · YÊU CẦU ĐỖ ĐÚNG VẠCH`, 14, 38);

    // Vẽ 4 ô đỗ A01..A04 với vạch sơn
    const padX = 28;
    const bayY = 76;
    const bayH = 228;
    const gap = 14;
    const bayW = Math.floor((c.width - padX * 2 - gap * 3) / 4);
    const slots = appState.parking?.slots || [];

    for (let i = 0; i < 4; i++) {
      const bx = padX + i * (bayW + gap);
      const s = slots[i] || { id: `A0${i + 1}`, occupancy: "EMPTY", alignment: "NONE" };
      const isTarget = s.id === slot.id;

      ctx.strokeStyle = isTarget ? "#ff4d4f" : "#76b900";
      ctx.lineWidth = isTarget ? 3 : 2;
      ctx.strokeRect(bx, bayY, bayW, bayH);

      ctx.fillStyle = isTarget ? "rgba(255,77,79,0.16)" : "rgba(118,185,0,0.06)";
      ctx.fillRect(bx + 2, bayY + 2, bayW - 4, bayH - 4);

      // Nhãn mã ô
      ctx.fillStyle = isTarget ? "#ff8a8c" : "#a3e635";
      ctx.font = "700 13px ui-monospace, Menlo, Consolas, monospace";
      ctx.fillText(s.id, bx + 8, bayY + 20);

      const occ = isTarget || s.occupancy === "CHARGING" || s.occupancy === "PARKED";
      if (occ) {
        ctx.save();
        const cx = bx + bayW / 2 + (isTarget && alCode === "MISALIGNED" ? 22 : 0);
        const cy = bayY + bayH / 2 + 12;
        ctx.translate(cx, cy);
        if (isTarget) {
          ctx.rotate(alCode === "TILTED" ? 0.34 : 0.14);
        }
        const cw = bayW * 0.62;
        const ch = bayH * 0.62;
        ctx.fillStyle = isTarget ? "#3a1d21" : "#242c35";
        ctx.strokeStyle = isTarget ? "#ff4d4f" : "#94a3b8";
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.roundRect(-cw / 2, -ch / 2, cw, ch, 10);
        ctx.fill();
        ctx.stroke();

        // Kính lái
        ctx.fillStyle = isTarget ? "rgba(255,138,140,0.3)" : "rgba(148,163,184,0.28)";
        ctx.fillRect(-cw * 0.34, -ch * 0.32, cw * 0.68, ch * 0.22);
        ctx.restore();
      }

      if (isTarget) {
        ctx.fillStyle = "#ff4d4f";
        ctx.fillRect(bx + 6, bayY + bayH - 28, bayW - 12, 22);
        ctx.fillStyle = "#ffffff";
        ctx.font = "700 11px ui-monospace, Menlo, Consolas, monospace";
        ctx.fillText(alCode === "TILTED" ? "ĐỖ CHÉO!" : "ĐỖ LỆCH!", bx + 16, bayY + bayH - 13);
      }
    }

    // Viền đỏ ngoài khung ảnh
    ctx.strokeStyle = "#ff4d4f";
    ctx.lineWidth = 4;
    ctx.strokeRect(2, 2, c.width - 4, c.height - 4);

    ctx.fillStyle = "#9ca3af";
    ctx.font = "600 11px ui-monospace, Menlo, Consolas, monospace";
    ctx.fillText("SEPCS CAMERA AI · CHỤP TỰ ĐỘNG KHI TỪ CHỐI CẤP NGUỒN SẠC", 14, c.height - 14);
    return c.toDataURL("image/png");
  } catch (_) {
    return "";
  }
}

function triggerMisalignedChargeRejection(slot, alignment, fromMqtt) {
  if (!slot) return;
  const alCode = String(alignment || getBayAlignment(slot, getCameraInfo()) || "MISALIGNED").toUpperCase();
  const alVi = alCode === "TILTED" ? "Đỗ chéo" : "Đỗ lệch";
  const timeText = new Date().toLocaleString("vi-VN");

  // 1. Từ chối cấp nguồn sạc ngay & đưa đầu đo nhiệt về ngủ (--°C)
  slot.occupancy = "PARKED";
  slot.stopReason = "MISALIGNED_BLOCK";
  slot.tempActive = false;

  // 2. Tạo ảnh bằng chứng tức thì để hiển thị ngay (sẽ tự thay bằng ảnh JPEG camera thật khi Hub trả về)
  const fallbackImg = renderSyntheticCameraSnapshot(slot, alCode);
  appState.cloud.dismissedAlertKey = "";
  appState.cloud.alignAlert = {
    slotId: slot.id,
    alignment: alCode,
    alignmentLabel: alVi,
    reason: `Từ chối cấp nguồn sạc — Ô ${slot.id} đang ${alVi.toLowerCase()}. Vui lòng lùi xe và đỗ lại đúng giữa vạch sơn trước khi sạc.`,
    timeText,
    source: "camera_preview",
    userChargeAttempt: true,
    imageDataUrl: fallbackImg,
  };
  renderAlignRejectPanel();

  // 3. Gửi lệnh ngắt trụ + yêu cầu Hub chụp ảnh Camera thật qua EMQX & HTTP cục bộ (kèm cờ userChargeAttempt=true)
  if (!fromMqtt) {
    sendHardwareCommand({ slotId: slot.id, pillarState: "STOP", reason: alCode });
    sendHardwareCommand({
      action: "capture_misaligned",
      slotId: slot.id,
      alignment: alCode,
      userChargeAttempt: true,
    });
    const hubBase =
      window.location.protocol !== "file:" && window.location.port === "18891"
        ? window.location.origin
        : normalizeBaseUrl(appState.camCfg?.lanIp) || "http://127.0.0.1:18891";
    const mixedContentBlocked = window.location.protocol === "https:" && hubBase.startsWith("http://");
    if (!mixedContentBlocked) {
      fetch(`${hubBase}/api/camera-snapshot`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ slotId: slot.id, alignment: alCode, userChargeAttempt: true }),
      })
        .then((r) => (r.ok ? r.json() : null))
        .then((res) => {
          if (res?.ok && res.alert?.imageDataUrl && isSafeImageDataUrl(res.alert.imageDataUrl)) {
            appState.cloud.alignAlert = {
              ...appState.cloud.alignAlert,
              ...res.alert,
              userChargeAttempt: true,
            };
            renderAlignRejectPanel();
          }
        })
        .catch(() => {});
    }
  }

  // 4. Lưu nhật ký từ chối sạc lên Supabase (nếu đã cấu hình DB)
  if (hasSupabaseConfig() && !fromMqtt) {
    supabaseRequest("safety_events", "POST", [
      {
        lot_id: "lot1",
        slot_id: slot.id,
        severity: "WARN",
        event_type: "ALIGNMENT_REJECTED",
        message: `[Web/Cam] Từ chối cấp sạc ô ${slot.id} (${alVi}) — Người dùng bấm cấp sạc khi chưa đỗ đúng vị trí`,
      },
    ]).catch(() => {});
  }

  // 5. Phát thông báo Popup + OS Notification + Toast ngay khi người dùng bấm cấp sạc cho xe đỗ lệch
  pushPopupNotification({
    key: `p2_align_${slot.id}`,
    title: "Đỗ chưa đúng vị trí · Chặn cấp sạc",
    body: appState.cloud.alignAlert.reason,
    severity: "warn",
    slotId: slot.id,
    force: true,
  });
  showToast(`Từ chối cấp sạc ${slot.id} (${alVi}) — Vui lòng đỗ xe đúng vị trí!`, "err");
}

function renderAlignRejectPanel() {
  const panel = $("align-reject-panel");
  if (!panel) return;
  const al = appState.cloud.alignAlert;
  if (!al) {
    panel.hidden = true;
    return;
  }
  panel.hidden = false;
  if ($("align-reject-title")) {
    $("align-reject-title").textContent = `Ô ${al.slotId} đang ${String(al.alignmentLabel || "đỗ lệch").toLowerCase()} — Từ chối cấp nguồn sạc`;
  }
  if ($("align-reject-msg")) {
    $("align-reject-msg").textContent = al.reason;
  }
  if ($("align-reject-time")) {
    $("align-reject-time").textContent = `Chụp lúc ${al.timeText || "--"}`;
  }
  if ($("align-reject-src")) {
    const src = String(al.source || "");
    $("align-reject-src").textContent =
      src === "camera_live_zoom"
        ? `PHÓNG TO TRỰC TIẾP · ${al.slotId}`
        : src === "camera_snapshot_zoom" || src === "camera_rtsp_zoom"
          ? `PHÓNG TO CAMERA · ${al.slotId}`
          : src && src !== "camera_preview"
            ? `CAMERA THẬT · ${al.slotId}`
            : `CAMERA AI · ${al.slotId}`;
  }
  if ($("align-reject-img") && isSafeImageDataUrl(al.imageDataUrl)) {
    $("align-reject-img").src = al.imageDataUrl;
    const modal = $("photo-zoom-modal");
    const modalImg = $("photo-zoom-img");
    if (modal && !modal.hidden && modalImg) {
      modalImg.src = al.imageDataUrl;
    }
  }
}

function applyLocalBayAction(path, body) {
  const slots = appState.parking?.slots || [];
  const slot = slots.find((s) => s.id === body.slotId);
  if (!slot) throw new Error("Không tìm thấy ô đỗ");
  const tele = getTelemetry();

  if (path === "/api/parking/start-session") {
    if (isSingleBayLockMode()) {
      const claimed = appState.claimedBayIdx !== null ? slots[appState.claimedBayIdx] : null;
      if (!claimed || claimed.id !== slot.id) {
        throw new Error(`Bạn chỉ có thể điều khiển sạc trên ô trống mình đã chọn`);
      }
    }
    const charging = body.targetSoc !== null && Number(body.targetSoc) > 0;
    if (charging && (tele.isAlarm || appState.pcccAlarm || tele.latched)) {
      throw new Error("Hệ thống đang khóa khẩn cấp PCCC — không thể cấp sạc");
    }
    const camInfoNow = getCameraInfo();
    const curAlign = getBayAlignment(slot, camInfoNow);
    const curPlugged = isBayPlugged(slot, camInfoNow);
    const curOccupied = slot.occupancy !== "EMPTY" && slot.occupancy !== "RESERVED";
    // Kiểm tra đỗ lệch TRƯỚC khi kiểm tra Relay D22 tắt (vì ở chế độ Standby/P2 phần cứng chủ động giữ Relay OFF)
    if (charging && isBadAlignment(curAlign)) {
      triggerMisalignedChargeRejection(slot, curAlign, false);
      syncCameraFromSlots();
      syncA01LoadState(getTelemetry());
      render();
      return { ok: false, rejected: true, reason: "MISALIGNED", state: appState.parking };
    }
    if (charging && appState.actuators.relayD22 !== "ON") {
      throw new Error(`Hệ thống đang khóa hoặc Relay ${getBoardProfile().pins.relay} đang tắt`);
    }
    if (charging && isCameraOccluded() && slot.occupancy !== "CHARGING") {
      slot.occupancy = "PARKED";
      slot.cableState = "CONNECTED";
      slot.occludedBlocked = true;
      slot.tempActive = false;
      syncCameraFromSlots();
      syncA01LoadState(getTelemetry());
      render();
      throw new Error(`P2 Fail-Safe: Camera đang bị che — tạm chặn cấp sạc mới tại ô ${slot.id}`);
    }
    if (charging && !curPlugged && (curOccupied || (camInfoNow.online && !appState.simOverrideActive))) {
      slot.tempActive = false;
      render();
      throw new Error(
        curOccupied
          ? `Chưa phát hiện súng sạc tại ô ${slot.id} — Vui lòng cắm dây sạc vào xe trước khi sạc`
          : `Ô ${slot.id} chưa có xe / chưa phát hiện súng sạc`
      );
    }
    slot.occludedBlocked = false;
    slot.alignBlocked = false;
    slot.occupancy = charging ? "CHARGING" : "PARKED";
    slot.targetSoc = charging ? Number(body.targetSoc || 100) : 100;
    slot.soc = charging ? Number(body.initialSoc || slot.soc || 35) : Number(slot.soc || 48);
    slot.reservedRemainingSec = 0;
    slot.stopReason = null;
    slot.alignment = slot.alignment && slot.alignment !== "NONE" ? slot.alignment : "ALIGNED";
    slot.cableState = charging ? "CONNECTED" : "NONE";
    slot.chargeFull = false;
    slot.ticketCode = `LOCAL-${slot.id}-${Date.now() % 1000}`;
    if (charging) {
      if (isSingleBayLockMode() && appState.claimedBayIdx === slot.slotNum - 1) {
        appState.claimedChargeStarted = true;
        saveClaimedBay();
      }
      recordUserChargeStart(slot);
    }
  } else if (path === "/api/parking/reserve") {
    slot.occupancy = "RESERVED";
    slot.targetSoc = Number(body.targetSoc || 100);
    slot.reservedRemainingSec = 300;
    slot.alignment = "NONE";
    slot.cableState = "NONE";
  } else if (path === "/api/parking/cancel-reservation") {
    slot.occupancy = "EMPTY";
    slot.reservedRemainingSec = 0;
    slot.alignment = "NONE";
    slot.cableState = "NONE";
  } else if (path === "/api/parking/stop-charge") {
    if (isSingleBayLockMode()) {
      const claimed = appState.claimedBayIdx !== null ? slots[appState.claimedBayIdx] : null;
      if (!claimed || claimed.id !== slot.id) {
        throw new Error("Bạn không thể ngắt sạc ô của người khác");
      }
    }
    slot.occupancy = "PARKED";
    slot.stopReason = body.reason || "MANUAL";
    if (body.reason === "CABLE_UNPLUGGED") {
      slot.cableState = "NONE";
      slot.chargeFull = false;
    }
    if (Number.isFinite(body.soc)) slot.soc = body.soc;
    recordUserChargeStop(slot, body.reason || "MANUAL");
  } else if (path === "/api/parking/exit-gate") {
    if (tele.latched || appState.pcccAlarm) {
      throw new Error("Barie đang khóa an toàn · Không thể mở cổng");
    }
    recordUserChargeStop(slot, "EXIT_GATE");
    slot.occupancy = "EMPTY";
    slot.soc = 0;
    slot.reservedRemainingSec = 0;
    slot.stopReason = null;
    slot.ticketCode = null;
    slot.alignment = "NONE";
    slot.cableState = "NONE";
    slot.chargeFull = false;
    if (isSingleBayLockMode() && appState.claimedBayIdx === slot.slotNum - 1) {
      appState.claimedChargeStarted = false;
      appState.claimedBayIdx = null;
      appState.lastClaimedTapAt = 0;
      clearSavedClaimedBay();
    }
    appState.actuators.gateD13 = "OPEN";
    if (appState.parking.protection) appState.parking.protection.servoD13 = "OPEN";
    sendHardwareCommand({ gate: "OPEN" });
    setTimeout(() => {
      const cur = getTelemetry();
      if (!cur.latched && !appState.pcccAlarm && appState.actuators.gateD13 === "OPEN") {
        appState.actuators.gateD13 = "CLOSED";
        if (appState.parking?.protection) appState.parking.protection.servoD13 = "CLOSED";
        sendHardwareCommand({ gate: "CLOSED" });
        render();
      }
    }, 2500);
  }

  syncCameraFromSlots();
  return { ok: true, state: appState.parking };
}

async function api(path, body) {
  if (appState.hwCfg?.mode === "direct" || appState.hwCfg?.mode === "mqtt") {
    // Guest & User được phép điều khiển trụ sạc trực tiếp tại trang Bãi đỗ (không cần đăng nhập);
    // các lệnh quản trị hệ thống (Relay tổng / Quạt / PCCC / Cảm biến) vẫn yêu cầu quyền Admin.
    const isPublicBayAction = path.startsWith("/api/parking/");
    if (!isPublicBayAction && !guardControlPin()) {
      throw new Error("Vui lòng đăng nhập tài khoản Admin để điều khiển hệ thống");
    }
    const localRes = path.startsWith("/api/parking/") ? applyLocalBayAction(path, body || {}) : {};
    if (localRes?.rejected) {
      return localRes;
    }
    if (path === "/api/parking/start-session" && Number(body?.targetSoc) > 0) {
      sendHardwareCommand({ slotId: body?.slotId, pillarState: "CHARGING" });
    } else if (path === "/api/parking/stop-charge") {
      sendHardwareCommand({ slotId: body?.slotId, pillarState: "STOP" });
    }
    return localRes;
  }
  if (appState.standalone || appState.simOverrideActive) {
    if (path.startsWith("/api/parking/")) {
      return applyLocalBayAction(path, body || {});
    }
    return {};
  }

  let res = await rawFetch(path, body);
  if (res.status === 401 && path.startsWith("/api/parking/") && body) {
    await rawFetch("/api/parking/auth/driver", {
      plate: "30K-888.88",
      email: "",
      remember: true,
      demoAuto: true,
    }).catch(() => {});
    res = await rawFetch(path, body);
  }
  if (!res.ok) {
    throw new Error(res.data?.error || `Lỗi yêu cầu (${res.status})`);
  }
  return res.data;
}

function mergeParkingPreservingState(incoming) {
  if (!incoming || !Array.isArray(incoming.slots)) return;
  if (!appState.parking || !Array.isArray(appState.parking.slots)) {
    incoming.slots.forEach(ensureSlotFields);
    appState.parking = incoming;
    return;
  }
  const prevById = new Map(appState.parking.slots.map((s) => [s.id, s]));
  incoming.slots.forEach((slot) => {
    const prev = prevById.get(slot.id);
    if (prev) {
      if (typeof slot.tempSensorOk !== "boolean" && typeof prev.tempSensorOk === "boolean") {
        slot.tempSensorOk = prev.tempSensorOk;
      }
      if (typeof slot.ultraSensorOk !== "boolean" && typeof prev.ultraSensorOk === "boolean") {
        slot.ultraSensorOk = prev.ultraSensorOk;
      }
      if (typeof slot.chargeFull !== "boolean" && prev.chargeFull && slot.occupancy === "PARKED") {
        slot.chargeFull = true;
      }
      if (
        slot.occupancy === "CHARGING" &&
        prev.occupancy === "CHARGING" &&
        prev.ticketCode &&
        prev.ticketCode === slot.ticketCode &&
        prev.soc > slot.soc
      ) {
        slot.soc = prev.soc;
      }
      if (slot.occupancy === "CHARGING") {
        slot.cableState = "CONNECTED";
        if (!slot.alignment && prev.alignment) slot.alignment = prev.alignment;
      } else if (slot.occupancy === "EMPTY" || slot.occupancy === "RESERVED") {
        slot.alignment = "NONE";
        slot.cableState = "NONE";
      } else {
        if (!slot.alignment && prev.alignment) slot.alignment = prev.alignment;
        if (!slot.cableState && prev.cableState) slot.cableState = prev.cableState;
      }
    }
    ensureSlotFields(slot);
  });
  appState.parking = incoming;
}

async function refreshCamera() {
  if (appState.hwCfg?.mode === "direct" || appState.hwCfg?.mode === "mqtt" || window.location.protocol === "file:") return;
  if (appState.standalone || appState.simOverrideActive) {
    syncCameraFromSlots();
    return;
  }
  try {
    const r = await rawFetch("/api/camera-slots");
    if (r.ok && r.data) ingestCameraAndBench(r.data);
  } catch (_) {}
}

async function refresh(showFeedback) {
  if (appState.hwCfg?.mode === "mqtt") {
    if (!appState.parking) {
      initEmptyLiveState();
      seedSparklineFromSafety(appState.safety);
      render();
    }
    if (appState.cloudCfg.mqttUrl && (!appState.cloud.mqttClient || !appState.cloud.mqttClient.isConnected())) {
      connectEmqxMqtt(showFeedback);
    }
    return true;
  }
  if (appState.hwCfg?.mode === "direct") {
    return pollDirectEsp(showFeedback);
  }
  if (appState.hwCfg?.mode === "auto" && window.location.protocol === "file:") {
    if (!appState.parking) {
      initStandaloneData();
      seedSparklineFromSafety(appState.safety);
      render();
    }
    if (appState.cloudCfg.mqttUrl && appState.cloudCfg.mqttPass && (!appState.cloud.mqttClient || !appState.cloud.mqttClient.isConnected())) {
      appState.hwCfg.mode = "mqtt";
      saveHwConfig(appState.hwCfg);
      connectEmqxMqtt(showFeedback);
      return true;
    }
    return false;
  }
  try {
    const [pRes, sRes, cRes] = await Promise.all([
      rawFetch("/api/parking/bootstrap"),
      rawFetch("/api/state"),
      rawFetch("/api/camera-slots"),
    ]);
    if (!pRes.ok || !sRes.ok) throw new Error(`HTTP ${pRes.status}/${sRes.status}`);
    appState.standalone = false;
    appState.hwLink.status = "connected";
    appState.hwLink.source = "server";
    appState.hwLink.latencyMs = sRes.latencyMs;
    appState.hwLink.lastSyncAt = Date.now();
    appState.hwLink.lastError = "";
    if (!appState.simOverrideActive) {
      mergeParkingPreservingState(pRes.data);
      appState.safety = sRes.data;
      if (cRes.ok && cRes.data) ingestCameraAndBench(cRes.data);
      if (sRes.data?.demo?.online !== false) appState.offlineElapsedSec = 0;
      syncActuatorsFromSafety();
    }
    attachSseStream();
    seedSparklineFromSafety(sRes.data);
    seedBayHistories(false);
    recordHistorySample(getTelemetry());
    render();
    if (showFeedback) {
      showToast(`Đã đồng bộ máy chủ SEPCS (${sRes.latencyMs} ms)`);
    }
    return true;
  } catch (err) {
    if (appState.hwCfg?.mode === "server") {
      appState.hwLink.status = "error";
      appState.hwLink.lastError = err?.name === "AbortError" ? "Quá thời gian phản hồi" : (err?.message || "Máy chủ LAN không phản hồi");
      if (showFeedback) {
        showToast(`Không kết nối được máy chủ LAN · ${appState.hwLink.lastError}`, "err");
      }
    }
    if (!appState.parking) {
      initStandaloneData();
      seedSparklineFromSafety(appState.safety);
      render();
    } else if (showFeedback) {
      render();
    }
    return false;
  }
}

/* ==================== SAFETY ACTIONS (2-STEP LATCH & TRIP) ==================== */
function mutateDemoTelemetry(fn) {
  if (!appState.safety) appState.safety = createBaselineSafety();
  if (!appState.safety.demo) appState.safety.demo = createBaselineSafety().demo;
  if (!appState.safety.demo.telemetry) {
    appState.safety.demo.telemetry = createBaselineSafety().demo.telemetry;
  }
  fn(appState.safety.demo, appState.safety.demo.telemetry);
  appState.safety.demo.local_instrument = cloneObj(appState.safety.demo.telemetry);
}

async function handleEmergencyTrip(sourceLabel) {
  closeAllActiveUserChargeSessions("PCCC_TRIP");
  const isLiveHw = Boolean(appState.safety?.hardware?.online && appState.safety?.hardware?.telemetry && !appState.standalone);
  if (!isLiveHw) {
    appState.simOverrideActive = true;
  }
  appState.localSafeSince = Date.now();
  mutateDemoTelemetry((demo, t) => {
    demo.online = true;
    t.controller.state = "TRIPPED";
    t.controller.latched = true;
    t.controller.relay_request = false;
    t.controller.buzzer_request = true;
    // Preserve safe_for_reset if sensors are already below reset thresholds for >=5s
    const sens = t.sensors || {};
    const safeNow =
      sens.temp_ok !== false &&
      sens.gas_ok !== false &&
      Number(sens.temperature) < 40 &&
      Number(sens.gas) < 40 &&
      !appState.pcccAlarm;
    if (safeNow && Date.now() - appState.localSafeSince >= 5000) {
      t.controller.safe_for_reset = true;
      t.controller.reset_wait_ms = 0;
    } else {
      t.controller.safe_for_reset = false;
      t.controller.reset_wait_ms = 5000;
    }
  });
  appState.actuators.relayD22 = "TRIPPED";
  appState.actuators.load5v = "OFF";
  appState.actuators.buzzerD33 = "ON";
  appState.actuators.gateD13 = "LOCKED";
  if (appState.parking?.protection) appState.parking.protection.servoD13 = "LOCKED";

  if (appState.hwCfg?.mode === "direct" || appState.hwCfg?.mode === "mqtt") {
    sendHardwareCommand({ action: "emergency" });
  } else if (!appState.standalone) {
    rawFetch("/api/demo", { action: "emergency" }).catch(() => {});
  }
  syncA01LoadState(getTelemetry());
  pushBayHistoryStep(getTelemetry(), false);
  appState.lastActionSig = "";
  showToast(sourceLabel || "Đã ngắt khẩn cấp & khóa an toàn", "err");
  render();
}

async function handleSafetyReset() {
  const tele = getTelemetry();
  if (appState.pcccAlarm) {
    showToast("Cần tắt Báo động PCCC trước khi xác nhận an toàn", "err");
    return;
  }
  if (!tele.online) {
    showToast("Đang mất Wi-Fi · Không thể xác nhận từ xa", "warn");
    return;
  }
  if (!tele.latched) {
    showToast("Hệ thống không ở trạng thái khóa", "warn");
    return;
  }
  if (!tele.safeForReset) {
    const sec = Math.max(1, Math.ceil(tele.resetWaitMs / 1000));
    showToast(`Chờ cảm biến ổn định dưới ngưỡng an toàn (${sec}s)`, "warn");
    return;
  }

  mutateDemoTelemetry((_demo, t) => {
    t.controller.state = "STOPPED";
    t.controller.latched = false;
    t.controller.relay_request = false;
    t.controller.buzzer_request = false;
    t.controller.safe_for_reset = true;
    t.controller.reset_wait_ms = 0;
  });
  appState.actuators.relayD22 = "OFF";
  appState.actuators.load5v = "OFF";
  appState.actuators.buzzerD33 = "OFF";
  appState.actuators.gateD13 = "CLOSED";
  if (appState.parking?.protection) appState.parking.protection.servoD13 = "CLOSED";

  if (appState.hwCfg?.mode === "direct" || appState.hwCfg?.mode === "mqtt") {
    sendHardwareCommand({ action: "reset" });
  } else if (!appState.standalone) {
    rawFetch("/api/demo", { action: "reset" }).catch(() => {});
  }
  syncA01LoadState(getTelemetry());
  pushBayHistoryStep(getTelemetry(), false);
  appState.lastActionSig = "";
  showToast("Xong Bước 1 · Bấm Bước 2 để bật cấp điện");
  render();
}

async function handleSafetyArm() {
  const tele = getTelemetry();
  if (appState.pcccAlarm || tele.latched) {
    showToast("Cần hoàn tất Bước 1 (Xác nhận an toàn) trước", "warn");
    return;
  }
  if (!tele.online) {
    showToast("Đang mất Wi-Fi · Không thể bật điện từ xa", "warn");
    return;
  }
  if (tele.fsmState !== "STOPPED" || !tele.safeForReset) {
    showToast("Chưa đủ điều kiện bật cấp điện", "warn");
    return;
  }

  mutateDemoTelemetry((_demo, t) => {
    t.controller.state = "NORMAL";
    t.controller.latched = false;
    t.controller.relay_request = true;
    t.controller.fan_request = false;
    t.controller.buzzer_request = false;
  });
  appState.actuators.relayD22 = "ON";
  appState.actuators.fanD4 = "ON";
  appState.actuators.fanLevel = 25;
  appState.actuators.buzzerD33 = "OFF";
  appState.actuators.gateD13 = "CLOSED";
  if (appState.parking?.protection) appState.parking.protection.servoD13 = "CLOSED";

  if (appState.hwCfg?.mode === "direct" || appState.hwCfg?.mode === "mqtt") {
    appState.simOverrideActive = false;
    sendHardwareCommand({ action: "arm" });
  } else if (!appState.standalone) {
    rawFetch("/api/demo", { action: "arm" }).catch(() => {});
  }
  syncA01LoadState(getTelemetry());
  pushBayHistoryStep(getTelemetry(), false);
  appState.lastActionSig = "";
  showToast(`Đã bật cấp điện trở lại (Relay ${getBoardProfile().pins.relay} ON)`);
  render();
}
