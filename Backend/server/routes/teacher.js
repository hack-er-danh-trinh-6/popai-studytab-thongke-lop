import { randomUUID } from "node:crypto";
import { Router } from "express";
import rateLimit from "express-rate-limit";
import bcrypt from "bcryptjs";
import { pool, query } from "../db.js";
import { normalizeEmail } from "../domain.js";
import {
  cleanName, isUuid, issueGateToken, nameKey, parseDays, safeEqualText,
  validateNotification, validateTimeZone, verifyGateToken
} from "../classroomDomain.js";
import { validateTimetable } from "../timetableDomain.js";
import { createSession, requireAuth, requireTeacher, toUserDto } from "../security.js";
import {
  attentionList, fillHours, fillRatings, levelDistribution, summarize, topStudents
} from "../classAnalyticsDomain.js";
import { fillUsageDays, rankByUsage, summarizeUsage } from "../usageDomain.js";
import { inactiveThresholdDays, presenceStatus } from "../presenceDomain.js";

const router = Router();
const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const gateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { message: "Nhập sai mật khẩu quá nhiều lần. Vui lòng chờ rồi thử lại." }
});
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  message: { message: "Quá nhiều lần thử. Vui lòng chờ rồi thử lại." }
});
const sendLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 30,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req) => req.user.id,
  message: { message: "Bạn đã gửi quá nhiều thông báo trong một giờ. Vui lòng thử lại sau." }
});

// ---------------------------------------------------------------------------
// Cổng mật khẩu admin
// ---------------------------------------------------------------------------
const gateOptions = () => ({ secret: process.env.TEACHER_GATE_SECRET });

function requireGate(req, res, next) {
  const adminPassword = process.env.TEACHER_ADMIN_PASSWORD;
  if (!adminPassword) {
    return res.status(503).json({ message: "Máy chủ chưa cấu hình mật khẩu admin (TEACHER_ADMIN_PASSWORD)." });
  }
  if (!verifyGateToken(req.get("x-gate-token"), adminPassword, gateOptions())) {
    return res.status(403).json({ message: "Phiên nhập mật khẩu admin đã hết hạn. Vui lòng nhập lại." });
  }
  return next();
}

router.post("/gate", gateLimiter, (req, res) => {
  const adminPassword = process.env.TEACHER_ADMIN_PASSWORD;
  if (!adminPassword) {
    return res.status(503).json({ message: "Máy chủ chưa cấu hình mật khẩu admin (TEACHER_ADMIN_PASSWORD)." });
  }
  const supplied = req.body?.password;
  if (typeof supplied !== "string" || supplied.length > 200 || !safeEqualText(supplied, adminPassword)) {
    return res.status(401).json({ message: "Mật khẩu admin không đúng." });
  }
  const { token, expiresAt } = issueGateToken(adminPassword, gateOptions());
  return res.json({ gateToken: token, expiresAt: new Date(expiresAt).toISOString() });
});

// ---------------------------------------------------------------------------
// Lớp học
// ---------------------------------------------------------------------------
const classDto = (row) => ({
  id: row.id,
  name: row.name,
  schoolId: row.school_id,
  schoolName: row.school_name,
  pendingCount: Number(row.pending_count ?? 0),
  studentCount: Number(row.student_count ?? 0)
});

/** Tìm hoặc tạo trường, rồi tạo lớp cho giáo viên. Trả { conflict } nếu lớp đã có chủ. */
async function declareClass(client, teacherId, schoolName, className) {
  const school = await client.query(
    `INSERT INTO pop_schools (id, name, name_key, created_by)
     VALUES ($1, $2, $3, $4)
     ON CONFLICT (name_key) DO UPDATE SET name_key = EXCLUDED.name_key
     RETURNING id, name`,
    [randomUUID(), schoolName, nameKey(schoolName), teacherId]
  );
  const schoolRow = school.rows[0];
  const existing = await client.query(
    "SELECT id, teacher_id FROM pop_classes WHERE school_id = $1 AND name_key = $2",
    [schoolRow.id, nameKey(className)]
  );
  if (existing.rowCount > 0) {
    return { conflict: existing.rows[0].teacher_id === teacherId ? "OWN" : "TAKEN" };
  }
  const inserted = await client.query(
    `INSERT INTO pop_classes (id, school_id, name, name_key, teacher_id)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, name, school_id`,
    [randomUUID(), schoolRow.id, className, nameKey(className), teacherId]
  );
  return {
    classRow: { ...inserted.rows[0], school_name: schoolRow.name, pending_count: 0, student_count: 0 }
  };
}

const CLASS_TAKEN_MESSAGE = "Lớp này đã có giáo viên khác quản lý.";

