import { randomUUID } from "node:crypto";
import { Router } from "express";
import rateLimit from "express-rate-limit";
import bcrypt from "bcryptjs";
import { pool, query } from "../db.js";
import { normalizeEmail } from "../domain.js";
import { isUuid, parseDays, validateTimeZone } from "../classroomDomain.js";
import { createSession, hashToken, requireAuth, requireParent, toUserDto } from "../security.js";
import { inactiveThresholdDays, presenceStatus } from "../presenceDomain.js";
import {
  MAX_CHILDREN_PER_PARENT, buildDailySeries, normalizeLinkCode, planDailyLimit, summarizeChild
} from "../parentDomain.js";

const router = Router();
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const parentOnly = [requireAuth, requireParent];

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { message: "Quá nhiều lần thử. Vui lòng chờ rồi thử lại." }
});
// Giới hạn số lần thử mã theo từng tài khoản phụ huynh để không dò được mã của học sinh khác.
const linkLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req) => req.user.id,
  message: { message: "Nhập sai mã quá nhiều lần. Vui lòng chờ 15 phút rồi thử lại." }
});

router.post("/auth/register", authLimiter, async (req, res, next) => {
  try {
    const email = normalizeEmail(req.body?.email);
    const password = req.body?.password;
    const fullName = typeof req.body?.fullName === "string" ? req.body.fullName.trim() : "";
    if (!emailPattern.test(email) || email.length > 254) return res.status(400).json({ message: "Email không hợp lệ." });
    if (typeof password !== "string" || password.length < 8 || password.length > 128) {
      return res.status(400).json({ message: "Mật khẩu phải có từ 8 đến 128 ký tự." });
    }
    if (!fullName || fullName.length > 100) {
      return res.status(400).json({ message: "Vui lòng nhập họ tên (tối đa 100 ký tự)." });
    }
    const passwordHash = await bcrypt.hash(password, 12);
    const inserted = await query(
      `INSERT INTO pop_users (id, email, full_name, password_hash, role)
       VALUES ($1, $2, $3, $4, 'PARENT')
       RETURNING id, email, full_name, role`,
      [randomUUID(), email, fullName, passwordHash]
    );
    const user = inserted.rows[0];
    const tokens = await createSession(user.id);
    return res.status(201).json({ ...tokens, user: toUserDto(user) });
  } catch (error) {
    if (error?.code === "23505") return res.status(409).json({ message: "Email này đã được đăng ký." });
    return next(error);
  }
});

router.post("/auth/login", authLimiter, async (req, res, next) => {
  try {
    const email = normalizeEmail(req.body?.email);
    const password = req.body?.password;
    const invalid = { message: "Email hoặc mật khẩu không đúng." };
    if (!emailPattern.test(email) || typeof password !== "string" || password.length > 128) {
      return res.status(401).json(invalid);
    }
    const found = await query("SELECT id, email, full_name, password_hash, role FROM pop_users WHERE email = $1", [email]);
    // Tài khoản không phải phụ huynh trả cùng thông báo để không lộ loại tài khoản.
    if (found.rowCount !== 1 || found.rows[0].role !== "PARENT" ||
        !(await bcrypt.compare(password, found.rows[0].password_hash))) {
      return res.status(401).json(invalid);
    }
    const tokens = await createSession(found.rows[0].id);
    return res.json({ ...tokens, user: toUserDto(found.rows[0]) });
  } catch (error) {
    return next(error);
  }
});

router.get("/auth/me", ...parentOnly, (req, res) => res.json(toUserDto(req.user)));

router.post("/auth/logout", ...parentOnly, async (req, res, next) => {
  try {
    await query("DELETE FROM pop_sessions WHERE access_token_hash = $1", [req.accessTokenHash]);
    return res.status(204).end();
  } catch (error) {
    return next(error);
  }
});

