-- Xác thực số điện thoại học sinh bằng OTP gửi qua Zalo Bot API.
-- Số điện thoại lưu dạng chuẩn 84xxxxxxxxx (không dấu +).
ALTER TABLE pop_users ADD COLUMN IF NOT EXISTS phone_number TEXT;
ALTER TABLE pop_users ADD COLUMN IF NOT EXISTS phone_verified_at TIMESTAMPTZ;
CREATE UNIQUE INDEX IF NOT EXISTS pop_users_phone_uidx
  ON pop_users(phone_number) WHERE phone_number IS NOT NULL AND phone_number <> '';

-- Liên kết số điện thoại với chat_id Zalo: học sinh nhắn số của mình cho bot,
-- webhook ghi lại chat_id để gửi OTP tới đúng cuộc trò chuyện đó.
CREATE TABLE IF NOT EXISTS pop_zalo_chats (
  phone TEXT PRIMARY KEY,
  chat_id TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS pop_phone_otps (
  id UUID PRIMARY KEY,
  user_id UUID NOT NULL REFERENCES pop_users(id) ON DELETE CASCADE,
  phone TEXT NOT NULL,
  code_hash TEXT NOT NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  consumed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS pop_phone_otps_user_idx
  ON pop_phone_otps(user_id, created_at DESC);
