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
async function setup(page) {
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
    else if (path === "/api/profile") body = { profile };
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
