export const base = import.meta.env.VITE_API_URL || "";
let session = null;
let refreshing = null;
const listeners = new Set();
export function getSession() {
  return session;
}
export function subscribeSession(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
export function setSession(value) {
  session = value;
  for (const listener of listeners) listener();
}
async function request(path, body, method, responseType) {
  const response = await fetch(base + "/api" + path, {
    method: method || (body === undefined ? "GET" : "POST"),
    headers: {
      "Content-Type": "application/json",
      ...(session?.access_token
        ? { Authorization: "Bearer " + session.access_token }
        : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (response.ok && responseType === "blob") return response.blob();
  let data;
  try {
    data = await response.json();
  } catch {
    throw Error("Máy chủ trả về dữ liệu không hợp lệ");
  }
  if (!response.ok)
    throw Object.assign(
      new Error(
        Array.isArray(data.details) && data.details.length
          ? data.details.map((d) => d.message).join(" · ")
          : data.error || "Yêu cầu thất bại",
      ),
      {
        status: response.status,
      },
    );
  return data;
}
export async function api(path, body, options = {}) {
  const attemptedToken = session?.access_token;
  try {
    return await request(path, body, options.method, options.responseType);
  } catch (error) {
    if (
      error.status !== 401 ||
      !session?.refresh_token ||
      path.startsWith("/auth/")
    )
      throw error;
    if (session.access_token !== attemptedToken)
      return request(path, body, options.method, options.responseType);
    if (!refreshing) {
      const original = session;
      refreshing = request("/auth/refresh", {
        refresh_token: session.refresh_token,
      })
        .then((tokens) => {
          if (session?.access_token === original.access_token)
            setSession({ ...session, ...tokens });
        })
        .catch((err) => {
          if (session?.access_token === original.access_token) setSession(null);
          throw err;
        })
        .finally(() => {
          refreshing = null;
        });
    }
    await refreshing;
    return request(path, body, options.method, options.responseType);
  }
}

export async function downloadCsv(path, filename) {
  const blob = await api(path, undefined, { responseType: "blob" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