// Nhập mã do học sinh tạo trong app để liên kết.
router.post("/links", ...parentOnly, linkLimiter, async (req, res, next) => {
  const code = normalizeLinkCode(req.body?.code);
  if (!code) return res.status(400).json({ message: "Mã liên kết gồm 8 ký tự (chữ và số), ví dụ ABCD-2345." });
  const badCode = { message: "Mã không đúng hoặc đã hết hạn. Hãy nhờ con tạo mã mới trong app." };
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const found = await client.query(
      `SELECT c.code_hash, c.student_id, u.full_name, u.role
         FROM pop_parent_link_codes c JOIN pop_users u ON u.id = c.student_id
        WHERE c.code_hash = $1 AND c.used_at IS NULL AND c.expires_at > NOW()
        FOR UPDATE OF c`,
      [hashToken(code)]
    );
    if (found.rowCount !== 1 || found.rows[0].role !== "STUDENT") {
      await client.query("ROLLBACK");
      return res.status(400).json(badCode);
    }
    const student = found.rows[0];
    const counts = await client.query(
      `SELECT COUNT(*) FILTER (WHERE student_id = $2)::int AS parents,
              COUNT(*) FILTER (WHERE parent_id = $1)::int AS children
         FROM pop_parent_links WHERE revoked_at IS NULL AND (student_id = $2 OR parent_id = $1)`,
      [req.user.id, student.student_id]
    );
    if (counts.rows[0].children >= MAX_CHILDREN_PER_PARENT) {
      await client.query("ROLLBACK");
      return res.status(409).json({ message: `Mỗi tài khoản chỉ liên kết tối đa ${MAX_CHILDREN_PER_PARENT} học sinh.` });
    }
    const linkId = randomUUID();
    const inserted = await client.query(
      `INSERT INTO pop_parent_links (id, parent_id, student_id) VALUES ($1, $2, $3)
       ON CONFLICT (parent_id, student_id) WHERE revoked_at IS NULL DO NOTHING RETURNING id`,
      [linkId, req.user.id, student.student_id]
    );
    if (inserted.rowCount !== 1) {
      await client.query("ROLLBACK");
      return res.status(409).json({ message: "Bạn đã liên kết với học sinh này rồi." });
    }
    await client.query("UPDATE pop_parent_link_codes SET used_at = NOW() WHERE code_hash = $1", [student.code_hash]);
    await client.query("COMMIT");
    return res.status(201).json({ child: { studentId: student.student_id, fullName: student.full_name } });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    return next(error);
  } finally {
    client.release();
  }
});

router.get("/children", ...parentOnly, async (req, res, next) => {
  try {
    const thresholdDays = inactiveThresholdDays();
    const now = Date.now();
    const result = await query(
      `SELECT u.id, u.full_name, u.phone_number, u.last_seen_at, l.created_at AS linked_at
         FROM pop_parent_links l JOIN pop_users u ON u.id = l.student_id
        WHERE l.parent_id = $1 AND l.revoked_at IS NULL
        ORDER BY u.full_name`,
      [req.user.id]
    );
    return res.json({
      inactiveThresholdDays: thresholdDays,
      children: result.rows.map((row) => {
        const presence = presenceStatus(row.last_seen_at, now, thresholdDays);
        return {
          studentId: row.id,
          fullName: row.full_name,
          phoneNumber: row.phone_number ?? null,
          linkedAt: row.linked_at.toISOString(),
          lastSeenAt: row.last_seen_at ? row.last_seen_at.toISOString() : null,
          presence: presence.status,
          inactiveDays: presence.inactiveDays
        };
      })
    });
  } catch (error) {
    return next(error);
  }
});

// Mọi truy vấn dữ liệu của con đều đi qua đây: chỉ trả học sinh khi liên kết còn hiệu lực.
// Trả 404 chung cho "không tồn tại" và "không được liên kết" để không lộ sự tồn tại của học sinh khác.
async function loadLinkedChild(req, res) {
  if (!isUuid(req.params.studentId)) {
    res.status(404).json({ message: "Không tìm thấy học sinh được liên kết." });
    return null;
  }
  const found = await query(
    `SELECT u.id, u.full_name, u.phone_number, u.last_seen_at
       FROM pop_parent_links l JOIN pop_users u ON u.id = l.student_id
      WHERE l.parent_id = $1 AND l.student_id = $2 AND l.revoked_at IS NULL`,
    [req.user.id, req.params.studentId]
  );
  if (found.rowCount !== 1) {
    res.status(404).json({ message: "Không tìm thấy học sinh được liên kết." });
    return null;
  }
  return found.rows[0];
}

