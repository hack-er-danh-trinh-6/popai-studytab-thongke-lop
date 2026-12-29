import { createHash, randomInt, timingSafeEqual } from "node:crypto";

export const OTP_TTL_MS = 5 * 60 * 1000;
export const OTP_RESEND_COOLDOWN_MS = 60 * 1000;
export const OTP_DAILY_LIMIT = 10;
export const OTP_MAX_ATTEMPTS = 5;
export const LINK_CODE_TTL_MS = 10 * 60 * 1000;
export const LINK_CODE_LENGTH = 8;
export const LINK_CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const LINK_CODE_SET = new Set(LINK_CODE_ALPHABET);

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

export function generateLinkCode(rand = randomInt) {
  let out = "";
  for (let i = 0; i < LINK_CODE_LENGTH; i += 1) {
    out += LINK_CODE_ALPHABET[rand(0, LINK_CODE_ALPHABET.length)];
  }
  return out;
}

/** Chuẩn hoá mã liên kết do học sinh nhập (chữ thường/khoảng trắng/gạch). */
export function normalizeLinkCode(raw) {
  if (typeof raw !== "string") return null;
  const code = raw.trim().toUpperCase().replace(/[\s-]/g, "");
  if (code.length !== LINK_CODE_LENGTH) return null;
  for (const ch of code) if (!LINK_CODE_SET.has(ch)) return null;
  return code;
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

/**
 * Xử lý payload webhook Zalo Bot. Học sinh phải nhắn "/lienket <mã>" (mã lấy trong app)
 * để webhook biết chat_id Zalo thuộc tài khoản nào.
 */
export function parseZaloWebhook(payload) {
  if (!payload || typeof payload !== "object") return null;
  if (payload.event_name !== "message.text.received") return null;
  const message = payload.message;
  const text = typeof message?.text === "string" ? message.text : "";
  const chatId = message?.chat?.id ?? message?.from?.id ?? null;
  if (!chatId) return null;
  const match = /(?:^|\s)\/?(?:lienket|link)\s+([A-Za-z0-9-]+)/i.exec(text);
  if (match) {
    const code = normalizeLinkCode(match[1]);
    if (code) return { action: "link", code, chatId: String(chatId) };
  }
  return { action: "prompt", chatId: String(chatId) };
}
