import express from "express";
import { fileURLToPath } from "node:url";
import { mkdir } from "node:fs/promises";
import { pool, query, runMigrations } from "./db.js";
import authRoutes from "./routes/auth.js";
import popRoutes from "./routes/pop.js";
import classroomRoutes from "./routes/classroom.js";
import teacherRoutes from "./routes/teacher.js";
import sysadminRoutes from "./routes/sysadmin.js";
import adminbotRoutes from "./routes/adminbot.js";
import updateAppRoutes from "./routes/updateapp.js";
import parentRoutes from "./routes/parent.js";
import parentLinkRoutes from "./routes/parentLink.js";
import phoneOtpRoutes, { zaloWebhookRouter } from "./routes/phoneOtp.js";
import { startTimetableScheduler } from "./timetableService.js";
import { startKeepAlive } from "./keepAlive.js";
import { checkAiConnection } from "./ai.js";

const app = express();
const port = Number(process.env.PORT || 3000);
const routeManifestPath = fileURLToPath(new URL("../public/manus-routes.json", import.meta.url));
const mediaDir = fileURLToPath(new URL("../media", import.meta.url));
const adminDir = fileURLToPath(new URL("../public/admin", import.meta.url));
const sysadminDir = fileURLToPath(new URL("../public/sysadmin", import.meta.url));
const adminbotDir = fileURLToPath(new URL("../public/adminbot", import.meta.url));
const updateAppDir = fileURLToPath(new URL("../public/updateapp", import.meta.url));
const parentDir = fileURLToPath(new URL("../public/parent", import.meta.url));
const appUpdateUploadDir = fileURLToPath(new URL("../media/app-updates", import.meta.url));
const MAX_APK_SIZE = 200 * 1024 * 1024; // 200 MB, cùng giới hạn với multer ở routes/updateapp.js
let stopScheduler = () => {};
let stopKeepAlive = () => {};
let schemaReady = false;
app.disable("x-powered-by");
app.set("trust proxy", 1);
app.use((req, res, next) => {
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  next();
});
app.use(express.json({ limit: "64kb", strict: true }));

// Đảm bảo thư mục lưu file APK cập nhật tồn tại trước khi nhận request.
mkdir(appUpdateUploadDir, { recursive: true }).catch((error) => {
  console.error("app_update_upload_dir_failed", { dir: appUpdateUploadDir, code: error?.code ?? "unknown" });
});

app.get("/", (_req, res) => res.json({ service: "POP AI API", version: "mobile/v1" }));
app.get("/manus-routes.json", (_req, res) => res.sendFile(routeManifestPath));
app.get("/healthz", async (_req, res) => {
  if (!schemaReady) return res.status(503).json({ status: "starting" });
  try {
    await query("SELECT 1");
    return res.status(200).json({ status: "ok", database: "connected" });
  } catch {
    return res.status(503).json({ status: "unavailable", database: "disconnected" });
  }
});
// Nhạc nền tập trung: lưu ở backend để app Android không phải đóng gói file ~28 MB.
// sendFile hỗ trợ Range/ETag nên MediaPlayer tua và stream từng đoạn được.
app.get("/media/focus-music.mp3", (_req, res, next) => {
  res.setHeader("Cache-Control", "public, max-age=86400");
  res.sendFile("focus-music.mp3", { root: mediaDir, dotfiles: "ignore", acceptRanges: true }, (error) => {
    if (error && !res.headersSent) next(error.code === "ENOENT" ? undefined : error);
  });
});
// Phục vụ file APK cập nhật đã admin tải lên (chỉ đọc, không ghi file mới qua đường dẫn này).
app.get("/media/app-updates/:fileName", (_req, res, next) => {
  const { fileName } = _req.params;
  if (!/^[A-Za-z0-9._-]+$/.test(fileName)) {
    return res.status(400).json({ message: "Tên file không hợp lệ." });
  }
  res.setHeader("Cache-Control", "public, max-age=86400");
  res.setHeader("Content-Disposition", `attachment; filename="${fileName}"`);
  res.sendFile(fileName, { root: appUpdateUploadDir, dotfiles: "ignore", acceptRanges: true }, (error) => {
    if (error && !res.headersSent) next(error.code === "ENOENT" ? undefined : error);
  });
});
// Trang web quản trị dành cho giáo viên (mật khẩu admin -> đăng nhập/đăng ký giáo viên -> dashboard lớp).
app.use("/admin", (_req, res, next) => {
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; " +
    "base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
  );
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
}, express.static(adminDir, { index: "index.html", dotfiles: "ignore" }));

// Trang admin hệ thống (thời khóa biểu theo lớp): tách riêng khỏi trang giáo viên, đăng nhập bằng SYSTEM_ADMIN_PASSWORD.
app.use("/sysadmin", (_req, res, next) => {
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; " +
    "base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
  );
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
}, express.static(sysadminDir, { index: "index.html", dotfiles: "ignore" }));

