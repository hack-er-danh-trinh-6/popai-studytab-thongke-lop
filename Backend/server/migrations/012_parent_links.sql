-- Liên kết phụ huynh - học sinh. Học sinh tạo mã dùng một lần trong app, phụ huynh nhập mã để xem số liệu tổng hợp của con.
-- Mã chỉ lưu dạng băm; hết hạn sau 10 phút.
CREATE TABLE IF NOT EXISTS pop_parent_link_codes (
  code_hash TEXT PRIMARY KEY,
  student_id UUID NOT NULL REFERENCES pop_users(id) ON DELETE CASCADE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS pop_parent_link_codes_student_idx ON pop_parent_link_codes(student_id);

-- Chính bảng này là nhật ký liên kết: created_at (khi liên kết), revoked_at/revoked_by (khi hủy và ai hủy).
CREATE TABLE IF NOT EXISTS pop_parent_links (
  id UUID PRIMARY KEY,
  parent_id UUID NOT NULL REFERENCES pop_users(id) ON DELETE CASCADE,
  student_id UUID NOT NULL REFERENCES pop_users(id) ON DELETE CASCADE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  revoked_at TIMESTAMPTZ,
  revoked_by UUID REFERENCES pop_users(id) ON DELETE SET NULL,
  CHECK (parent_id <> student_id)
);
CREATE UNIQUE INDEX IF NOT EXISTS pop_parent_links_active_uidx
  ON pop_parent_links(parent_id, student_id) WHERE revoked_at IS NULL;
CREATE INDEX IF NOT EXISTS pop_parent_links_student_idx
  ON pop_parent_links(student_id) WHERE revoked_at IS NULL;
