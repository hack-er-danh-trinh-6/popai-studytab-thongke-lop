import test from "node:test";
import assert from "node:assert/strict";
import {
  LINK_CODE_ALPHABET, LINK_CODE_LENGTH, buildDailySeries, dateRange, formatLinkCode,
  generateLinkCode, normalizeLinkCode, planDailyLimit, summarizeChild
} from "./parentDomain.js";

test("generateLinkCode sinh đúng độ dài và chỉ dùng ký tự cho phép", () => {
  for (let i = 0; i < 50; i += 1) {
    const code = generateLinkCode();
    assert.equal(code.length, LINK_CODE_LENGTH);
    for (const ch of code) assert.ok(LINK_CODE_ALPHABET.includes(ch));
  }
  assert.equal(generateLinkCode(() => 0), "AAAAAAAA");
});

test("normalizeLinkCode chấp nhận chữ thường, khoảng trắng, dấu gạch; từ chối mã sai", () => {
  assert.equal(normalizeLinkCode("abcd-efgh"), "ABCDEFGH");
  assert.equal(normalizeLinkCode(" ab cd 23 45 "), "ABCD2345");
  assert.equal(normalizeLinkCode("ABCDEFG"), null);
  assert.equal(normalizeLinkCode("ABCDEFG0"), null); // 0 không có trong bảng ký tự
  assert.equal(normalizeLinkCode("ABCDEFGHI"), null);
  assert.equal(normalizeLinkCode(12345678), null);
  assert.equal(normalizeLinkCode(null), null);
  assert.equal(formatLinkCode("ABCD2345"), "ABCD-2345");
});

test("dateRange trả các ngày tăng dần kết thúc ở endDate, qua tháng/năm", () => {
  assert.deepEqual(dateRange("2026-12-06", 3), ["2026-12-04", "2026-12-05", "2026-12-06"]);
  assert.deepEqual(dateRange("2027-01-02", 4), ["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
});

test("planDailyLimit đọc giới hạn hợp lệ, còn lại null", () => {
  assert.equal(planDailyLimit({ dailyShortVideoLimitMinutes: 60 }), 60);
  assert.equal(planDailyLimit({ dailyShortVideoLimitMinutes: "60" }), null);
  assert.equal(planDailyLimit({ dailyShortVideoLimitMinutes: 5000 }), null);
  assert.equal(planDailyLimit(null), null);
});

test("buildDailySeries + summarizeChild tổng hợp đúng và đếm ngày vượt giới hạn", () => {
  const daily = buildDailySeries({
    endDate: "2026-12-06",
    days: 3,
    focusRows: [{ date: "2026-12-05", focusMinutes: 50, completedSessions: 2, interruptions: 1 }],
    usageRows: [
      { date: "2026-12-05", tiktok: 40, youtube: 30 },
      { date: "2026-12-06", tiktok: 10, youtube: 5 }
    ]
  });
  assert.equal(daily.length, 3);
  assert.equal(daily[0].hasUsageReport, false);
  const summary = summarizeChild(daily, 60);
  assert.equal(summary.focusMinutes, 50);
  assert.equal(summary.activeDays, 1);
  assert.equal(summary.videoMinutes, 85);
  assert.equal(summary.reportedUsageDays, 2);
  assert.equal(summary.avgVideoPerReportedDay, 42.5);
  assert.equal(summary.daysOverLimit, 1);
  assert.equal(summarizeChild(daily, null).daysOverLimit, null);
  assert.equal(summarizeChild(buildDailySeries({ endDate: "2026-12-06", days: 2, focusRows: [], usageRows: [] }), 60).avgVideoPerReportedDay, null);
});
