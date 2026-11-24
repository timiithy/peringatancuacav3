const BACKEND_URL = process.env.BACKEND_WEBHOOK_URL || "http://peringatan-backend:3000/api/openclaw/webhook";
const REPORT_COMMAND = /^(?:!(?:lapor|peringatan)|(?:(?:aku|saya|kami|kita)\s+)?(?:(?:mau|ingin|mohon|hendak|minta|izin|ijin)\s+)?(?:lapor(?:kan)?|melaporkan))\b/i;

export async function dispatchCoastalReport(event, context) {
  if ((context.channelId || event.channel)?.toLowerCase() !== "whatsapp") return;
  const text = event.content?.trim() || event.body?.trim();
  if (!text) return;
  const senderId = context.senderId || event.senderId || null;
  const sessionChat = (context.sessionKey || event.sessionKey)?.match(/:(?:group|direct):([^:]+)$/)?.[1];
  const chatId = context.conversationId || sessionChat || (!event.isGroup ? senderId : null);
  const token = process.env.OPENCLAW_WEBHOOK_TOKEN;

  try {
    if (!token || !chatId) throw new Error("Missing coastal reporting gateway configuration or chat ID");
    const response = await fetch(BACKEND_URL, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({
        direction: "incoming", from: senderId || chatId, chatId, senderId, text,
        messageId: event.messageId || context.messageId, timestamp: event.timestamp, replyMode: "inline",
      }),
      signal: AbortSignal.timeout(43_000),
    });
    if (!response.ok) throw new Error(`Coastal reporting backend returned HTTP ${response.status}`);
    const result = await response.json();
    if (result.success !== true) throw new Error("Invalid coastal reporting response");
    if (result.handled === true) return { handled: true, ...(result.reply && { text: result.reply }) };
  } catch (error) {
    const command = text.normalize("NFKC").replace(/@\d+\s*/, "").trim().replace(/^(?:halo|hai|permisi)[,\s]+/i, "");
    if (REPORT_COMMAND.test(command)) {
      const quote = text.slice(0, 1500).split(/\r?\n/).map((line) => `> ${line}`).join("\n");
      return { handled: true, text: `${quote}\n\nLayanan laporan dan peringatan sedang tidak dapat diakses. Silakan coba lagi.` };
    }
  }
}

export default {
  id: "coastal-report-dispatch",
  name: "Coastal report dispatch",
  description: "Routes WhatsApp coastal reports to the reporting backend.",
  register(api) {
    api.on("before_dispatch", dispatchCoastalReport, { timeoutMs: 45_000 });
  },
};
