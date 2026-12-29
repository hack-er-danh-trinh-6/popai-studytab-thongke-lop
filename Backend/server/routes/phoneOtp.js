import { createHash, randomUUID } from "node:crypto";
import { Router } from "express";
import rateLimit from "express-rate-limit";
import { pool, query } from "../db.js";
import { requireAuth } from "../security.js";
import {
  LINK_CODE_TTL_MS, OTP_DAILY_LIMIT, OTP_MAX_ATTEMPTS, OTP_RESEND_COOLDOWN_MS, OTP_TTL_MS,
  generateLinkCode, generateOtp, hashOtp, maskPhone, normalizeLinkCode, normalizePhone,
  otpCodePattern, parseZaloWebhook, verifyOtpHash
} from "../phoneOtpDomain.js";
import { sendZaloMessage, zaloWebhookSecret } from "../zaloBot.js";

const router = Router();
const studentOnly = (req, res, next) => {
  if (req.user?.role !== "STUDENT") {
    return res.status(403).json({ message: "Chỉ tài khoản học sinh mới dùng được chức năng này." });
  }
  return next();
};

const sendLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req) => req.user.id,
  message: { message: "Bạn yêu cầu OTP quá nhiều lần. Vui lòng chờ rồi thử lại." }
});
const verifyLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req) => req.user.id,
  message: { message: "Bạn nhập sai quá nhiều lần. Vui lòng chờ 15 phút rồi thử lại." }
});

function otpPepper() {
  return process.env.ZALO_OTP_PEPPER || process.env.ZALO_BOT_TOKEN || "pop-ai-phone-otp";
}


const linkCodeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: "draft-7",
  legacyHeaders: false,
  keyGenerator: (req) => req.user.id,
  message: { message: "Bạn tạo mã liên kết quá nhiều lần. Vui lòng chờ rồi thử lại." }
});

function hashLinkCode(code) {
  return createHash("sha256").update(code, "utf8").digest("hex");
}

// App tạo mã liên kết (gắn với tài khoản học sinh đang đăng nhập + số điện thoại);
// học sinh gửi "/lienket <mã>" cho bot Zalo để bot biết chat đó thuộc tài khoản nào.
router.post("/phone-otp/link-code", requireAuth, studentOnly, linkCodeLimiter, async (req, res, next) => {
  try {
    const phone = normalizePhone(req.body?.phone);
    if (!phone) {
      return res.status(400).json({ message: "Số điện thoại không hợp lệ. Ví dụ: 0912345678." });
    }
    const owner = await query(
      "SELECT id FROM pop_users WHERE phone_number = $1 AND id <> $2",
      [phone, req.user.id]
    );
    if (owner.rowCount > 0) {
      return res.status(409).json({ message: "Số điện thoại này đã được xác thực bởi tài khoản khác." });
    }
    const code = generateLinkCode();
    const expiresAt = new Date(Date.now() + LINK_CODE_TTL_MS);
    await query(
      "UPDATE pop_phone_link_codes SET used_at = NOW() WHERE user_id = $1 AND used_at IS NULL",
      [req.user.id]
    );
    await query(
      `INSERT INTO pop_phone_link_codes (code_hash, user_id, phone, expires_at)
       VALUES ($1, $2, $3, $4)`,
      [hashLinkCode(code), req.user.id, phone, expiresAt]
    );
    return res.json({
      code,
      phone,
      expiresAt,
      instruction: `Mở Zalo, nhắn cho bot POP AI: /lienket ${code}`
    });
  } catch (error) {
    return next(error);
  }
});

router.get("/phone-otp/status", requireAuth, studentOnly, (req, res) => {
  res.json({
    phoneNumber: req.user.phone_number ?? null,
    phoneVerified: Boolean(req.user.phone_verified_at),
    phoneVerifiedAt: req.user.phone_verified_at ?? null
  });
});

