"use strict";

const API = "/api/parent/v1";
const TIME_ZONE = (() => {
  try { return Intl.DateTimeFormat().resolvedOptions().timeZone || "Asia/Ho_Chi_Minh"; } catch { return "Asia/Ho_Chi_Minh"; }
})();

const store = {
  get(key) { try { return sessionStorage.getItem(key); } catch { return null; } },
  set(key, value) { try { sessionStorage.setItem(key, value); } catch { /* bỏ qua */ } },
  remove(key) { try { sessionStorage.removeItem(key); } catch { /* bỏ qua */ } }
};

const state = {
  token: store.get("pop_parent_token"),
  user: null,
  authMode: "login",
  children: [],
  inactiveThresholdDays: 3,
  studentId: store.get("pop_parent_child"),
  days: 7,
  summary: null,
  showLink: false
};

// ---------- tiện ích DOM (chỉ dùng textContent để tránh XSS) ----------
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === "style") el.style.cssText = value; // CSP chặn style nội tuyến, CSSOM thì được phép
    else if (key === "class") el.className = value;
    else if (key === "text") el.textContent = value;
    else if (key.startsWith("on") && typeof value === "function") el.addEventListener(key.slice(2), value);
    else if (key === "value") el.value = value;
    else if (key === "disabled" || key === "selected") el[key] = Boolean(value);
    else el.setAttribute(key, value === true ? "" : String(value));
  }
  for (const child of children.flat()) {
    if (child === undefined || child === null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}
const root = document.getElementById("app");
const mount = (...nodes) => root.replaceChildren(...nodes);

let toastTimer;
function toast(message, bad = false) {
  const el = document.getElementById("toast");
  el.textContent = message;
  el.className = `toast show${bad ? " bad" : ""}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = "toast"; }, 3500);
}

const fmtDate = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
const fmtDateTime = (iso) => iso ? new Date(iso).toLocaleString("vi-VN", { dateStyle: "short", timeStyle: "short" }) : "—";
function fmtMinutes(min) {
  if (min < 60) return `${min} phút`;
  const hours = Math.floor(min / 60);
  const rest = min % 60;
  return rest ? `${hours} giờ ${rest} phút` : `${hours} giờ`;
}
function timeAgo(iso) {
  if (!iso) return "Chưa có";
  const minutes = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 60000));
  if (minutes < 2) return "Vừa xong";
  if (minutes < 60) return `${minutes} phút trước`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} giờ trước`;
  return `${Math.round(hours / 24)} ngày trước`;
}

// ---------- gọi API ----------
async function api(method, path, body) {
  const response = await fetch(API + path, {
    method,
    headers: { "Content-Type": "application/json", ...(state.token ? { Authorization: `Bearer ${state.token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined
  });
  let data = null;
  if (response.status !== 204) { try { data = await response.json(); } catch { data = null; } }
  if (response.status === 401 && state.token && !path.startsWith("/auth/login") && !path.startsWith("/auth/register")) {
    signOut(false);
    throw new Error("Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.");
  }
  if (!response.ok) throw new Error(data?.message || "Có lỗi xảy ra. Vui lòng thử lại.");
  return data;
}

function signOut(callApi = true) {
  if (callApi && state.token) api("POST", "/auth/logout").catch(() => {});
  state.token = null; state.user = null; state.children = []; state.summary = null; state.studentId = null;
  store.remove("pop_parent_token"); store.remove("pop_parent_child");
  render();
}

// ---------- màn hình đăng nhập / đăng ký ----------
function renderAuth(error = "") {
  const register = state.authMode === "register";
  const email = h("input", { type: "email", autocomplete: "email", maxlength: 254 });
  const password = h("input", { type: "password", autocomplete: register ? "new-password" : "current-password", maxlength: 128 });
  const fullName = register ? h("input", { type: "text", autocomplete: "name", maxlength: 100 }) : null;
  const errorBox = h("div", { class: "error", hidden: !error, text: error });
  const submit = h("button", { class: "full", type: "button", text: register ? "Tạo tài khoản" : "Đăng nhập" });
  const go = async () => {
    submit.disabled = true;
    try {
      const body = { email: email.value, password: password.value, ...(register ? { fullName: fullName.value } : {}) };
      const data = await api("POST", register ? "/auth/register" : "/auth/login", body);
      state.token = data.accessToken; state.user = data.user;
      store.set("pop_parent_token", data.accessToken);
      await loadChildren();
      render();
    } catch (e) {
      errorBox.hidden = false; errorBox.textContent = e.message; submit.disabled = false;
    }
  };
  submit.addEventListener("click", go);
  [email, password, fullName].forEach((input) => input?.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); }));
  const tab = (mode, label) => h("button", {
    type: "button", class: state.authMode === mode ? "" : "secondary", text: label,
    onclick: () => { state.authMode = mode; renderAuth(); }
  });
  mount(h("div", { class: "center-wrap" }, h("div", { class: "card auth-card" },
    h("div", { class: "brand" }, h("div", { class: "logo", text: "👨‍👩‍👧" }), h("h1", { text: "POP AI · Phụ huynh" }),
      h("p", { class: "muted", text: "Xem số liệu học tập tổng hợp của con." })),
    h("div", { class: "tabs-auth" }, tab("login", "Đăng nhập"), tab("register", "Đăng ký")),
    register ? [h("label", { text: "Họ và tên" }), fullName] : null,
    h("label", { text: "Email" }), email,
    h("label", { text: register ? "Mật khẩu (từ 8 ký tự)" : "Mật khẩu" }), password,
    errorBox, submit,
    register ? h("p", { class: "hint", text: "Sau khi đăng ký, bạn cần mã liên kết do con tạo trong app POP AI để xem số liệu." }) : null
  )));
}

// ---------- liên kết với con ----------
function linkCard(first) {
  const input = h("input", { class: "code-input", type: "text", placeholder: "ABCD-2345", maxlength: 12, autocomplete: "off" });
  const errorBox = h("div", { class: "error", hidden: true });
  const button = h("button", { class: "full", type: "button", text: "Liên kết" });
  const go = async () => {
    button.disabled = true; errorBox.hidden = true;
    try {
      const data = await api("POST", "/links", { code: input.value });
      toast(`Đã liên kết với ${data.child.fullName}.`);
      state.studentId = data.child.studentId; store.set("pop_parent_child", state.studentId);
      state.showLink = false;
      await loadChildren();
      await loadSummary();
      render();
    } catch (e) {
      errorBox.hidden = false; errorBox.textContent = e.message; button.disabled = false;
    }
  };
  button.addEventListener("click", go);
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
  return h("div", { class: "card" },
    h("h2", { text: first ? "Liên kết với con" : "Liên kết thêm học sinh" }),
    h("ol", { class: "muted", style: "padding-left:1.2rem; margin:.25rem 0 .75rem" },
      h("li", { text: "Con mở app POP AI và chọn tạo mã liên kết phụ huynh." }),
      h("li", { text: "Nhập mã 8 ký tự hiện trên màn hình của con (có hiệu lực 10 phút)." })),
    input, errorBox, button,
    h("p", { class: "muted small", text: "Con có thể hủy liên kết bất cứ lúc nào trong app." }));
}

// ---------- biểu đồ ----------
function barChart(daily, valueOf, { alt = false, limit = null } = {}) {
  const max = Math.max(1, ...daily.map(valueOf), limit || 0);
  return h("div", { class: "bars tall" }, daily.map((d) => {
    const value = valueOf(d);
    return h("div", { class: "bar-col", title: `${fmtDate(d.date)}: ${fmtMinutes(value)}` },
      h("span", { text: value > 0 ? String(value) : "" }),
      h("div", { class: `bar${alt ? " alt" : ""}${limit !== null && value > limit ? " over" : ""}`, style: `height:${(value / max) * 100}%` }),
      h("span", { text: fmtDate(d.date) }));
  }));
}
function videoChart(daily, limit) {
  const max = Math.max(1, ...daily.map((d) => d.tiktok + d.youtube), limit || 0);
  return h("div", { class: "bars tall" }, daily.map((d) => {
    const total = d.tiktok + d.youtube;
    return h("div", { class: "bar-col", title: `${fmtDate(d.date)}: TikTok ${d.tiktok} phút, YouTube ${d.youtube} phút` },
      h("span", { text: total > 0 ? String(total) : (d.hasUsageReport ? "0" : "–") }),
      h("div", { class: "stack", style: `height:${(total / max) * 100}%` },
        h("div", { class: `bar alt${limit !== null && total > limit ? " over" : ""}`, style: `height:${total ? (d.tiktok / total) * 100 : 0}%; border-radius:6px 6px 0 0` }),
        h("div", { class: "bar", style: `height:${total ? (d.youtube / total) * 100 : 0}%; border-radius:0; min-height:0` })),
      h("span", { text: fmtDate(d.date) }));
  }));
}

// ---------- trang chính ----------
function presenceBanner(summary) {
  const p = summary.presence;
  if (p.status === "inactive") {
    return h("div", { class: "alert danger", text: `Con chưa mở app POP AI ${p.inactiveDays} ngày (từ ${fmtDateTime(p.lastSeenAt)}). Có thể con đã gỡ app hoặc tắt thông báo, bạn nên hỏi thăm con.` });
  }
  if (p.status === "never") return h("div", { class: "alert", text: "Chưa ghi nhận lần mở app nào của con gần đây." });
  return h("div", { class: "alert ok", text: `Con mở app lần cuối: ${timeAgo(p.lastSeenAt)}.` });
}

function stat(num, label) {
  return h("div", { class: "stat" }, h("div", { class: "num", text: num }), h("div", { class: "muted small", text: label }));
}

const displayPhone = (phone) => (phone && phone.startsWith("84") ? `0${phone.slice(2)}` : phone || "");

function renderSummary(summary) {
  const t = summary.totals;
  const limit = summary.dailyVideoLimitMinutes;
  const videoNote = t.reportedUsageDays === 0
    ? "Chưa có dữ liệu TikTok/YouTube từ máy của con trong kỳ này."
    : `Trung bình ${t.avgVideoPerReportedDay} phút/ngày trong ${t.reportedUsageDays} ngày có dữ liệu` +
      (limit !== null ? `; giới hạn con tự đặt là ${limit} phút/ngày, vượt ${t.daysOverLimit} ngày.` : ".");
  const phone = summary.student?.phoneNumber;
  return h("div", { class: "container", style: "padding:0; margin-top:1rem" },
    presenceBanner(summary),
    h("div", { class: "card" }, h("h3", { text: "Liên hệ " + (summary.student?.fullName || "học sinh") }),
      phone
        ? h("p", { style: "margin:.2rem 0" }, "Số điện thoại: ", h("strong", { text: displayPhone(phone) }), " ",
            h("a", { href: `tel:+${phone}`, class: "call-link", text: "📞 Gọi điện" }))
        : h("p", { class: "muted small", text: "Học sinh chưa xác thực số điện thoại." })),
    h("div", { class: "stats" },
      stat(fmtMinutes(t.focusMinutes), "Thời gian tập trung"),
      stat(String(t.completedSessions), "Phiên hoàn thành"),
      stat(`${t.activeDays}/${summary.days}`, "Ngày có học"),
      stat(String(t.interruptions), "Lần bị ngắt"),
      stat(fmtMinutes(t.videoMinutes), "TikTok + YouTube")),
    h("div", { class: "card" }, h("h3", { text: "Phút tập trung mỗi ngày" }), barChart(summary.daily, (d) => d.focusMinutes)),
    h("div", { class: "card" }, h("h3", { text: "TikTok và YouTube mỗi ngày (phút)" }), videoChart(summary.daily, limit),
      h("div", { class: "legend" }, h("span", {}, h("i", { style: "background:#e84393" }), "TikTok"), h("span", {}, h("i", { style: "background:var(--primary)" }), "YouTube"),
        limit !== null ? h("span", { text: "Viền đỏ: vượt giới hạn" }) : null),
      h("p", { class: "muted small", text: videoNote })),
    summary.classes.length ? h("div", { class: "card" }, h("h3", { text: "Lớp học" }),
      summary.classes.map((c) => h("p", { style: "margin:.2rem 0", text: `${c.name} · ${c.schoolName}` }))) : null,
    summary.notifications.length ? h("div", { class: "card" }, h("h3", { text: "Thông báo gần đây từ giáo viên" }),
      h("div", { class: "list" }, summary.notifications.map((n) => h("div", { class: "notif" },
        h("strong", { text: n.title }), h("span", { class: "muted small", text: `  ${fmtDateTime(n.createdAt)}` }), h("p", { text: n.body }))))) : null,
    h("p", { class: "muted small note", text: "Phụ huynh chỉ xem số liệu tổng hợp. Nhật ký, kết quả tự đánh giá và nội dung trò chuyện với AI của con không hiển thị ở đây." }),
    h("button", {
      class: "danger", type: "button", text: "Hủy liên kết với con",
      onclick: async () => {
        if (!window.confirm("Hủy liên kết? Bạn sẽ không xem được số liệu của con nữa cho đến khi liên kết lại bằng mã mới.")) return;
        try {
          await api("DELETE", `/children/${state.studentId}/link`);
          toast("Đã hủy liên kết.");
          state.studentId = null; state.summary = null; store.remove("pop_parent_child");
          await loadChildren(); await loadSummary(); render();
        } catch (e) { toast(e.message, true); }
      }
    }));
}

async function loadChildren() {
  const data = await api("GET", "/children");
  state.children = data.children;
  state.inactiveThresholdDays = data.inactiveThresholdDays;
  if (!state.children.some((c) => c.studentId === state.studentId)) {
    state.studentId = state.children[0]?.studentId || null;
    if (state.studentId) store.set("pop_parent_child", state.studentId); else store.remove("pop_parent_child");
  }
}

async function loadSummary() {
  state.summary = null;
  if (!state.studentId) return;
  state.summary = await api("GET", `/children/${state.studentId}/summary?days=${state.days}&timeZone=${encodeURIComponent(TIME_ZONE)}`);
}

function renderMain() {
  const topbar = h("div", { class: "topbar" },
    h("div", { class: "who" }, h("strong", { text: "POP AI · Phụ huynh" }), h("span", { class: "muted small", text: state.user?.fullName || "" })),
    h("button", { class: "ghost", type: "button", text: "Đăng xuất", onclick: () => signOut(true) }));
  const body = [];
  if (state.children.length === 0) {
    body.push(linkCard(true));
  } else {
    const childSelect = h("select", { "aria-label": "Chọn con" }, state.children.map((c) =>
      h("option", { value: c.studentId, selected: c.studentId === state.studentId, text: c.fullName })));
    childSelect.addEventListener("change", async () => {
      state.studentId = childSelect.value; store.set("pop_parent_child", state.studentId);
      try { await loadSummary(); } catch (e) { toast(e.message, true); }
      render();
    });
    const period = h("select", { id: "period", "aria-label": "Khoảng thời gian" },
      [7, 14, 30].map((d) => h("option", { value: d, selected: d === state.days, text: `${d} ngày gần nhất` })));
    period.addEventListener("change", async () => {
      state.days = Number(period.value);
      try { await loadSummary(); } catch (e) { toast(e.message, true); }
      render();
    });
    body.push(h("div", { class: "row" },
      h("div", { class: "grow" }, h("label", { text: "Con" }), childSelect),
      h("div", {}, h("label", { text: "Kỳ xem" }), period),
      h("button", { class: "secondary", type: "button", text: state.showLink ? "Đóng" : "Liên kết thêm", onclick: () => { state.showLink = !state.showLink; render(); } })));
    if (state.showLink) body.push(linkCard(false));
    if (state.summary) body.push(renderSummary(state.summary));
  }
  mount(topbar, h("div", { class: "container" }, body));
}

function render() {
  if (!state.token) renderAuth(); else renderMain();
}

(async function init() {
  if (state.token) {
    try {
      state.user = await api("GET", "/auth/me");
      await loadChildren();
      await loadSummary();
    } catch (e) {
      if (state.token) toast(e.message, true);
    }
  }
  render();
})();