// Trang adminbot: xem tài khoản bot và sinh dữ liệu học tập giả để kiểm thử app.
app.use("/adminbot", (_req, res, next) => {
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; " +
    "base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
  );
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
}, express.static(adminbotDir, { index: "index.html", dotfiles: "ignore" }));

// Trang thông báo cập nhật app: admin bấm nút để báo người dùng có phiên bản mới (mở App Hub khi nhấn thông báo).
app.use("/updateapp", (_req, res, next) => {
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; " +
    "base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
  );
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
}, express.static(updateAppDir, { index: "index.html", dotfiles: "ignore" }));

// Trang phụ huynh: xem số liệu tổng hợp của con sau khi liên kết bằng mã do học sinh tạo.
app.use("/parent", (_req, res, next) => {
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; " +
    "base-uri 'none'; form-action 'none'; frame-ancestors 'none'"
  );
  res.setHeader("Referrer-Policy", "no-referrer");
  next();
}, express.static(parentDir, { index: "index.html", dotfiles: "ignore" }));

const requireSchema = (_req, res, next) => {
  if (!schemaReady) return res.status(503).json({ message: "Máy chủ đang khởi động. Vui lòng thử lại." });
  return next();
};
app.use("/api/mobile/v1", requireSchema);
app.use("/api/teacher/v1", requireSchema);
app.use("/api/admin/v1", requireSchema);
app.use("/api/adminbot/v1", requireSchema);
app.use("/api/updateapp/v1", requireSchema);
app.use("/api/parent/v1", requireSchema);
app.use("/api/zalo", requireSchema);
app.use("/api/mobile/v1/auth", authRoutes);
app.use("/api/teacher/v1", teacherRoutes);
app.use("/api/admin/v1", sysadminRoutes);
app.use("/api/adminbot/v1", adminbotRoutes);
app.use("/api/updateapp/v1", updateAppRoutes);
app.use("/api/parent/v1", parentRoutes);
app.use("/api/mobile/v1", parentLinkRoutes);
app.use("/api/mobile/v1", phoneOtpRoutes);
app.use("/api/zalo", zaloWebhookRouter);
app.use("/api/mobile/v1", classroomRoutes);
app.use("/api/mobile/v1", popRoutes);
app.use((_req, res) => res.status(404).json({ message: "Không tìm thấy API." }));
app.use((error, req, res, _next) => {
  if (res.headersSent) return;
  if (error?.type === "entity.too.large") {
    return res.status(413).json({ message: "Dữ liệu gửi lên vượt quá giới hạn." });
  }
  if (error?.type === "entity.parse.failed") {
    return res.status(400).json({ message: "JSON request không hợp lệ." });
  }
  // Lỗi từ multer (file quá lớn, file không hợp lệ, v.v.).
  if (error?.code && /^LIMIT|^Multer/.test(String(error.code))) {
    const msg =
      error.code === "LIMIT_FILE_SIZE"
        ? `File quá lớn (tối đa ${Math.round(MAX_APK_SIZE / 1024 / 1024)} MB).`
        : error.message || "File upload không hợp lệ.";
    return res.status(400).json({ message: msg });
  }
  const status = Number.isInteger(error?.status) ? error.status : 500;
  console.error("request_failed", { path: req.path, status, code: error?.code ?? "application_error" });
  // Lỗi 5xx chỉ lộ message khi chủ động đánh dấu expose (ví dụ lỗi dịch vụ AI đã được viết sẵn tiếng Việt).
  const showMessage = status < 500 || error?.expose === true;
  return res.status(status).json({
    message: showMessage ? error.message : "Máy chủ tạm thời gặp sự cố. Vui lòng thử lại."
  });
});

const server = app.listen(port, "0.0.0.0", () => {
  console.log(`POP AI API listening on port ${port}`);
  stopKeepAlive = startKeepAlive();
  if (!process.env.AI_API_KEY) {
    console.warn("ai_startup_check_skipped", { code: "ai_not_configured" });
    return;
  }
  checkAiConnection()
    .then((result) => console.log("ai_startup_check_ok", result))
    .catch((error) => console.error("ai_startup_check_failed", {
      code: error?.code ?? "ai_check_failed",
      provider: error?.aiProvider ?? "unknown",
      model: error?.aiModel ?? "unknown",
      providerCode: error?.providerCode ?? null,
      providerMessage: error?.providerMessage ?? null
    }));
});

runMigrations()
  .then(() => {
    schemaReady = true;
    console.log("POP AI API database schema ready");
    stopScheduler = startTimetableScheduler();
  })
  .catch(async (error) => {
    console.error("startup_migration_failed", { code: error?.code ?? "database_migration_error" });
    server.close();
    await pool.end().catch(() => {});
    process.exitCode = 1;
  });

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.on(signal, () => {
    stopScheduler();
    stopKeepAlive();
    server.close(async () => {
      await pool.end().catch(() => {});
      process.exit(0);
    });
  });
}