router.post("/phone-otp/send", requireAuth, studentOnly, sendLimiter, async (req, res, next) => {
  try {
    const phone = normalizePhone(req.body?.phone);
    if (!phone) {
      return res.status(400).json({ message: "Số điện thoại không hợp lệ. Ví dụ: 0912345678." });
    }
    const linked = await query(
      "SELECT chat_id FROM pop_zalo_chats WHERE phone = $1 AND user_id = $2",
      [phone, req.user.id]
    );
    if (linked.rowCount !== 1) {
      return res.status(400).json({
        message:
          "Số điện thoại này chưa liên kết với tài khoản của bạn qua bot Zalo. Hãy lấy mã liên kết trong app rồi nhắn /lienket <mã> cho bot."
      });
    }
    const owner = await query(
      "SELECT id FROM pop_users WHERE phone_number = $1 AND id <> $2",
      [phone, req.user.id]
    );
    if (owner.rowCount > 0) {
      return res.status(409).json({ message: "Số điện thoại này đã được xác thực bởi tài khoản khác." });
    }
    const recent = await query(
      `SELECT
         COUNT(*) FILTER (WHERE created_at > NOW() - INTERVAL '24 hours')::int AS daily,
         MAX(created_at) AS last_created
         FROM pop_phone_otps WHERE user_id = $1`,
      [req.user.id]
    );
    const row = recent.rows[0];
    if (row.daily >= OTP_DAILY_LIMIT) {
      return res.status(429).json({ message: "Bạn đã yêu cầu OTP quá nhiều lần hôm nay. Vui lòng thử lại sau." });
    }
    if (row.last_created && Date.now() - new Date(row.last_created).getTime() < OTP_RESEND_COOLDOWN_MS) {
      const wait = Math.ceil((OTP_RESEND_COOLDOWN_MS - (Date.now() - new Date(row.last_created).getTime())) / 1000);
      return res.status(429).json({ message: `Vui lòng chờ ${wait} giây rồi gửi lại mã.` });
    }

    const code = generateOtp();
    const otpId = randomUUID();
    await query("UPDATE pop_phone_otps SET consumed_at = NOW() WHERE user_id = $1 AND consumed_at IS NULL", [req.user.id]);
    await query(
      `INSERT INTO pop_phone_otps (id, user_id, phone, code_hash, expires_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [otpId, req.user.id, phone, hashOtp(phone, code, otpPepper()), new Date(Date.now() + OTP_TTL_MS)]
    );
    try {
      await sendZaloMessage(
        linked.rows[0].chat_id,
        `POP AI: Ma OTP xac thuc so dien thoai ${maskPhone(phone)} cua ban la ${code}. Ma het han sau 5 phut. Khong chia se ma nay cho ai.`
      );
    } catch (error) {
      await query("DELETE FROM pop_phone_otps WHERE id = $1", [otpId]).catch(() => {});
      console.error("zalo_otp_send_failed", { status: error?.zaloStatus ?? null });
      return res.status(502).json({ message: "Không gửi được OTP qua Zalo. Vui lòng thử lại sau." });
    }
    return res.json({
      message: `Đã gửi mã OTP tới Zalo của số ${maskPhone(phone)}.`,
      phone,
      expiresInSeconds: Math.floor(OTP_TTL_MS / 1000)
    });
  } catch (error) {
    return next(error);
  }
});

router.post("/phone-otp/verify", requireAuth, studentOnly, verifyLimiter, async (req, res, next) => {
  try {
    const phone = normalizePhone(req.body?.phone);
    const code = typeof req.body?.code === "string" ? req.body.code.trim() : "";
    if (!phone) return res.status(400).json({ message: "Số điện thoại không hợp lệ." });
    if (!otpCodePattern(code)) return res.status(400).json({ message: "Mã OTP gồm 6 chữ số." });

    const found = await query(
      `SELECT id, code_hash, attempts
         FROM pop_phone_otps
        WHERE user_id = $1 AND phone = $2 AND consumed_at IS NULL AND expires_at > NOW()
        ORDER BY created_at DESC
        LIMIT 1`,
      [req.user.id, phone]
    );
    if (found.rowCount !== 1) {
      return res.status(400).json({ message: "Mã OTP không đúng hoặc đã hết hạn. Hãy gửi lại mã mới." });
    }
    const otp = found.rows[0];
    if (otp.attempts >= OTP_MAX_ATTEMPTS) {
      await query("UPDATE pop_phone_otps SET consumed_at = NOW() WHERE id = $1", [otp.id]);
      return res.status(400).json({ message: "Bạn đã nhập sai quá nhiều lần. Hãy gửi lại mã mới." });
    }
    if (!verifyOtpHash(phone, code, otp.code_hash, otpPepper())) {
      await query("UPDATE pop_phone_otps SET attempts = attempts + 1 WHERE id = $1", [otp.id]);
      return res.status(400).json({ message: "Mã OTP không đúng. Vui lòng kiểm tra lại." });
    }
    const owner = await query(
      "SELECT id FROM pop_users WHERE phone_number = $1 AND id <> $2",
      [phone, req.user.id]
    );
    if (owner.rowCount > 0) {
      await query("UPDATE pop_phone_otps SET consumed_at = NOW() WHERE id = $1", [otp.id]);
      return res.status(409).json({ message: "Số điện thoại này đã được xác thực bởi tài khoản khác." });
    }
    await query("UPDATE pop_phone_otps SET consumed_at = NOW() WHERE id = $1", [otp.id]);
    await query(
      "UPDATE pop_users SET phone_number = $1, phone_verified_at = NOW() WHERE id = $2",
      [phone, req.user.id]
    );
    return res.json({ phoneNumber: phone, phoneVerified: true });
  } catch (error) {
    if (error?.code === "23505") {
      return res.status(409).json({ message: "Số điện thoại này đã được xác thực bởi tài khoản khác." });
    }
    return next(error);
  }
});

export const zaloWebhookRouter = Router();

zaloWebhookRouter.post("/webhook", async (req, res, next) => {
  try {
    const secret = zaloWebhookSecret();
    if (secret && req.get("X-Bot-Api-Secret-Token") !== secret) {
      return res.status(401).json({ message: "Webhook secret không hợp lệ." });
    }
    const parsed = parseZaloWebhook(req.body);
    res.status(200).json({ ok: true });
    if (!parsed) return;
    if (parsed.action === "prompt") {
      await sendZaloMessage(
        parsed.chatId,
        "Chao ban! De xac thuc so dien thoai POP AI, hay mo app POP AI, lay ma lien ket roi nhan '/lienket MA' cho bot nay."
      ).catch(() => {});
      return;
    }
    const client = await pool.connect();
    let linked = null;
    try {
      await client.query("BEGIN");
      const found = await client.query(
        `SELECT code_hash, user_id, phone
           FROM pop_phone_link_codes
          WHERE code_hash = $1 AND used_at IS NULL AND expires_at > NOW()
          FOR UPDATE`,
        [hashLinkCode(parsed.code)]
      );
      if (found.rowCount === 1) {
        const row = found.rows[0];
        await client.query(
          "UPDATE pop_phone_link_codes SET used_at = NOW() WHERE code_hash = $1",
          [row.code_hash]
        );
        await client.query(
          `INSERT INTO pop_zalo_chats (phone, chat_id, user_id, updated_at)
           VALUES ($1, $2, $3, NOW())
           ON CONFLICT (phone) DO UPDATE
             SET chat_id = EXCLUDED.chat_id, user_id = EXCLUDED.user_id, updated_at = NOW()`,
          [row.phone, parsed.chatId, row.user_id]
        );
        linked = row;
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
    if (!linked) {
      await sendZaloMessage(
        parsed.chatId,
        "Ma lien ket khong dung hoac da het han. Hay mo app POP AI tao ma moi."
      ).catch(() => {});
      return;
    }
    const code = generateOtp();
    await query(
      `INSERT INTO pop_phone_otps (id, user_id, phone, code_hash, expires_at)
       VALUES ($1, $2, $3, $4, $5)`,
      [randomUUID(), linked.user_id, linked.phone, hashOtp(linked.phone, code, otpPepper()), new Date(Date.now() + OTP_TTL_MS)]
    );
    await sendZaloMessage(
      parsed.chatId,
      `POP AI: Ma OTP xac thuc so dien thoai ${maskPhone(linked.phone)} cua ban la ${code}. Ma het han sau 5 phut. Khong chia se ma nay cho ai.`
    ).catch(() => {});
  } catch (error) {
    if (!res.headersSent) return next(error);
  }
});

export default router;
