import test from "node:test";
import assert from "node:assert/strict";
import { inactiveThresholdDays, presenceStatus, shouldTouchLastSeen } from "./presenceDomain.js";

const NOW = Date.parse("2026-12-06T10:00:00Z");
const daysAgo = (d) => new Date(NOW - d * 24 * 60 * 60 * 1000).toISOString();

test("presenceStatus: chưa có last_seen => never", () => {
  assert.deepEqual(presenceStatus(null, NOW), { status: "never", inactiveDays: null });
});

test("presenceStatus: dưới ngưỡng => active, đủ ngưỡng => inactive", () => {
  assert.deepEqual(presenceStatus(daysAgo(1), NOW, 3), { status: "active", inactiveDays: 1 });
  assert.deepEqual(presenceStatus(daysAgo(3), NOW, 3), { status: "inactive", inactiveDays: 3 });
  assert.deepEqual(presenceStatus(daysAgo(10), NOW, 3), { status: "inactive", inactiveDays: 10 });
});

test("shouldTouchLastSeen giới hạn tần suất ghi 5 phút", () => {
  assert.equal(shouldTouchLastSeen(null, NOW), true);
  assert.equal(shouldTouchLastSeen(new Date(NOW - 60 * 1000), NOW), false);
  assert.equal(shouldTouchLastSeen(new Date(NOW - 6 * 60 * 1000), NOW), true);
});

test("inactiveThresholdDays dùng mặc định khi cấu hình sai", () => {
  assert.equal(inactiveThresholdDays(undefined), 3);
  assert.equal(inactiveThresholdDays("abc"), 3);
  assert.equal(inactiveThresholdDays("0"), 3);
  assert.equal(inactiveThresholdDays("7"), 7);
});
