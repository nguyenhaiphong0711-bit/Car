import { test, expect } from "@playwright/test";
const user = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "driver@example.test",
};
const profile = {
  ...user,
  username: "driver",
  full_name: "Driver",
  role: "user",
  notify_email: false,
  alert_email: "",
  watched_slot: "ALL",
};
async function setup(page, role = "user") {
  let reserved = false,
    failReserve = false;
  const requests = [];
  const physical = ["A01", "A02", "A03", "A04"].map((id) => ({
    id,
    status: "EMPTY",
    occupied: false,
    chargePower: 0,
    tempC: 25,
  }));
  await page.route("**/api/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    let body = {};
    if (path === "/api/auth/login")
      body = {
        access_token: "test-token",
        refresh_token: "test-refresh",
        user,
      };
    else if (path === "/api/profile") body = { profile: { ...profile, role } };
    else if (path === "/api/state") body = { online: false, payload: null };
    else if (path === "/api/parking/bootstrap")
      body = {
        slots: physical.map((s) => ({
          id: s.id,
          reserved: s.id === "A01" && reserved,
          reservedByMe: s.id === "A01" && reserved,
          hasSession: false,
          sessionByMe: false,
        })),
        sessions: [],
        commands: [],
        device: { online: true, payload: { slots: physical } },
      };
    else if (path === "/api/parking/reserve") {
      requests.push(route.request().postDataJSON());
      if (failReserve) {
        failReserve = false;
        return route.fulfill({
          status: 503,
          json: { error: "Kết nối bị gián đoạn" },
        });
      }
      reserved = true;
      body = { slotId: "A01", status: "RESERVED" };
    } else if (path === "/api/parking/cancel-reservation") {
      reserved = false;
      body = { slotId: "A01", status: "CANCELLED" };
    } else
      return route.fulfill({
        status: 404,
        json: { error: "Unknown test endpoint" },
      });
    return route.fulfill({ json: body });
  });
  return {
    requests,
    failNextReservation() {
      failReserve = true;
    },
  };
}
async function login(page) {
  await page.goto("/login");
  await page.getByLabel("Email", { exact: true }).fill(user.email);
  await page.getByLabel("Mật khẩu").fill("example-password");
  await page.getByRole("button", { name: "Đăng nhập", exact: true }).click();
  await expect(page).toHaveURL("/parking");
}
test("dashboard displays four slots without inventing device data", async ({
  page,
}) => {
  await setup(page);
  await page.goto("/");
  await expect(page.locator("article")).toHaveCount(4);
  await expect(
    page.getByText("Chưa có kết nối thiết bị trực tuyến"),
  ).toBeVisible();
});
test("guest is redirected to login before parking actions", async ({
  page,
}) => {
  await setup(page);
  await page.goto("/parking");
  await expect(page).toHaveURL("/login");
  await expect(
    page.getByRole("button", { name: "Đăng nhập", exact: true }),
  ).toBeVisible();
});
test("driver can reserve and cancel a slot", async ({ page }) => {
  const fixture = await setup(page);
  await login(page);
  const slot = page
    .locator("article")
    .filter({ has: page.getByRole("heading", { name: "A01", exact: true }) });
  await slot.getByRole("button", { name: "Đặt chỗ", exact: true }).click();
  await expect(slot.getByText("Bạn đã đặt chỗ")).toBeVisible();
  expect(fixture.requests[0].requestId).toMatch(/^[0-9a-f-]{36}$/);
  await slot.getByRole("button", { name: "Hủy đặt chỗ" }).click();
  await expect(
    slot.getByRole("button", { name: "Đặt chỗ", exact: true }),
  ).toBeVisible();
});
test("retry preserves request id after network failure", async ({ page }) => {
  const fixture = await setup(page);
  fixture.failNextReservation();
  await login(page);
  const slot = page
    .locator("article")
    .filter({ has: page.getByRole("heading", { name: "A01", exact: true }) });
  await slot.getByRole("button", { name: "Đặt chỗ", exact: true }).click();
  await expect(page.getByRole("alert")).toHaveText("Kết nối bị gián đoạn");
  await slot.getByRole("button", { name: "Đặt chỗ", exact: true }).click();
  await expect(slot.getByText("Bạn đã đặt chỗ")).toBeVisible();
  expect(fixture.requests).toHaveLength(2);
  expect(fixture.requests[0].requestId).toBe(fixture.requests[1].requestId);
});
test("driver cannot open administrator controls", async ({ page }) => {
  await setup(page);
  await login(page);
  await expect(
    page.getByRole("link", { name: "Điều khiển", exact: true }),
  ).toHaveCount(0);
  await page.evaluate(() => {
    history.pushState(null, "", "/control");
    dispatchEvent(new PopStateEvent("popstate"));
  });
  await expect(
    page.getByText("Trang này yêu cầu tài khoản quản trị."),
  ).toBeVisible();
});
test("parallel expired requests refresh the session once", async ({ page }) => {
  await setup(page);
  await login(page);
  let refreshes = 0;
  await page.route("**/api/auth/refresh", async (route) => {
    refreshes++;
    await new Promise((r) => setTimeout(r, 40));
    return route.fulfill({
      json: { access_token: "new-token", refresh_token: "new-refresh" },
    });
  });
  await page.route("**/api/profile", (route) =>
    route.request().headers().authorization === "Bearer new-token"
      ? route.fulfill({ json: { profile } })
      : route.fulfill({ status: 401, json: { error: "Expired" } }),
  );
  const results = await page.evaluate(async () => {
    const { api } = await import("/src/views/services/api.js");
    return Promise.all([api("/profile"), api("/profile")]);
  });
  expect(refreshes).toBe(1);
  expect(results).toHaveLength(2);
});

