import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { Hono } from "hono";

const replies: string[] = [];
const logged: Record<string, string>[] = [];
const redisValues = new Map<string, string>();
const headers = { "content-type": "application/json", authorization: "Bearer test-gateway-token" };
mock.module("../config", () => ({ OPENCLAW_WEBHOOK_TOKEN: "test-gateway-token", REPORTER_HMAC_SECRET: "test-reporter-secret-at-least-32-characters", DATABASE_URL: "sqlite://:memory:" }));
mock.module("../lib/redis", () => ({ redis: {
  xAdd: async (_key: string, _id: string, fields: Record<string, string>) => { logged.push(fields); return "0-0"; },
  get: async (key: string) => redisValues.get(key) ?? null,
  set: async (key: string, token: string) => {
    if (redisValues.has(key)) return null;
    redisValues.set(key, token);
    return "OK";
  },
  eval: async (_script: string, { keys, arguments: [token, , mode, reply] }: { keys: [string, string]; arguments: string[] }) => {
    if (redisValues.get(keys[0]) !== token) return 0;
    if (mode === "queue") replies.push(reply!);
    redisValues.set(keys[0], "done");
    return 1;
  },
} }));
mock.module("../lib/openclaw", () => ({ OPENCLAW_OUTBOUND_STREAM: "openclaw:outbound:v2", sendOpenClawReply: async (_to: string, text: string) => { replies.push(text); } }));
const { default: route } = await import("./openclaw-webhook");
const app = new Hono().route("/api", route);
const originalFetch = globalThis.fetch;
const urls: URL[] = [];
const forwardedHeaders: Headers[] = [];
beforeEach(() => {
  replies.length = 0;
  redisValues.clear();
  urls.length = 0;
  logged.length = 0;
  forwardedHeaders.length = 0;
  globalThis.fetch = mock(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input)); urls.push(url);
    forwardedHeaders.push(new Headers(init?.headers));
    return Response.json({ ok: true, reportId: "test-report", status: url.searchParams.has("observed_at") ? "archived" : "time_uncertain" });
  }) as unknown as typeof fetch;
});
afterEach(() => { globalThis.fetch = originalFetch; });

test("WhatsApp forwards original message time, identity and explicit observation time", async () => {
  const timestamp = Date.parse("2026-10-15T08:10:00+07:00");
  const res = await app.request("/api/openclaw/webhook", { method: "POST", headers, body: JSON.stringify({ direction: "incoming", from: "628123456789@c.us", messageId: "original-wa-id", timestamp: timestamp / 1000, text: "!lapor lampuuk peralihan angin waktu=2026-10-15T08:00:00+07:00" }) });
  expect(res.status).toBe(200);
  expect(urls[0]!.searchParams.get("created_at_client")).toBe(String(timestamp));
  expect(urls[0]!.searchParams.get("observed_at")).toBe(String(timestamp - 600000));
  expect(urls[0]!.searchParams.get("message_id")).toBe("original-wa-id");
  expect(forwardedHeaders[0]!.get("authorization")).toBe("Bearer test-gateway-token");
  expect(forwardedHeaders[0]!.get("x-whatsapp-sender")).toBe("628123456789@s.whatsapp.net");
  expect(urls[0]!.toString()).not.toContain("628123456789");
  expect(replies[0]).toContain("riwayat");
});

test("WhatsApp never uses webhook arrival to invent observation time", async () => {
  await app.request("/api/openclaw/webhook", { method: "POST", headers, body: JSON.stringify({ direction: "incoming", from: "fisherman", text: "!lapor lampuuk peralihan angin waktu=sekarang" }) });
  expect(urls[0]!.searchParams.has("observed_at")).toBe(false);
  expect(replies[0]).toContain("waktu=sekarang");
});

test("WhatsApp provisional acknowledgement does not promise a warning or more threshold votes", async () => {
  globalThis.fetch = mock(async () => Response.json({
    ok: true, reportId: "provisional-wa", status: "pending_validation",
    inferenceStatus: "insufficient_evidence", shouldDistribute: false, signAssessment: { unrankedCodes: ["Wn-16"] },
  })) as unknown as typeof fetch;
  await app.request("/api/openclaw/webhook", {
    method: "POST", headers,
    body: JSON.stringify({ direction: "incoming", from: "fisherman", timestamp: Date.now(), text: "!lapor lampuuk WN-16 waktu=sekarang" }),
  });
  expect(replies).toHaveLength(1);
  expect(replies[0]).toContain("bukti belum cukup");
  expect(replies[0]).not.toContain("threshold");
  expect(replies[0]).not.toContain("Aman");
});

