-- Thời điểm gần nhất tài khoản gọi API (app mở, đồng bộ hoặc kiểm tra thông báo nền).
-- Giáo viên dùng để nhận biết học sinh lâu không mở app (có thể đã gỡ app).
ALTER TABLE pop_users ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ;
