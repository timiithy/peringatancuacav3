import { afterEach, expect, mock, test } from "bun:test";
import plugin, { dispatchCoastalReport } from "./index.mjs";

const originalFetch = globalThis.fetch;
const originalToken = process.env.OPENCLAW_WEBHOOK_TOKEN;
const context = {
  channelId: "whatsapp", conversationId: "120363400000000000@g.us", senderId: "628123456789@s.whatsapp.net",
};
const event = { content: "Aku mau lapor ombak besar di Pantai Samas", messageId: "original-wa-id", timestamp: 1_800_000_000_000 };

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalToken === undefined) delete process.env.OPENCLAW_WEBHOOK_TOKEN;
  else process.env.OPENCLAW_WEBHOOK_TOKEN = originalToken;
});

test("claims the WhatsApp report and returns exactly the backend reply", async () => {
  const on = mock(() => {});
  plugin.register({ on });
  expect(on).toHaveBeenCalledWith("before_dispatch", dispatchCoastalReport, { timeoutMs: 45_000 });

  process.env.OPENCLAW_WEBHOOK_TOKEN = "test-dispatch-token";
  const reply = `> ${event.content}\n\nLaporan tercatat.`;
  globalThis.fetch = mock(async (_url, options) => {
    expect(new Headers(options.headers).get("authorization")).toBe("Bearer test-dispatch-token");
    expect(JSON.parse(options.body)).toMatchObject({
      text: event.content, messageId: event.messageId, timestamp: event.timestamp,
      chatId: context.conversationId, senderId: context.senderId, replyMode: "inline",
    });
    return Response.json({ success: true, handled: true, reply });
  });
  expect(await dispatchCoastalReport(event, context)).toEqual({ handled: true, text: reply });
});

test("duplicates are silently claimed and backend errors give a fixed failure reply", async () => {
  process.env.OPENCLAW_WEBHOOK_TOKEN = "test-dispatch-token";
  globalThis.fetch = mock(async () => Response.json({ success: true, handled: true, duplicate: true }));
  expect(await dispatchCoastalReport(event, context)).toEqual({ handled: true });

  globalThis.fetch = mock(async () => new Response("", { status: 503 }));
  expect(await dispatchCoastalReport(event, context)).toMatchObject({ handled: true, text: expect.stringContaining("tidak dapat diakses") });
  expect(await dispatchCoastalReport({ content: "Selamat pagi" }, context)).toBeUndefined();
});