router.post("/auth/register", authLimiter, requireGate, async (req, res, next) => {
  const client = await pool.connect();
  try {
    const email = normalizeEmail(req.body?.email);
    const password = req.body?.password;
    const fullName = cleanName(req.body?.fullName, 100);
    const schoolName = cleanName(req.body?.school, 150);
    const className = cleanName(req.body?.className, 60);
    if (!emailPattern.test(email) || email.length > 254) {
      return res.status(400).json({ message: "Email không hợp lệ." });
    }
    if (typeof password !== "string" || password.length < 8 || password.length > 128) {
      return res.status(400).json({ message: "Mật khẩu phải có từ 8 đến 128 ký tự." });
    }
    if (!fullName) return res.status(400).json({ message: "Vui lòng nhập họ tên (tối đa 100 ký tự)." });
    if (!schoolName) return res.status(400).json({ message: "Vui lòng nhập tên trường (tối đa 150 ký tự)." });
    if (!className) return res.status(400).json({ message: "Vui lòng nhập tên lớp (tối đa 60 ký tự)." });

    const passwordHash = await bcrypt.hash(password, 12);
    const userId = randomUUID();
    await client.query("BEGIN");
    const inserted = await client.query(
      `INSERT INTO pop_users (id, email, full_name, password_hash, role)
       VALUES ($1, $2, $3, $4, 'TEACHER')
       RETURNING id, email, full_name, role`,
      [userId, email, fullName, passwordHash]
    );
    const declared = await declareClass(client, userId, schoolName, className);
    if (declared.conflict) {
      await client.query("ROLLBACK");
      return res.status(409).json({ message: CLASS_TAKEN_MESSAGE });
    }
    await client.query("COMMIT");
    const user = inserted.rows[0];
    const tokens = await createSession(user.id);
    return res.status(201).json({ ...tokens, user: toUserDto(user), classes: [classDto(declared.classRow)] });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    if (error?.code === "23505") {
      const isEmail = String(error.constraint ?? "").includes("email");
      return res.status(409).json({ message: isEmail ? "Email này đã được đăng ký." : CLASS_TAKEN_MESSAGE });
    }
    return next(error);
  } finally {
    client.release();
  }
});

router.post("/auth/login", authLimiter, requireGate, async (req, res, next) => {
  try {
    const email = normalizeEmail(req.body?.email);
    const password = req.body?.password;
    const invalid = { message: "Email hoặc mật khẩu không đúng." };
    if (!emailPattern.test(email) || typeof password !== "string" || password.length > 128) {
      return res.status(401).json(invalid);
    }
    const found = await query(
      "SELECT id, email, full_name, password_hash, role FROM pop_users WHERE email = $1",
      [email]
    );
    if (found.rowCount !== 1 || !(await bcrypt.compare(password, found.rows[0].password_hash))) {
      return res.status(401).json(invalid);
    }
    const user = found.rows[0];
    if (user.role !== "TEACHER") {
      return res.status(403).json({ message: "Đây không phải tài khoản giáo viên. Học sinh vui lòng dùng ứng dụng POP AI." });
    }
    const tokens = await createSession(user.id);
    return res.json({ ...tokens, user: toUserDto(user) });
  } catch (error) {
    return next(error);
  }
});

const teacherOnly = [requireAuth, requireTeacher];

router.get("/auth/me", ...teacherOnly, (req, res) => res.json(toUserDto(req.user)));

router.post("/auth/logout", ...teacherOnly, async (req, res, next) => {
  try {
    await query("DELETE FROM pop_sessions WHERE access_token_hash = $1", [req.accessTokenHash]);
    return res.status(204).end();
  } catch (error) {
    return next(error);
  }
});

router.get("/classes", ...teacherOnly, async (req, res, next) => {
  try {
    const result = await query(
      `SELECT c.id, c.name, s.id AS school_id, s.name AS school_name,
              COUNT(m.user_id) FILTER (WHERE m.status = 'PENDING')::int AS pending_count,
              COUNT(m.user_id) FILTER (WHERE m.status = 'APPROVED')::int AS student_count
         FROM pop_classes c
         JOIN pop_schools s ON s.id = c.school_id
         LEFT JOIN pop_class_members m ON m.class_id = c.id
        WHERE c.teacher_id = $1
        GROUP BY c.id, s.id
        ORDER BY s.name, c.name`,
      [req.user.id]
    );
    return res.json(result.rows.map(classDto));
  } catch (error) {
    return next(error);
  }
});

