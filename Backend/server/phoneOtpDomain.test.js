import test from "node:test";
import assert from "node:assert/strict";
import {
  LINK_CODE_ALPHABET, LINK_CODE_LENGTH, generateLinkCode, generateOtp, hashOtp, maskPhone,
  normalizeLinkCode, normalizePhone, otpCodePattern, parseZaloWebhook, verifyOtpHash
} from "./phoneOtpDomain.js";

test("normalizePhone chuẩn hoá số Việt Nam về 84xxxxxxxxx", () => {
  assert.equal(normalizePhone("0912345678"), "84912345678");
  assert.equal(normalizePhone("+84 912 345 678"), "84912345678");
  assert.equal(normalizePhone("84-912-345-678"), "84912345678");
  assert.equal(normalizePhone("0351234567"), "84351234567");
  assert.equal(normalizePhone("0112345678"), null);
  assert.equal(normalizePhone("091234567"), null);
  assert.equal(normalizePhone("abc"), null);
  assert.equal(normalizePhone(null), null);
});

test("generateLinkCode/normalizeLinkCode sinh và kiểm tra mã liên kết", () => {
  const code = generateLinkCode();
  assert.equal(code.length, LINK_CODE_LENGTH);
  for (const ch of code) assert.ok(LINK_CODE_ALPHABET.includes(ch));
  assert.equal(generateLinkCode(() => 0), "AAAAAAAA");
  assert.equal(normalizeLinkCode(" abcd-2345 "), "ABCD2345");
  assert.equal(normalizeLinkCode("ABCD"), null);
  assert.equal(normalizeLinkCode("ABCI2345"), null);
  assert.equal(normalizeLinkCode(12345678), null);
});

test("generateOtp luôn đủ 6 chữ số và otpCodePattern kiểm tra đúng", () => {
  assert.equal(generateOtp(() => 7), "000007");
  assert.equal(generateOtp(() => 999999), "999999");
  assert.match(generateOtp(), /^\d{6}$/);
  assert.equal(otpCodePattern("123456"), true);
  assert.equal(otpCodePattern("12345"), false);
  assert.equal(otpCodePattern(123456), false);
});

test("hashOtp/verifyOtpHash khớp và từ chối mã sai hoặc pepper khác", () => {
  const hash = hashOtp("84912345678", "123456", "pepper");
  assert.equal(verifyOtpHash("84912345678", "123456", hash, "pepper"), true);
  assert.equal(verifyOtpHash("84912345678", "123457", hash, "pepper"), false);
  assert.equal(verifyOtpHash("84912345678", "123456", hash, "other"), false);
  assert.equal(verifyOtpHash("84912345678", "123456", "short", "pepper"), false);
});

test("maskPhone che giấu phần giữa", () => {
  assert.equal(maskPhone("84912345678"), "8491***678");
  assert.equal(maskPhone(""), "****");
});

test("parseZaloWebhook đọc lệnh /lienket <mã> và bỏ qua sự kiện khác", () => {
  const base = {
    event_name: "message.text.received",
    message: { text: "/lienket abcd-2345", chat: { id: "abc123" } }
  };
  assert.deepEqual(parseZaloWebhook(base), { action: "link", code: "ABCD2345", chatId: "abc123" });
  assert.deepEqual(parseZaloWebhook({ ...base, message: { ...base.message, text: "link ABCD2345" } }), {
    action: "link", code: "ABCD2345", chatId: "abc123"
  });
  assert.deepEqual(parseZaloWebhook({ ...base, message: { ...base.message, text: "0912345678" } }), {
    action: "prompt", chatId: "abc123"
  });
  assert.equal(parseZaloWebhook({ ...base, event_name: "message.unsupported.received" }), null);
  assert.equal(parseZaloWebhook(null), null);
});
