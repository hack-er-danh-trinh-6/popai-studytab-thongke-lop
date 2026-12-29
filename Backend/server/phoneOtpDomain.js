import { createHash, randomInt, timingSafeEqual } from "node:crypto";

export const OTP_TTL_MS = 5 * 60 * 1000;
export const OTP_RESEND_COOLDOWN_MS = 60 * 1000;
export const OTP_DAILY_LIMIT = 10;
export const OTP_MAX_ATTEMPTS = 5;

/**
 * Chuẩn hoá số điện thoại Việt Nam về dạng 84xxxxxxxxx (11 chữ số).
 * Chấp nhận 0xxxxxxxxx, 84xxxxxxxxx, +84xxxxxxxxx, có khoảng trắng/gạch/dấu chấm.
 * Trả về null nếu không hợp lệ.
 */
export function normalizePhone(raw) {
  if (typeof raw !== "string" && typeof raw !== "number") return null;
  let digits = String(raw).trim().replace(/[\s.\-()]/g, "");
  if (digits.startsWith("+")) digits = digits.slice(1);
  if (/^0[35789]\d{8}$/.test(digits)) digits = `84${digits.slice(1)}`;
  if (!/^84[35789]\d{8}$/.test(digits)) return null;
  return digits;
}

/** Tìm số điện thoại trong nội dung tin nhắn Zalo (ví dụ "/start 0912345678"). */
export function extractPhone(text) {
  if (typeof text !== "string") return null;
  const matches = text.match(/(?:\+?84|0)[\s.\-]?[35789](?:[\s.\-]?\d){8}/g);
  if (!matches) return null;
  for (const candidate of matches) {
    const phone = normalizePhone(candidate);
    if (phone) return phone;
  }
  return null;
}

export function maskPhone(phone) {
  if (!phone || phone.length < 4) return "****";
  return `${phone.slice(0, 4)}***${phone.slice(-3)}`;
}

export function generateOtp(rand = randomInt) {
  return String(rand(0, 1_000_000)).padStart(6, "0");
}

export function otpCodePattern(code) {
  return typeof code === "string" && /^\d{6}$/.test(code.trim());
}

export function hashOtp(phone, code, pepper = "") {
  return createHash("sha256").update(`${phone}:${code}:${pepper}`, "utf8").digest("hex");
}

export function verifyOtpHash(phone, code, expectedHash, pepper = "") {
  if (typeof expectedHash !== "string" || expectedHash.length !== 64) return false;
  const actual = Buffer.from(hashOtp(phone, String(code).trim(), pepper), "hex");
  const expected = Buffer.from(expectedHash, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

/** Xử lý payload webhook Zalo Bot: trả về { phone, chatId } hoặc { action: "prompt" } / null. */
export function parseZaloWebhook(payload) {
  if (!payload || typeof payload !== "object") return null;
  if (payload.event_name !== "message.text.received") return null;
  const message = payload.message;
  const text = typeof message?.text === "string" ? message.text : "";
  const chatId = message?.chat?.id ?? message?.from?.id ?? null;
  if (!chatId) return null;
  const phone = extractPhone(text);
  if (phone) return { phone, chatId: String(chatId) };
  return { action: "prompt", chatId: String(chatId) };
}