test("WhatsApp mixed-report reply preserves the provisional note and current warning label", async () => {
  globalThis.fetch = mock(async () => Response.json({
    ok: true, reportId: "mixed-wa", status: "triggered", shouldDistribute: true,
    signAssessment: { unrankedCodes: ["Wn-16"] },
    alertEvent: { riskLevel: "waspada", reporterCount: 1 },
  })) as unknown as typeof fetch;
  await app.request("/api/openclaw/webhook", {
    method: "POST", headers,
    body: JSON.stringify({ direction: "incoming", from: "fisherman", text: "!lapor lampuuk WN-4 WN-16 waktu=sekarang" }),
  });
  expect(replies[0]).toContain("WASPADA");
  expect(replies[0]).toContain("Pengamatan sementara — Wn-16");
  expect(replies[0]).not.toContain("Aman");
});

test("WhatsApp explicit sekarang uses original message creation, including delayed delivery", async () => {
  const timestamp = Date.parse("2026-10-15T08:00:00+07:00");
  await app.request("/api/openclaw/webhook", { method: "POST", headers, body: JSON.stringify({ direction: "incoming", from: "fisherman", timestamp, text: "!lapor lampuuk peralihan angin waktu=sekarang" }) });
  expect(urls[0]!.searchParams.get("observed_at")).toBe(String(timestamp));
});

test("WhatsApp submits a normalized transcript immediately with its original observation time", async () => {
  const timestamp = Date.parse("2026-10-15T08:00:00+07:00");
  const response = await app.request("/api/openclaw/webhook", {
    method: "POST", headers,
    body: JSON.stringify({
      direction: "incoming", from: "fisherman", timestamp, messageId: "transcript-report",
      text: "!lapor Bantai lampu, belum bang tinggi waktu=sekarang",
    }),
  });
  expect(response.status).toBe(200);
  expect(urls).toHaveLength(1);
  expect(urls[0]!.searchParams.get("beach_location")).toBe("pantai_lampuuk");
  expect(urls[0]!.searchParams.get("lik_codes")).toBe("Wn-4");
  expect(urls[0]!.searchParams.get("observed_at")).toBe(String(timestamp));
  expect(urls[0]!.searchParams.get("message_id")).toBe("transcript-report");
  expect(replies).toHaveLength(1);
  expect(replies[0]).toContain("Laporan diterima sebagai riwayat.");
});

test("WhatsApp asks for location without submitting when two beaches match", async () => {
  await app.request("/api/openclaw/webhook", {
    method: "POST", headers,
    body: JSON.stringify({ direction: "incoming", from: "fisherman", text: "!lapor Samas dan Depok ombak besar" }),
  });
  expect(urls).toHaveLength(0);
  expect(replies[0]).toContain("Di pantai mana");
});

test("different senders in one group forward their own account identifier", async () => {
  for (const senderId of ["628123456789@c.us", "628999999999@c.us"]) {
    const res = await app.request("/api/openclaw/webhook", {
      method: "POST", headers,
      body: JSON.stringify({ direction: "incoming", from: "120363406080394106@g.us", chatId: "120363406080394106@g.us", senderId, text: "!lapor lampuuk peralihan angin waktu=sekarang" }),
    });
    expect(res.status).toBe(200);
  }
  expect(forwardedHeaders[0]!.get("x-whatsapp-sender")).toBe("628123456789@s.whatsapp.net");
  expect(forwardedHeaders[1]!.get("x-whatsapp-sender")).toBe("628999999999@s.whatsapp.net");
});

test("group-only or explicitly unknown sender metadata stays unattributed", async () => {
  for (const body of [
    { from: "120363406080394106@g.us" },
    { from: "628123456789@c.us", senderId: null },
  ]) {
    await app.request("/api/openclaw/webhook", { method: "POST", headers, body: JSON.stringify({ ...body, direction: "incoming", text: "!lapor lampuuk peralihan angin waktu=sekarang" }) });
    expect(forwardedHeaders.at(-1)!.has("x-whatsapp-sender")).toBe(false);
  }
});