test("React and Express are served by the same application", async ({
  page,
}) => {
  const response = await page.request.get("/api/health");
  expect(response.ok()).toBe(true);
  expect((await response.json()).ok).toBe(true);
  await page.goto("/");
  await expect(
    page.getByRole("heading", { name: "Giám sát bãi đỗ" }),
  ).toBeVisible();
  await expect(page.locator("article")).toHaveCount(4);
  expect(new URL(page.url()).port).toBe("3001");
});

test("signup submits matching password confirmation and shows email message", async ({
  page,
}) => {
  await setup(page);
  let payload;
  await page.route("**/api/auth/signup", (route) => {
    payload = route.request().postDataJSON();
    return route.fulfill({
      status: 201,
      json: { message: "Kiểm tra email xác nhận." },
    });
  });
  await page.goto("/signup");
  await page.getByLabel("Họ và tên").fill("Nguyễn Văn A");
  await page.getByLabel("Email", { exact: true }).fill(user.email);
  await page.getByLabel("Mật khẩu", { exact: true }).fill("password123");
  await page
    .getByLabel("Nhập lại mật khẩu", { exact: true })
    .fill("password123");
  await page.getByRole("button", { name: "Đăng ký", exact: true }).click();
  await expect(page.getByRole("status")).toHaveText("Kiểm tra email xác nhận.");
  expect(payload.full_name).toBe("Nguyễn Văn A");
  expect(payload.confirm_password).toBe(payload.password);
});
test("recovery callback removes credentials from URL and opens password form", async ({
  page,
}) => {
  await setup(page);
  await page.route("**/api/auth/callback", (route) =>
    route.fulfill({
      json: {
        access_token: "recovery-access",
        refresh_token: "recovery-refresh",
        user,
      },
    }),
  );
  await page.route("**/api/auth/password", (route) =>
    route.fulfill({
      json: { access_token: "new-access", refresh_token: "new-refresh" },
    }),
  );
  await page.goto(
    "/auth/callback#access_token=recovery-access&refresh_token=recovery-refresh&type=recovery",
  );
  await expect(page).toHaveURL("/password");
  expect(page.url()).not.toContain("recovery-access");
  await page.getByLabel("Mật khẩu mới").fill("newpassword123");
  await page.getByLabel("Nhập lại mật khẩu").fill("newpassword123");
  await page.getByRole("button", { name: "Lưu mật khẩu" }).click();
  await expect(page).toHaveURL("/profile");
});
test("administrator can filter history and download CSV", async ({ page }) => {
  await setup(page, "admin");
  let query;
  await page.route("**/api/safety**", (route) => {
    const url = new URL(route.request().url());
    if (url.pathname.endsWith("/export"))
      return route.fulfill({
        contentType: "text/csv",
        body: "message\r\nGas alarm",
      });
    query = url.searchParams;
    return route.fulfill({
      json: {
        data: [
          {
            id: 1,
            created_at: "2026-12-16T12:00:00Z",
            slot_id: "A01",
            severity: "CRITICAL",
            event_type: "GAS",
            message: "Gas alarm",
          },
        ],
        total: 1,
        limit: 25,
        offset: 0,
      },
    });
  });
  await login(page);
  await page.getByRole("link", { name: "Cảnh báo", exact: true }).click();
  await page.getByLabel("Từ khóa", { exact: true }).fill("(gas)");
  await page
    .getByRole("combobox", { name: "Ô đỗ", exact: true })
    .selectOption("A01");
  await page.getByRole("button", { name: "Tìm kiếm", exact: true }).click();
  await expect.poll(() => query?.get("q")).toBe("(gas)");
  expect(query.get("slotId")).toBe("A01");
  const download = page.waitForEvent("download");
  await page
    .getByRole("button", { name: "Xuất CSV (tối đa 1.000 dòng)" })
    .click();
  expect((await download).suggestedFilename()).toBe("sepcs-safety.csv");
});
test("alerts can be marked read and map renders the four bays", async ({
  page,
}) => {
  await setup(page);
  let read = false;
  await page.route("**/api/alerts", (route) =>
    route.fulfill({
      json: {
        data: [
          {
            id: "1",
            created_at: "2026-12-16T12:00:00Z",
            slot_id: "A01",
            severity: "WARN",
            message: "Kiểm tra nhiệt độ",
            read_at: read ? "2026-12-16T12:01:00Z" : null,
          },
        ],
      },
    }),
  );
  await page.route("**/api/alerts/read", (route) => {
    read = true;
    return route.fulfill({ json: { ok: true } });
  });
  await login(page);
  await page.getByRole("link", { name: "Thông báo", exact: true }).click();
  await page.getByRole("button", { name: "Đánh dấu đã đọc" }).click();
  await expect(
    page.getByRole("button", { name: "Đánh dấu đã đọc" }),
  ).toHaveCount(0);
  await page.getByRole("link", { name: "Sơ đồ ô đỗ" }).click();
  await expect(page.getByRole("img", { name: "Sơ đồ bốn ô đỗ" })).toBeVisible();
});

