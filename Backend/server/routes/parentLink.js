// Phía học sinh (app Android): tạo mã liên kết cho phụ huynh, xem và hủy các liên kết.
import { Router } from "express";
import rateLimit from "express-rate-limit";
import { query } from "../db.js";
import { isUuid } from "../classroomDomain.js";
import { hashToken, requireAuth } from "../security.js";
import {
  LINK_CODE_TTL_MS, MAX_PARENTS_PER_STUDENT, formatLinkCode, generateLinkCode
} from "../parentDomain.js";

const router = Router();

function requireStudent(req, res, next) {
  if (req.user?.role !== "STUDENT") {
    return res.status(403).json({ message: "Chỉ tài khoản học sinh mới dùng được chức năng này." });
  }
  return next();
}
const studentOnly = [requireAuth, requireStudent];

const codeLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 5,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req) => req.user.id,
  message: { message: "Bạn tạo mã quá nhiều lần. Vui lòng chờ vài phút rồi thử lại." }
});

router.post("/parent-links/code", ...studentOnly, codeLimiter, async (req, res, next) => {
  try {
    const active = await query(
      "SELECT COUNT(*)::int AS n FROM pop_parent_links WHERE student_id = $1 AND revoked_at IS NULL",
      [req.user.id]
    );
    if (active.rows[0].n >= MAX_PARENTS_PER_STUDENT) {
      return res.status(409).json({ message: `Đã liên kết tối đa ${MAX_PARENTS_PER_STUDENT} phụ huynh. Hãy hủy bớt trước khi tạo mã mới.` });
    }
    // Mã mới thay thế mọi mã chưa dùng trước đó.
    await query("DELETE FROM pop_parent_link_codes WHERE student_id = $1 AND used_at IS NULL", [req.user.id]);
    const code = generateLinkCode();
    const expiresAt = new Date(Date.now() + LINK_CODE_TTL_MS);
    await query(
      "INSERT INTO pop_parent_link_codes (code_hash, student_id, expires_at) VALUES ($1, $2, $3)",
      [hashToken(code), req.user.id, expiresAt]
    );
    return res.status(201).json({ code: formatLinkCode(code), expiresAt: expiresAt.toISOString() });
  } catch (error) {
    return next(error);
  }
});

router.get("/parent-links", ...studentOnly, async (req, res, next) => {
  try {
    const result = await query(
      `SELECT l.id, u.full_name, u.email, l.created_at
         FROM pop_parent_links l JOIN pop_users u ON u.id = l.parent_id
        WHERE l.student_id = $1 AND l.revoked_at IS NULL ORDER BY l.created_at`,
      [req.user.id]
    );
    return res.json({
      parents: result.rows.map((row) => ({
        linkId: row.id, fullName: row.full_name, email: row.email, linkedAt: row.created_at.toISOString()
      }))
    });
  } catch (error) {
    return next(error);
  }
});

router.delete("/parent-links/:linkId", ...studentOnly, async (req, res, next) => {
  try {
    if (!isUuid(req.params.linkId)) return res.status(404).json({ message: "Không tìm thấy liên kết." });
    const result = await query(
      `UPDATE pop_parent_links SET revoked_at = NOW(), revoked_by = $1
        WHERE id = $2 AND student_id = $1 AND revoked_at IS NULL`,
      [req.user.id, req.params.linkId]
    );
    if (result.rowCount !== 1) return res.status(404).json({ message: "Không tìm thấy liên kết." });
    return res.status(204).end();
  } catch (error) {
    return next(error);
  }
});

export default router;