router.post("/classes", ...teacherOnly, async (req, res, next) => {
  const client = await pool.connect();
  try {
    const schoolName = cleanName(req.body?.school, 150);
    const className = cleanName(req.body?.className, 60);
    if (!schoolName) return res.status(400).json({ message: "Vui lòng nhập tên trường (tối đa 150 ký tự)." });
    if (!className) return res.status(400).json({ message: "Vui lòng nhập tên lớp (tối đa 60 ký tự)." });
    await client.query("BEGIN");
    const declared = await declareClass(client, req.user.id, schoolName, className);
    if (declared.conflict) {
      await client.query("ROLLBACK");
      return res.status(409).json({
        message: declared.conflict === "OWN" ? "Bạn đã khai báo lớp này rồi." : CLASS_TAKEN_MESSAGE
      });
    }
    await client.query("COMMIT");
    return res.status(201).json(classDto(declared.classRow));
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    if (error?.code === "23505") return res.status(409).json({ message: CLASS_TAKEN_MESSAGE });
    return next(error);
  } finally {
    client.release();
  }
});

/** Trả lớp thuộc giáo viên đang đăng nhập; tự trả 404 nếu không phải lớp của họ. */
async function loadOwnedClass(req, res) {
  const classId = req.params.classId;
  if (!isUuid(classId)) {
    res.status(404).json({ message: "Không tìm thấy lớp." });
    return null;
  }
  const result = await query(
    `SELECT c.id, c.name, s.name AS school_name
       FROM pop_classes c JOIN pop_schools s ON s.id = c.school_id
      WHERE c.id = $1 AND c.teacher_id = $2`,
    [classId, req.user.id]
  );
  if (result.rowCount !== 1) {
    res.status(404).json({ message: "Không tìm thấy lớp." });
    return null;
  }
  return result.rows[0];
}

// Giáo viên chỉ xem và cập nhật thời khóa biểu của lớp do chính mình phụ trách.
router.get("/classes/:classId/timetable", ...teacherOnly, async (req, res, next) => {
  try {
    const klass = await loadOwnedClass(req, res);
    if (!klass) return;
    const result = await query(
      `SELECT weekday, session, period, subject FROM pop_timetable_entries
        WHERE class_id = $1
        ORDER BY weekday, session DESC, period`,
      [klass.id]
    );
    return res.json({
      class: { id: klass.id, name: klass.name, schoolName: klass.school_name },
      entries: result.rows.map((row) => ({
        weekday: row.weekday, session: row.session, period: row.period, subject: row.subject
      }))
    });
  } catch (error) {
    return next(error);
  }
});

router.put("/classes/:classId/timetable", ...teacherOnly, async (req, res, next) => {
  const client = await pool.connect();
  try {
    const klass = await loadOwnedClass(req, res);
    if (!klass) return;
    const parsed = validateTimetable(req.body?.entries);
    if (parsed.error) return res.status(400).json({ message: parsed.error });

    await client.query("BEGIN");
    await client.query("DELETE FROM pop_timetable_entries WHERE class_id = $1", [klass.id]);
    if (parsed.entries.length > 0) {
      await client.query(
        `INSERT INTO pop_timetable_entries (class_id, weekday, session, period, subject)
         SELECT $1, w, s, p, subj
           FROM unnest($2::smallint[], $3::text[], $4::smallint[], $5::text[]) AS t(w, s, p, subj)`,
        [
          klass.id,
          parsed.entries.map((entry) => entry.weekday),
          parsed.entries.map((entry) => entry.session),
          parsed.entries.map((entry) => entry.period),
          parsed.entries.map((entry) => entry.subject)
        ]
      );
    }
    await client.query("COMMIT");
    return res.json({ lessonCount: parsed.entries.length });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    return next(error);
  } finally {
    client.release();
  }
});

