import Redis from "ioredis";
import { sendOutboundMessage } from "./outbound-message.mjs";

const gatewayUrl = process.env.GATEWAY_HTTP_URL
  || process.env.GATEWAY_WS_URL?.replace(/^ws:/, "http:").replace(/^wss:/, "https:")
  || "http://openclaw-openclaw-gateway-1:18789";
const token = process.env.GATEWAY_TOKEN;
const redisUrl = process.env.REDIS_URL || "redis://peringatan-redis:6379";
const pollInterval = Number(process.env.OUTBOUND_POLL_MS || 2000);
const stream = "openclaw:outbound:v2";
const cursorKey = `${stream}:cursor`;
const deliveryReceiptSeconds = 7 * 24 * 60 * 60;

async function pollOutbound(redis, cursor) {
  const events = await redis.xread("COUNT", 50, "STREAMS", stream, cursor);
  for (const [id, fields] of events?.[0]?.[1] ?? []) {
    const message = Object.fromEntries(fields.flatMap((key, index) => index % 2 ? [] : [[key, fields[index + 1]]]));
    const targets = new Set((message.target ?? "").split(",").map((target) => target.trim()).filter(Boolean));
    if (message.text) {
      for (const target of targets) {
        const deliveryKey = `${stream}:sent:${id}:${target}`;
        if (await redis.exists(deliveryKey)) continue;
        await sendOutboundMessage({ gatewayUrl, token, target, text: message.text, idempotencyKey: deliveryKey });
        await redis.set(deliveryKey, "1", "EX", deliveryReceiptSeconds);
      }
    }
    await redis.set(cursorKey, id);
  }
}

async function main() {
  if (!token) throw new Error("GATEWAY_TOKEN is required for WhatsApp delivery");
  const redis = new Redis(redisUrl);
  while (true) {
    try {
      const cursor = await redis.get(cursorKey);
      await pollOutbound(redis, cursor ?? "0");
    } catch (error) {
      console.error("[openclaw-bridge] outbound delivery failed:", error.message);
    }
    await new Promise((resolve) => setTimeout(resolve, pollInterval));
  }
}

main().catch((error) => {
  console.error("[openclaw-bridge] startup failed:", error.message);
  process.exit(1);
});
