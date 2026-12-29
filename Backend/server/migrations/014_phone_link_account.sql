-- Gắn liên kết Zalo với đúng tài khoản học sinh: mã liên kết sinh từ app (đang đăng nhập),
-- học sinh gửi mã cho bot Zalo để webhook biết chat_id thuộc tài khoản nào.
CREATE TABLE IF NOT EXISTS pop_phone_link_codes (
  code_hash TEXT PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES pop_users(id) ON DELETE CASCADE,
  phone TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS pop_phone_link_codes_user_idx ON pop_phone_link_codes(user_id);

-- Bỏ các liên kết cũ không xác định chủ tài khoản.
DELETE FROM pop_zalo_chats;
ALTER TABLE pop_zalo_chats ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES pop_users(id) ON DELETE CASCADE;
ALTER TABLE pop_zalo_chats ALTER COLUMN user_id SET NOT NULL;
CREATE INDEX IF NOT EXISTS pop_zalo_chats_user_idx ON pop_zalo_chats(user_id);
