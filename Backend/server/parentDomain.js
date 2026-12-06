// Hàm thuần cho trang phụ huynh: mã liên kết và tổng hợp số liệu của con.
import { randomInt } from "node:crypto";

// Bỏ các ký tự dễ nhầm (0/O, 1/I/L).
export const LINK_CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const LINK_CODE_LENGTH = 8;
export const LINK_CODE_TTL_MS = 10 * 60 * 1000;
export const MAX_PARENTS_PER_STUDENT = 5;
export const MAX_CHILDREN_PER_PARENT = 10;

export function generateLinkCode(pick = randomInt) {
  let code = "";
  for (let i = 0; i < LINK_CODE_LENGTH; i += 1) code += LINK_CODE_ALPHABET[pick(LINK_CODE_ALPHABET.length)];
  return code;
}

/** Chuẩn hóa mã người dùng nhập (bỏ khoảng trắng, dấu gạch, đổi chữ hoa). Trả null nếu không hợp lệ. */
export function normalizeLinkCode(raw) {
  if (typeof raw !== "string" || raw.length > 32) return null;
  const code = raw.replace(/[\s-]/g, "").toUpperCase();
  if (code.length !== LINK_CODE_LENGTH) return null;
  for (const ch of code) if (!LINK_CODE_ALPHABET.includes(ch)) return null;
  return code;
}

export const formatLinkCode = (code) => `${code.slice(0, 4)}-${code.slice(4)}`;

const addDays = (dateStr, delta) => {
  const d = new Date(`${dateStr}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + delta);
  return d.toISOString().slice(0, 10);
};

/** Danh sách `days` ngày YYYY-MM-DD tăng dần, kết thúc ở endDate. */
export function dateRange(endDate, days) {
  return Array.from({ length: days }, (_, i) => addDays(endDate, i - (days - 1)));
}

/** Giới hạn phút video ngắn/ngày trong kế hoạch cá nhân, hoặc null nếu chưa đặt. */
export function planDailyLimit(plan) {
  const value = plan && typeof plan === "object" ? plan.dailyShortVideoLimitMinutes : undefined;
  return Number.isInteger(value) && value >= 0 && value <= 1440 ? value : null;
}

/** Ghép số liệu tập trung và TikTok/YouTube theo từng ngày, ngày thiếu dữ liệu là 0. */
export function buildDailySeries({ focusRows, usageRows, endDate, days }) {
  const focus = new Map(focusRows.map((r) => [r.date, r]));
  const usage = new Map(usageRows.map((r) => [r.date, r]));
  return dateRange(endDate, days).map((date) => ({
    date,
    focusMinutes: focus.get(date)?.focusMinutes ?? 0,
    completedSessions: focus.get(date)?.completedSessions ?? 0,
    interruptions: focus.get(date)?.interruptions ?? 0,
    tiktok: usage.get(date)?.tiktok ?? 0,
    youtube: usage.get(date)?.youtube ?? 0,
    hasUsageReport: usage.has(date)
  }));
}

const round1 = (n) => Math.round(n * 10) / 10;

export function summarizeChild(daily, limit) {
  const sum = (key) => daily.reduce((total, d) => total + d[key], 0);
  const reported = daily.filter((d) => d.hasUsageReport);
  const videoMinutes = sum("tiktok") + sum("youtube");
  return {
    focusMinutes: sum("focusMinutes"),
    completedSessions: sum("completedSessions"),
    interruptions: sum("interruptions"),
    activeDays: daily.filter((d) => d.focusMinutes > 0 || d.completedSessions > 0).length,
    videoMinutes,
    reportedUsageDays: reported.length,
    avgVideoPerReportedDay: reported.length > 0 ? round1(videoMinutes / reported.length) : null,
    daysOverLimit: limit === null ? null : reported.filter((d) => d.tiktok + d.youtube > limit).length
  };
}