test("administrator can change a user role", async ({ page }) => {
  await setup(page, "admin");
  let role = "user",
    submitted;
  const id = "22222222-2222-4222-8222-222222222222";
  await page.route("**/api/users?*", (route) =>
    route.fulfill({
      json: {
        data: [
          { id, email: "other@example.test", full_name: "Other User", role },
        ],
      },
    }),
  );
  await page.route("**/api/users/role", (route) => {
    submitted = route.request().postDataJSON();
    role = submitted.role;
    return route.fulfill({ json: { ok: true } });
  });
  await login(page);
  await page.getByRole("link", { name: "Tài khoản", exact: true }).click();
  await page
    .getByRole("button", { name: "Cấp quyền quản trị", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Chuyển thành người dùng", exact: true }),
  ).toBeVisible();
  expect(submitted).toEqual({ userId: id, role: "admin" });
});
test("administrator can record a command review without sending a new command", async ({
  page,
}) => {
  await setup(page, "admin");
  let state = "UNKNOWN",
    submitted;
  const id = "33333333-3333-4333-8333-333333333333";
  await page.route("**/api/commands", (route) =>
    route.fulfill({
      json: {
        data: [
          {
            id,
            created_at: "2026-12-16T12:00:00Z",
            payload: { slotId: "A01", pillarState: "STOP" },
            dispatch_state: state,
          },
        ],
      },
    }),
  );
  await page.route("**/api/commands/review", (route) => {
    submitted = route.request().postDataJSON();
    state = "REVIEWED";
    return route.fulfill({ json: { data: { id, dispatch_state: state } } });
  });
  await login(page);
  await page.getByRole("link", { name: "Đối chiếu lệnh", exact: true }).click();
  await page.getByLabel("Ghi chú đối chiếu").fill("Đã kiểm tra tại ô đỗ");
  await page.getByRole("button", { name: "Đối chiếu và đóng lệnh" }).click();
  await expect(
    page.getByRole("button", { name: "Đối chiếu và đóng lệnh" }),
  ).toHaveCount(0);
  expect(submitted.commandId).toBe(id);
  expect(submitted.expected).toBe("UNKNOWN");
});