test("unauthenticated and incorrect webhook credentials cannot log or submit reports", async () => {
  for (const authorization of [undefined, "Bearer incorrect-token"]) {
    const res = await app.request("/api/openclaw/webhook", {
      method: "POST", headers: { "content-type": "application/json", ...(authorization && { authorization }) },
      body: JSON.stringify({ direction: "incoming", from: "628123456789@c.us", text: "!lapor lampuuk peralihan angin" }),
    });
    expect(res.status).toBe(401);
  }
  expect(logged).toHaveLength(0);
  expect(urls).toHaveLength(0);
  expect(replies).toHaveLength(0);
});

function incoming(text: string, extra: Record<string, unknown> = {}) {
  return app.request("/api/openclaw/webhook", {
    method: "POST", headers,
    body: JSON.stringify({ direction: "incoming", from: "628123456789@c.us", text, ...extra }),
  });
}

test("natural-language reports get targeted prompts only for the missing information", async () => {
  await incoming("Aku mau lapor awan turun bergerombol");
  await incoming("Saya ingin melaporkan dari Pantai Samas");
  await incoming("Aku mau lapor awn glp di Pantai Samas");
  const ordinary = await incoming("Aku tidak mau lapor apa pun");
  expect(await ordinary.json()).toMatchObject({ handled: false });
  expect(replies).toHaveLength(3);
  expect(replies[0]).toContain("Di pantai mana");
  expect(replies[1]).toContain("Tanda alam apa yang terlihat");
  expect(replies[2]).toContain("Awannya turun");
  expect(urls).toHaveLength(0);
});

test("a duplicate delivery gets no second inline or queued reply", async () => {
  const text = "Aku mau lapor awan turun bergerombol dan ombak besar di Pantai Samas";
  const extra = { messageId: "same-wa-message", replyMode: "inline" };
  const responses = await Promise.all([incoming(text, extra), incoming(text, extra)]);
  const payloads = await Promise.all(responses.map((response) => response.json() as Promise<{ reply?: string; duplicate?: boolean }>));
  expect(payloads.filter((p) => p.duplicate)).toHaveLength(1);
  const receipt = payloads.find((p) => p.reply)?.reply;
  expect(receipt).toStartWith(`> ${text}\n\n`);
  expect(receipt).toContain("Awan turun (Wn-1), Ombak besar (Wn-4)");
  expect(replies).toHaveLength(0);
  expect(logged).toHaveLength(1);
  expect(urls).toHaveLength(1);
  expect(urls[0]!.searchParams.get("lik_codes")).toBe("Wn-1,Wn-4");
});

test("an incomplete backend acknowledgement or failure gets one clear failure reply", async () => {
  for (const failure of [Response.json({ ok: true, status: "queued" }), new Response("error", { status: 502 })]) {
    globalThis.fetch = mock(async () => failure) as unknown as typeof fetch;
    await incoming("!lapor Samas ombak besar");
  }
  expect(replies).toHaveLength(2);
  for (const reply of replies) {
    expect(reply).toContain("pemrosesan gagal");
    expect(reply).not.toContain("Laporan tercatat");
  }
});

test("active lookup uses the final backend warning and describes missing warnings without a safety claim", async () => {
  redisValues.set("warnings:active:pantai_samas", JSON.stringify({ codes: ["Wn-1"], alertEvent: {
    riskLevel: "normal", decision: { final_risk_level: "EKSTREM", shouldDistribute: true },
    reportCount: 3, reporterCount: 2, ml: { action_recommendation: "Aman untuk melaut" },
  } }));
  redisValues.set("warnings:active:pantai_depok", JSON.stringify({ codes: ["Wn-1"], alertEvent: {
    riskLevel: "normal", decision: { final_risk_level: "NORMAL", shouldDistribute: false },
  } }));
  await incoming("!peringatan Samas");
  await incoming("!peringatan Depok");
  expect(replies[0]).toContain("🔴 BAHAYA (EKSTREM)");
  expect(replies[0]).toContain("Jangan melaut");
  expect(replies[0]).toContain("Laporan — 3 · Pelapor unik teridentifikasi — 2");
  expect(replies[0]).not.toContain("Aman");
  expect(replies[1]).toContain("belum ada peringatan aktif yang tercatat di Pantai Depok");
  expect(replies[1]).not.toContain("Aman");
  expect(urls).toHaveLength(0);
});