async function createNotification(client, { classId, senderId, kind, title, body, userIds }) {
  const id = randomUUID();
  await client.query(
    `INSERT INTO pop_notifications (id, class_id, sender_id, kind, title, body)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [id, classId, senderId, kind, title, body]
  );
  await client.query(
    `INSERT INTO pop_notification_recipients (notification_id, user_id)
     SELECT $1, unnest($2::uuid[])`,
    [id, userIds]
  );
  return id;
}

// ---------------------------------------------------------------------------
// Duyệt học sinh
// ---------------------------------------------------------------------------
router.get("/classes/:classId/requests", ...teacherOnly, async (req, res, next) => {
  try {
    const klass = await loadOwnedClass(req, res);
    if (!klass) return;
    const result = await query(
      `SELECT u.id, u.full_name, u.email, m.requested_at
         FROM pop_class_members m JOIN pop_users u ON u.id = m.user_id
        WHERE m.class_id = $1 AND m.status = 'PENDING'
        ORDER BY m.requested_at`,
      [klass.id]
    );
    return res.json(result.rows.map((row) => ({
      userId: row.id,
      fullName: row.full_name,
      email: row.email,
      requestedAt: row.requested_at.toISOString()
    })));
  } catch (error) {
    return next(error);
  }
});

const DECISIONS = {
  approve: {
    status: "APPROVED",
    title: "Bạn đã được duyệt vào lớp",
    body: (klass) => `Giáo viên đã duyệt bạn vào lớp ${klass.name} (${klass.school_name}).`
  },
  reject: {
    status: "REJECTED",
    title: "Yêu cầu vào lớp chưa được duyệt",
    body: (klass) => `Giáo viên chưa duyệt yêu cầu vào lớp ${klass.name} (${klass.school_name}). Bạn có thể chọn lại lớp khác.`
  }
};

async function decide(req, res, next, decisionKey, onlyUserId) {
  const decision = DECISIONS[decisionKey];
  const client = await pool.connect();
  try {
    const klass = await loadOwnedClass(req, res);
    if (!klass) return;
    if (onlyUserId !== null && !isUuid(onlyUserId)) {
      return res.status(404).json({ message: "Không tìm thấy yêu cầu." });
    }
    await client.query("BEGIN");
    const updated = await client.query(
      `UPDATE pop_class_members
          SET status = $3, decided_at = NOW(), decided_by = $4
        WHERE class_id = $1 AND status = 'PENDING' AND ($2::uuid IS NULL OR user_id = $2::uuid)
        RETURNING user_id`,
      [klass.id, onlyUserId, decision.status, req.user.id]
    );
    if (updated.rowCount === 0) {
      await client.query("ROLLBACK");
      return onlyUserId === null
        ? res.json({ updated: 0 })
        : res.status(404).json({ message: "Không còn yêu cầu đang chờ của học sinh này." });
    }
    await createNotification(client, {
      classId: klass.id,
      senderId: req.user.id,
      kind: "SYSTEM",
      title: decision.title,
      body: decision.body(klass),
      userIds: updated.rows.map((row) => row.user_id)
    });
    await client.query("COMMIT");
    return res.json({ updated: updated.rowCount });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    return next(error);
  } finally {
    client.release();
  }
}

router.post("/classes/:classId/requests/approve-all", ...teacherOnly,
  (req, res, next) => decide(req, res, next, "approve", null));
router.post("/classes/:classId/requests/:userId/approve", ...teacherOnly,
  (req, res, next) => decide(req, res, next, "approve", req.params.userId));
router.post("/classes/:classId/requests/:userId/reject", ...teacherOnly,
  (req, res, next) => decide(req, res, next, "reject", req.params.userId));

// ---------------------------------------------------------------------------
// Học sinh trong lớp và dữ liệu thói quen tập trung
// Chỉ chia sẻ phiên tập trung từ lúc học sinh được duyệt vào lớp; không chia sẻ nhật ký, đánh giá, trò chuyện AI.
// ---------------------------------------------------------------------------
router.get("/classes/:classId/students", ...teacherOnly, async (req, res, next) => {
  try {
    const klass = await loadOwnedClass(req, res);
    if (!klass) return;
    const days = parseDays(req.query.days);
    if (days === null) return res.status(400).json({ message: "days phải nằm trong khoảng từ 1 đến 90." });
    const timeZone = validateTimeZone(req.query.timeZone);
    if (timeZone === null) return res.status(400).json({ message: "timeZone không hợp lệ." });
    const inactiveDays = inactiveThresholdDays();
    const now = Date.now();
    const result = await query(
      `SELECT u.id, u.full_name, u.email, m.decided_at AS joined_at,
              COALESCE(SUM(f.actual_minutes) FILTER (WHERE f.status = 'COMPLETED'), 0)::int AS focus_minutes,
              COUNT(f.id) FILTER (WHERE f.status = 'COMPLETED')::int AS completed_sessions,
              COUNT(f.id)::int AS total_sessions,
              COALESCE(SUM(f.interruption_count), 0)::int AS interruptions,
              COALESCE(AVG(f.self_rating) FILTER (WHERE f.self_rating > 0), 0)::numeric AS avg_rating,
              COUNT(DISTINCT (f.created_at AT TIME ZONE $3)::date)::int AS active_days,
              MAX(f.created_at) AS last_activity,
              u.last_seen_at,
              (SELECT COUNT(*) FROM pop_parent_links pl WHERE pl.student_id = u.id AND pl.revoked_at IS NULL)::int AS parent_links
         FROM pop_class_members m
         JOIN pop_users u ON u.id = m.user_id
         LEFT JOIN pop_focus_sessions f
                ON f.user_id = u.id
               AND f.created_at >= NOW() - make_interval(days => $2::int)
               AND f.created_at >= m.decided_at
        WHERE m.class_id = $1 AND m.status = 'APPROVED'
        GROUP BY u.id, m.decided_at
        ORDER BY u.full_name`,
      [klass.id, days, timeZone]
    );
    const students = result.rows.map((row) => ({
      userId: row.id,
      fullName: row.full_name,
      email: row.email,
      joinedAt: row.joined_at.toISOString(),
      focusMinutes: row.focus_minutes,
      completedSessions: row.completed_sessions,
      totalSessions: row.total_sessions,
      interruptions: row.interruptions,
      avgRating: Number(Number(row.avg_rating).toFixed(1)),
      activeDays: row.active_days,
      lastActivity: row.last_activity ? row.last_activity.toISOString() : null,
      lastSeenAt: row.last_seen_at ? row.last_seen_at.toISOString() : null,
      parentLinks: row.parent_links,
      presence: presenceStatus(row.last_seen_at, now, inactiveDays).status,
      inactiveDays: presenceStatus(row.last_seen_at, now, inactiveDays).inactiveDays
    }));
    const totals = students.reduce((sum, s) => ({
      focusMinutes: sum.focusMinutes + s.focusMinutes,
      completedSessions: sum.completedSessions + s.completedSessions,
      interruptions: sum.interruptions + s.interruptions,
      activeStudents: sum.activeStudents + (s.totalSessions > 0 ? 1 : 0)
    }), { focusMinutes: 0, completedSessions: 0, interruptions: 0, activeStudents: 0 });
    totals.inactiveStudents = students.filter((s) => s.presence === "inactive").length;
    return res.json({ days, inactiveThresholdDays: inactiveDays, class: { id: klass.id, name: klass.name, schoolName: klass.school_name }, totals, students });
  } catch (error) {
    return next(error);
  }
});

router.get("/classes/:classId/students/:userId/focus", ...teacherOnly, async (req, res, next) => {
  try {
    const klass = await loadOwnedClass(req, res);
    if (!klass) return;
    if (!isUuid(req.params.userId)) return res.status(404).json({ message: "Không tìm thấy học sinh trong lớp." });
    const days = parseDays(req.query.days, 30);
    if (days === null) return res.status(400).json({ message: "days phải nằm trong khoảng từ 1 đến 90." });
    const timeZone = validateTimeZone(req.query.timeZone);
    if (timeZone === null) return res.status(400).json({ message: "timeZone không hợp lệ." });
    const member = await query(
      `SELECT u.id, u.full_name, u.email, m.decided_at
         FROM pop_class_members m JOIN pop_users u ON u.id = m.user_id
        WHERE m.class_id = $1 AND m.user_id = $2 AND m.status = 'APPROVED'`,
      [klass.id, req.params.userId]
    );
    if (member.rowCount !== 1) return res.status(404).json({ message: "Không tìm thấy học sinh trong lớp." });
    const student = member.rows[0];
    const [sessions, daily] = await Promise.all([
      query(
        `SELECT id, task_name, target_minutes, actual_minutes, interruption_count, self_rating, status, created_at
           FROM pop_focus_sessions
          WHERE user_id = $1 AND created_at >= GREATEST(NOW() - make_interval(days => $2::int), $3::timestamptz)
          ORDER BY created_at DESC LIMIT 200`,
        [student.id, days, student.decided_at]
      ),
      query(
        `SELECT (created_at AT TIME ZONE $4)::date::text AS day,
                COALESCE(SUM(actual_minutes) FILTER (WHERE status = 'COMPLETED'), 0)::int AS focus_minutes,
                COUNT(*) FILTER (WHERE status = 'COMPLETED')::int AS completed_sessions,
                COALESCE(SUM(interruption_count), 0)::int AS interruptions
           FROM pop_focus_sessions
          WHERE user_id = $1 AND created_at >= GREATEST(NOW() - make_interval(days => $2::int), $3::timestamptz)
          GROUP BY 1 ORDER BY 1`,
        [student.id, days, student.decided_at, timeZone]
      )
    ]);
    return res.json({
      student: { userId: student.id, fullName: student.full_name, email: student.email, joinedAt: student.decided_at.toISOString() },
      days,
      daily: daily.rows.map((row) => ({
        date: row.day,
        focusMinutes: row.focus_minutes,
        completedSessions: row.completed_sessions,
        interruptions: row.interruptions
      })),
      sessions: sessions.rows.map((row) => ({
        id: row.id,
        taskName: row.task_name,
        targetMinutes: row.target_minutes,
        actualMinutes: row.actual_minutes,
        interruptionCount: row.interruption_count,
        selfRating: row.self_rating,
        status: row.status,
        createdAt: row.created_at.toISOString()
      }))
    });
  } catch (error) {
    return next(error);
  }
});

// ---------------------------------------------------------------------------
// Kết quả hai phiếu khảo sát của học sinh trong lớp do giáo viên phụ trách.
// ---------------------------------------------------------------------------
// Thống kê thời gian dùng TikTok/YouTube của học sinh trong lớp (dữ liệu do app học sinh gửi lên).
router.get("/classes/:classId/usage", ...teacherOnly, async (req, res, next) => {
  try {
    const klass = await loadOwnedClass(req, res);
    if (!klass) return;
    const days = parseDays(req.query.days);
    if (days === null) return res.status(400).json({ message: "days phải nằm trong khoảng từ 1 đến 90." });
    const timeZone = validateTimeZone(req.query.timeZone);
    if (timeZone === null) return res.status(400).json({ message: "timeZone không hợp lệ." });
    const endRow = await query(`SELECT (NOW() AT TIME ZONE $1)::date::text AS today`, [timeZone]);
    const today = endRow.rows[0].today;

    const perStudent = await query(
      `SELECT u.id, u.full_name, u.email,
              COALESCE(SUM(a.minutes) FILTER (WHERE a.app_key = 'tiktok'), 0)::int AS tiktok,
              COALESCE(SUM(a.minutes) FILTER (WHERE a.app_key = 'youtube'), 0)::int AS youtube,
              COUNT(DISTINCT a.usage_date)::int AS reported_days,
              MAX(a.updated_at) AS last_report
         FROM pop_class_members m
         JOIN pop_users u ON u.id = m.user_id
         LEFT JOIN pop_app_usage a
                ON a.user_id = u.id
               AND a.usage_date > $2::date - $3::int
               AND a.usage_date <= $2::date
        WHERE m.class_id = $1 AND m.status = 'APPROVED'
        GROUP BY u.id
        ORDER BY u.full_name`,
      [klass.id, today, days]
    );
    const students = perStudent.rows.map((row) => ({
      userId: row.id,
      fullName: row.full_name,
      email: row.email,
      tiktok: row.tiktok,
      youtube: row.youtube,
      reportedDays: row.reported_days,
      lastReport: row.last_report ? row.last_report.toISOString() : null
    }));

    const perDay = await query(
      `SELECT a.usage_date::text AS date,
              COALESCE(SUM(a.minutes) FILTER (WHERE a.app_key = 'tiktok'), 0)::int AS tiktok,
              COALESCE(SUM(a.minutes) FILTER (WHERE a.app_key = 'youtube'), 0)::int AS youtube
         FROM pop_class_members m
         JOIN pop_app_usage a ON a.user_id = m.user_id
        WHERE m.class_id = $1 AND m.status = 'APPROVED'
          AND a.usage_date > $2::date - $3::int AND a.usage_date <= $2::date
        GROUP BY a.usage_date`,
      [klass.id, today, days]
    );

    return res.json({
      days,
      class: { id: klass.id, name: klass.name, schoolName: klass.school_name },
      summary: summarizeUsage(students, days),
      daily: fillUsageDays(perDay.rows, today, days),
      students: rankByUsage(students)
    });
  } catch (error) {
    return next(error);
  }
});

router.get("/classes/:classId/assessment-analytics", ...teacherOnly, async (req, res, next) => {
  try {
    const klass = await loadOwnedClass(req, res);
    if (!klass) return;
    const result = await query(
      `WITH latest AS (
         SELECT DISTINCT ON (a.user_id, a.phase)
                a.user_id, a.phase, a.completed_at, a.scores, a.profile
           FROM pop_assessment_results a
           JOIN pop_class_members m ON m.user_id = a.user_id AND m.class_id = $1 AND m.status = 'APPROVED'
          ORDER BY a.user_id, a.phase, a.completed_at DESC
       )
       SELECT u.id, u.full_name, u.email,
              MAX(latest.completed_at) AS last_survey_at,
              COALESCE(jsonb_object_agg(latest.phase, jsonb_build_object('completedAt', latest.completed_at, 'scores', latest.scores, 'profile', latest.profile)) FILTER (WHERE latest.phase IS NOT NULL), '{}'::jsonb) AS phases
         FROM pop_class_members m
         JOIN pop_users u ON u.id = m.user_id
         LEFT JOIN latest ON latest.user_id = u.id
        WHERE m.class_id = $1 AND m.status = 'APPROVED'
        GROUP BY u.id, u.full_name, u.email
        ORDER BY u.full_name`,
      [klass.id]
    );
    const students = result.rows.map((row) => ({
      userId: row.id, fullName: row.full_name, email: row.email,
      lastSurveyAt: row.last_survey_at?.toISOString() ?? null, phases: row.phases ?? {}
    }));
    const averages = (phase) => Object.fromEntries(["VN", "PT", "PB", "TT", "DG"].map((group) => {
      const values = students.map((s) => Number(s.phases?.[phase]?.scores?.[group])).filter(Number.isFinite);
      return [group, values.length ? Number((values.reduce((a, b) => a + b, 0) / values.length).toFixed(2)) : null];
    }));
    return res.json({ class: { id: klass.id, name: klass.name, schoolName: klass.school_name }, students, averages: { PRE: averages("PRE"), POST: averages("POST") } });
  } catch (error) {
    return next(error);
  }
});

// ---------------------------------------------------------------------------
// Thống kê tổng hợp cả lớp (chỉ dữ liệu phiên tập trung từ lúc học sinh được duyệt vào lớp)
// ---------------------------------------------------------------------------
router.get("/classes/:classId/analytics", ...teacherOnly, async (req, res, next) => {
  try {
    const klass = await loadOwnedClass(req, res);
    if (!klass) return;
    const days = parseDays(req.query.days, 7);
    if (days === null) return res.status(400).json({ message: "days phải nằm trong khoảng từ 1 đến 90." });
    const timeZone = validateTimeZone(req.query.timeZone);
    if (timeZone === null) return res.status(400).json({ message: "timeZone không hợp lệ." });

    const scoped = `WITH sessions AS (
        SELECT f.user_id, f.actual_minutes, f.interruption_count, f.self_rating, f.status, f.created_at
          FROM pop_focus_sessions f
          JOIN pop_class_members m ON m.user_id = f.user_id AND m.class_id = $1 AND m.status = 'APPROVED'
         WHERE f.created_at >= m.decided_at
           AND f.created_at >= NOW() - make_interval(days => $2::int)
      )`;
    const [perStudent, daily, hourly, ratings, statuses] = await Promise.all([
      query(
        `SELECT u.id, u.full_name, u.email,
                COALESCE(SUM(s.actual_minutes) FILTER (WHERE s.status = 'COMPLETED'), 0)::int AS focus_minutes,
                COUNT(s.user_id) FILTER (WHERE s.status = 'COMPLETED')::int AS completed_sessions,
                COUNT(s.user_id)::int AS total_sessions,
                COALESCE(SUM(s.interruption_count), 0)::int AS interruptions,
                COALESCE(SUM(s.self_rating) FILTER (WHERE s.self_rating > 0), 0)::int AS rating_sum,
                COUNT(s.user_id) FILTER (WHERE s.self_rating > 0)::int AS rating_count,
                COUNT(DISTINCT (s.created_at AT TIME ZONE $3)::date)::int AS active_days,
                MAX(s.created_at) AS last_activity
           FROM pop_class_members m
           JOIN pop_users u ON u.id = m.user_id
           LEFT JOIN pop_focus_sessions s
                  ON s.user_id = u.id
                 AND s.created_at >= m.decided_at
                 AND s.created_at >= NOW() - make_interval(days => $2::int)
          WHERE m.class_id = $1 AND m.status = 'APPROVED'
          GROUP BY u.id`,
        [klass.id, days, timeZone]
      ),
      query(
        `${scoped}
         SELECT d.day::text AS day,
                COALESCE(SUM(s.actual_minutes) FILTER (WHERE s.status = 'COMPLETED'), 0)::int AS focus_minutes,
                COUNT(s.user_id) FILTER (WHERE s.status = 'COMPLETED')::int AS completed_sessions,
                COUNT(DISTINCT s.user_id)::int AS active_students
           FROM (SELECT g::date AS day
                   FROM generate_series((NOW() AT TIME ZONE $3)::date - ($2::int - 1),
                                        (NOW() AT TIME ZONE $3)::date, interval '1 day') g) d
           LEFT JOIN sessions s ON (s.created_at AT TIME ZONE $3)::date = d.day
          GROUP BY d.day ORDER BY d.day`,
        [klass.id, days, timeZone]
      ),
      query(
        `${scoped}
         SELECT EXTRACT(HOUR FROM s.created_at AT TIME ZONE $3)::int AS hour,
                COALESCE(SUM(s.actual_minutes) FILTER (WHERE s.status = 'COMPLETED'), 0)::int AS focus_minutes
           FROM sessions s GROUP BY 1`,
        [klass.id, days, timeZone]
      ),
      query(
        `${scoped}
         SELECT s.self_rating AS rating, COUNT(*)::int AS count
           FROM sessions s WHERE s.self_rating > 0 GROUP BY 1`,
        [klass.id, days]
      ),
      query(
        `${scoped}
         SELECT s.status, COUNT(*)::int AS count FROM sessions s GROUP BY 1`,
        [klass.id, days]
      )
    ]);

    const students = perStudent.rows.map((row) => ({
      userId: row.id,
      fullName: row.full_name,
      email: row.email,
      focusMinutes: row.focus_minutes,
      completedSessions: row.completed_sessions,
      totalSessions: row.total_sessions,
      interruptions: row.interruptions,
      ratingSum: row.rating_sum,
      ratingCount: row.rating_count,
      activeDays: row.active_days,
      lastActivity: row.last_activity ? row.last_activity.toISOString() : null
    }));
    const publicStudent = (s) => ({
      userId: s.userId, fullName: s.fullName, email: s.email, focusMinutes: s.focusMinutes,
      completedSessions: s.completedSessions, activeDays: s.activeDays
    });
    return res.json({
      days,
      class: { id: klass.id, name: klass.name, schoolName: klass.school_name },
      summary: summarize(students, days),
      daily: daily.rows.map((row) => ({
        date: row.day,
        focusMinutes: row.focus_minutes,
        completedSessions: row.completed_sessions,
        activeStudents: row.active_students
      })),
      hourly: fillHours(hourly.rows),
      levels: levelDistribution(students, days),
      ratings: fillRatings(ratings.rows),
      statuses: statuses.rows.map((row) => ({ status: row.status, count: row.count })),
      topStudents: topStudents(students).map(publicStudent),
      attention: attentionList(students)
    });
  } catch (error) {
    return next(error);
  }
});

router.delete("/classes/:classId/students/:userId", ...teacherOnly, async (req, res, next) => {
  try {
    const klass = await loadOwnedClass(req, res);
    if (!klass) return;
    if (!isUuid(req.params.userId)) return res.status(404).json({ message: "Không tìm thấy học sinh trong lớp." });
    const removed = await query(
      "DELETE FROM pop_class_members WHERE class_id = $1 AND user_id = $2 AND status = 'APPROVED'",
      [klass.id, req.params.userId]
    );
    if (removed.rowCount === 0) return res.status(404).json({ message: "Không tìm thấy học sinh trong lớp." });
    return res.status(204).end();
  } catch (error) {
    return next(error);
  }
});

// Giáo viên gỡ mọi liên kết phụ huynh của một học sinh trong lớp mình phụ trách (ví dụ khi có tranh chấp hoặc liên kết nhầm).
router.delete("/classes/:classId/students/:userId/parent-links", ...teacherOnly, async (req, res, next) => {
  try {
    const klass = await loadOwnedClass(req, res);
    if (!klass) return;
    if (!isUuid(req.params.userId)) return res.status(404).json({ message: "Không tìm thấy học sinh trong lớp." });
    const member = await query(
      "SELECT 1 FROM pop_class_members WHERE class_id = $1 AND user_id = $2 AND status = 'APPROVED'",
      [klass.id, req.params.userId]
    );
    if (member.rowCount !== 1) return res.status(404).json({ message: "Không tìm thấy học sinh trong lớp." });
    const revoked = await query(
      `UPDATE pop_parent_links SET revoked_at = NOW(), revoked_by = $1
        WHERE student_id = $2 AND revoked_at IS NULL`,
      [req.user.id, req.params.userId]
    );
    return res.json({ revoked: revoked.rowCount });
  } catch (error) {
    return next(error);
  }
});

// ---------------------------------------------------------------------------
// Thông báo gửi tới điện thoại học sinh
// ---------------------------------------------------------------------------
router.post("/classes/:classId/notifications", ...teacherOnly, sendLimiter, async (req, res, next) => {
  const client = await pool.connect();
  try {
    const klass = await loadOwnedClass(req, res);
    if (!klass) return;
    const parsed = validateNotification(req.body);
    if (parsed.error) return res.status(400).json({ message: parsed.error });

    await client.query("BEGIN");
    const approved = await client.query(
      "SELECT user_id FROM pop_class_members WHERE class_id = $1 AND status = 'APPROVED'",
      [klass.id]
    );
    let recipients = approved.rows.map((row) => row.user_id);
    if (parsed.studentIds) {
      const allowed = new Set(recipients);
      if (!parsed.studentIds.every((id) => allowed.has(id))) {
        await client.query("ROLLBACK");
        return res.status(400).json({ message: "Có học sinh không thuộc lớp này." });
      }
      recipients = parsed.studentIds;
    }
    if (recipients.length === 0) {
      await client.query("ROLLBACK");
      return res.status(400).json({ message: "Lớp chưa có học sinh nào được duyệt để nhận thông báo." });
    }
    const id = await createNotification(client, {
      classId: klass.id,
      senderId: req.user.id,
      kind: "ANNOUNCEMENT",
      title: parsed.title,
      body: parsed.body,
      userIds: recipients
    });
    await client.query("COMMIT");
    return res.status(201).json({ id, recipientCount: recipients.length });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    return next(error);
  } finally {
    client.release();
  }
});

router.get("/classes/:classId/notifications", ...teacherOnly, async (req, res, next) => {
  try {
    const klass = await loadOwnedClass(req, res);
    if (!klass) return;
    const result = await query(
      `SELECT n.id, n.title, n.body, n.created_at,
              COUNT(r.user_id)::int AS recipient_count,
              COUNT(r.read_at)::int AS read_count
         FROM pop_notifications n
         LEFT JOIN pop_notification_recipients r ON r.notification_id = n.id
        WHERE n.class_id = $1 AND n.kind = 'ANNOUNCEMENT'
        GROUP BY n.id
        ORDER BY n.created_at DESC
        LIMIT 50`,
      [klass.id]
    );
    return res.json(result.rows.map((row) => ({
      id: row.id,
      title: row.title,
      body: row.body,
      createdAt: row.created_at.toISOString(),
      recipientCount: row.recipient_count,
      readCount: row.read_count
    })));
  } catch (error) {
    return next(error);
  }
});

export default router;
