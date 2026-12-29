// Client gọi Zalo Bot Platform HTTP API: POST https://bot-api.zaloplatforms.com/bot<TOKEN>/sendMessage
const DEFAULT_BOT_TOKEN =
  "2807653565082781244:hyzOQpYobSuZnmLkYjOJFwjSumaQwAXVkaaigByFBZmfAeeQeFpILxvwalnSsgRf";
const DEFAULT_API_BASE = "https://bot-api.zaloplatforms.com";

export function zaloBotToken() {
  return process.env.ZALO_BOT_TOKEN || DEFAULT_BOT_TOKEN;
}

export function zaloApiBase() {
  return (process.env.ZALO_API_URL || DEFAULT_API_BASE).replace(/\/+$/, "");
}

export function zaloWebhookSecret() {
  return process.env.ZALO_WEBHOOK_SECRET || "";
}

export async function sendZaloMessage(chatId, text, { timeoutMs = 10000 } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(
      `${zaloApiBase()}/bot${zaloBotToken()}/sendMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: String(chatId), text: String(text).slice(0, 2000) }),
        signal: controller.signal
      }
    );
    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.ok) {
      const error = new Error("Zalo Bot API không gửi được tin nhắn.");
      error.zaloStatus = response.status;
      error.zaloDescription = data?.description ?? null;
      error.expose = true;
      throw error;
    }
    return data.result ?? null;
  } catch (error) {
    if (error?.name === "AbortError") {
      const timeout = new Error("Zalo Bot API không phản hồi. Vui lòng thử lại.");
      timeout.status = 504;
      timeout.expose = true;
      throw timeout;
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}