router.get("/children/:studentId/summary", ...parentOnly, async (req, res, next) => {
  try {
    const child = await loadLinkedChild(req, res);
    if (!child) return;
    const days = parseDays(req.query.days, 7, 30);
    if (days === null) return res.status(400).json({ message: "days phải nằm trong khoảng từ 1 đến 30." });
    const timeZone = validateTimeZone(req.query.timeZone);
    if (timeZone === null) return res.status(400).json({ message: "timeZone không hợp lệ." });
    const today = (await query("SELECT (NOW() AT TIME ZONE $1)::date::text AS today", [timeZone])).rows[0].today;

    const [focus, usage, plan, classes, notifications] = await Promise.all([
      query(
        `SELECT (created_at AT TIME ZONE $3)::date::text AS date,
                COALESCE(SUM(actual_minutes) FILTER (WHERE status = 'COMPLETED'), 0)::int AS focus_minutes,
                COUNT(*) FILTER (WHERE status = 'COMPLETED')::int AS completed_sessions,
                COALESCE(SUM(interruption_count), 0)::int AS interruptions
           FROM pop_focus_sessions
          WHERE user_id = $1 AND (created_at AT TIME ZONE $3)::date > $2::date - $4::int
          GROUP BY 1`,
        [child.id, today, timeZone, days]
      ),
      query(
        `SELECT usage_date::text AS date,
                COALESCE(SUM(minutes) FILTER (WHERE app_key = 'tiktok'), 0)::int AS tiktok,
                COALESCE(SUM(minutes) FILTER (WHERE app_key = 'youtube'), 0)::int AS youtube
           FROM pop_app_usage
          WHERE user_id = $1 AND usage_date > $2::date - $3::int AND usage_date <= $2::date
          GROUP BY usage_date`,
        [child.id, today, days]
      ),
      query("SELECT plan FROM pop_personal_plans WHERE user_id = $1", [child.id]),
      query(
        `SELECT c.name, s.name AS school_name
           FROM pop_class_members m JOIN pop_classes c ON c.id = m.class_id JOIN pop_schools s ON s.id = c.school_id
          WHERE m.user_id = $1 AND m.status = 'APPROVED' ORDER BY c.name`,
        [child.id]
      ),
      query(
        `SELECT n.title, n.body, n.created_at
           FROM pop_notification_recipients r JOIN pop_notifications n ON n.id = r.notification_id
          WHERE r.user_id = $1 AND n.kind = 'ANNOUNCEMENT' AND n.created_at >= NOW() - INTERVAL '30 days'
          ORDER BY n.created_at DESC LIMIT 5`,
        [child.id]
      )
    ]);

    const limit = planDailyLimit(plan.rows[0]?.plan);
    const daily = buildDailySeries({
      endDate: today,
      days,
      focusRows: focus.rows.map((r) => ({
        date: r.date, focusMinutes: r.focus_minutes, completedSessions: r.completed_sessions, interruptions: r.interruptions
      })),
      usageRows: usage.rows
    });
    const thresholdDays = inactiveThresholdDays();
    const presence = presenceStatus(child.last_seen_at, Date.now(), thresholdDays);
    return res.json({
      student: { studentId: child.id, fullName: child.full_name, phoneNumber: child.phone_number ?? null },
      days,
      classes: classes.rows.map((r) => ({ name: r.name, schoolName: r.school_name })),
      presence: {
        status: presence.status,
        inactiveDays: presence.inactiveDays,
        lastSeenAt: child.last_seen_at ? child.last_seen_at.toISOString() : null,
        thresholdDays
      },
      dailyVideoLimitMinutes: limit,
      totals: summarizeChild(daily, limit),
      daily,
      notifications: notifications.rows.map((r) => ({ title: r.title, body: r.body, createdAt: r.created_at.toISOString() }))
    });
  } catch (error) {
    return next(error);
  }
});

// Phụ huynh tự hủy liên kết.
router.delete("/children/:studentId/link", ...parentOnly, async (req, res, next) => {
  try {
    if (!isUuid(req.params.studentId)) return res.status(404).json({ message: "Không tìm thấy học sinh được liên kết." });
    const result = await query(
      `UPDATE pop_parent_links SET revoked_at = NOW(), revoked_by = $1
        WHERE parent_id = $1 AND student_id = $2 AND revoked_at IS NULL`,
      [req.user.id, req.params.studentId]
    );
    if (result.rowCount !== 1) return res.status(404).json({ message: "Không tìm thấy học sinh được liên kết." });
    return res.status(204).end();
  } catch (error) {
    return next(error);
  }
});

export default router;
