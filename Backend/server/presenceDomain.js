// Hàm thuần: trạng thái "lần cuối mở app" của học sinh, dùng cho trang giáo viên.
export const DEFAULT_INACTIVE_DAYS = 3;
export const LAST_SEEN_THROTTLE_MS = 5 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

export function inactiveThresholdDays(raw = process.env.INACTIVE_DAYS) {
  const value = Number(raw);
  return Number.isInteger(value) && value >= 1 && value <= 60 ? value : DEFAULT_INACTIVE_DAYS;
}

/** Có cần ghi last_seen_at mới không (giới hạn tần suất để không ghi DB ở mỗi request). */
export function shouldTouchLastSeen(lastSeen, now = Date.now()) {
  if (!lastSeen) return true;
  const time = new Date(lastSeen).getTime();
  return Number.isNaN(time) || now - time >= LAST_SEEN_THROTTLE_MS;
}

/**
 * Trả về { status, inactiveDays }.
 * status: "never" (chưa từng mở bản có theo dõi) | "active" | "inactive" (quá thresholdDays ngày không mở app).
 */
export function presenceStatus(lastSeen, now = Date.now(), thresholdDays = DEFAULT_INACTIVE_DAYS) {
  if (!lastSeen) return { status: "never", inactiveDays: null };
  const time = new Date(lastSeen).getTime();
  if (Number.isNaN(time)) return { status: "never", inactiveDays: null };
  const days = Math.max(0, Math.floor((now - time) / DAY_MS));
  return { status: days >= thresholdDays ? "inactive" : "active", inactiveDays: days };
}
