import { afterEach, beforeEach, expect, mock, test } from "bun:test";
import { Hono } from "hono";

const replies: string[] = [];
const logged: Record<string, string>[] = [];
const redisValues = new Map<string, string>();
const redisExpiries = new Map<string, number>();
let redisNow = 0;
const headers = { "content-type": "application/json", authorization: "Bearer test-gateway-token" };
mock.module("../config", () => ({ OPENCLAW_WEBHOOK_TOKEN: "test-gateway-token", REPORTER_HMAC_SECRET: "test-reporter-secret-at-least-32-characters", DATABASE_URL: "sqlite://:memory:" }));
mock.module("../lib/redis", () => ({ redis: {
  xAdd: async (_key: string, _id: string, fields: Record<string, string>) => { logged.push(fields); return "0-0"; },
  get: async (key: string) => (redisExpiries.get(key) ?? Infinity) <= redisNow ? null : redisValues.get(key) ?? null,
  del: async (key: string) => Number(redisValues.delete(key)),
  set: async (key: string, token: string, options?: { NX?: boolean; EX?: number }) => {
    if (options?.NX && redisValues.has(key)) return null;
    redisValues.set(key, token);
    if (options?.EX !== undefined) redisExpiries.set(key, redisNow + options.EX);
    return "OK";
  },
  eval: async (_script: string, { keys, arguments: [token, , mode, reply, , , outcome, stored, nextDraft] }: {
    keys: [string, string, string?, string?]; arguments: string[];
  }) => {
    if (keys.length === 3) {
      const [commandKey, draftKey, lockKey] = keys;
      if (redisValues.get(draftKey) !== mode || redisValues.has(commandKey) || redisValues.has(lockKey!)) return 0;
      redisValues.set(commandKey, token!);
      redisValues.set(lockKey!, token!);
      return 1;
    }
    if (redisValues.get(keys[0]) !== token) return 0;
    if (mode === "queue") replies.push(reply!);
    const [, , draftKey, lockKey] = keys;
    if (draftKey && lockKey && redisValues.get(lockKey) === token) {
      if (redisValues.get(draftKey) === stored) {
        if (outcome === "complete") redisValues.delete(draftKey);
        if (outcome === "clarify") redisValues.set(draftKey, nextDraft!);
      }
      redisValues.delete(lockKey);
    }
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
  redisExpiries.clear();
  redisNow = 0;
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

test.each(["waktu=sekarang", "sekarang", "1 jam yang lalu"])("WhatsApp requires an original message timestamp for %s", async (time) => {
  await app.request("/api/openclaw/webhook", { method: "POST", headers, body: JSON.stringify({ direction: "incoming", from: "fisherman", text: `!lapor lampuuk peralihan angin ${time}` }) });
  expect(urls[0]!.searchParams.has("observed_at")).toBe(false);
  expect(replies[0]).toContain("misalnya sekarang atau 1 jam yang lalu");
});

test("typed WhatsApp defaults to the message time only when the observation time is omitted", async () => {
  const timestamp = Date.parse("2026-10-15T08:00:00+07:00");
  const report = "!lapor ombak besar di pantai samas";
  await incoming(report, { timestamp: timestamp / 1000 });
  expect(urls[0]!.searchParams.get("created_at_client")).toBe(String(timestamp));
  expect(urls[0]!.searchParams.get("observed_at")).toBe(String(timestamp));
  await incoming(report);
  await incoming(`${report} waktu=tidak-jelas`, { timestamp });
  await incoming(`${report} kemarin`, { timestamp });
  expect(urls.slice(1).map((url) => url.searchParams.get("observed_at"))).toEqual([null, null, null]);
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

test.each([["waktu=sekarang", 0], ["sekarang", 0], ["1 jam yang lalu", 3_600_000]])("typed WhatsApp %s uses the original message time", async (time, offset) => {
  const timestamp = Date.parse("2026-10-15T08:00:00+07:00");
  await app.request("/api/openclaw/webhook", { method: "POST", headers, body: JSON.stringify({ direction: "incoming", from: "fisherman", timestamp, text: `!lapor ombak besar di pantai samas ${time}` }) });
  expect(urls[0]!.searchParams.get("created_at_client")).toBe(String(timestamp));
  expect(urls[0]!.searchParams.get("observed_at")).toBe(String(timestamp - offset));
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

test.each([
  { report: "!lapor ombak besar", answer: "Pantai Samas", question: "nama pantainya", offset: 0 },
  { report: "!lapor Samas 1 jam yang lalu", answer: "Ombak besar", question: "tanda alam yang terlihat", offset: 3_600_000 },
])("a plain answer completes the report missing $question", async ({ report, answer, question, offset }) => {
  const timestamp = Date.parse("2026-10-15T08:00:00+07:00");
  const prompt = await incoming(report, { timestamp, messageId: "draft-1", replyMode: "inline" });
  expect(await prompt.json()).toMatchObject({ reply: expect.stringContaining(`Balas dengan ${question} saja`) });
  expect(urls).toHaveLength(0);

  const responses = await Promise.all(["answer-1", "answer-2"].map(async (messageId) =>
    (await incoming(answer, { timestamp: timestamp + 5000, messageId, replyMode: "inline" })).json() as Promise<{ reply?: string }>));
  expect(responses.filter((response) => response.reply)).toHaveLength(1);
  expect(urls).toHaveLength(1);
  expect(Object.fromEntries(urls[0]!.searchParams)).toMatchObject({
    beach_location: "pantai_samas", lik_codes: "Wn-4", message_id: "draft-1",
    created_at_client: String(timestamp), observed_at: String(timestamp - offset),
  });
});

test("T11 asks about a vague sign and records only the clarified observation", async () => {
  await incoming("!lapor langitnya aneh di Pantai Depok", { messageId: "vague-sky" });
  expect(replies[0]).toContain("Bisa jelaskan apa yang terlihat pada bagian “langit aneh”?");
  expect(replies[0]).toContain("Balas dengan tanda alam yang terlihat saja.");
  expect(replies[0]).not.toContain("tag bot");
  expect(urls).toHaveLength(0);

  await incoming("Langit mendung", { messageId: "sky-answer" });
  expect(urls).toHaveLength(1);
  expect(Object.fromEntries(urls[0]!.searchParams)).toMatchObject({
    beach_location: "pantai_depok", lik_codes: "Wn-8", message_id: "vague-sky",
  });
});

test("T12 retains the clear sign in a conversational group report and submits both signs once", async () => {
  const timestamp = Date.parse("2026-10-15T08:00:00+07:00");
  const chatId = "120363406080394106@g.us";
  await incoming("Aku melihat ombak besar dan airnya terlihat aneh di Pantai Depok", { chatId, timestamp, messageId: "mixed-signs" });
  expect(replies[0]).toContain("Ombak besar (Wn-4). Laporan masih tertunda.");
  expect(replies[0]).toContain("“air terlihat aneh”");
  expect(replies[0]).toContain("Jika membalas dengan teks di grup, tag bot.");
  expect(urls).toHaveLength(0);

  await incoming("Airnya masih aneh", { chatId, timestamp: timestamp + 1000, messageId: "still-vague" });
  expect(replies[1]).toContain("Ombak besar (Wn-4). Laporan masih tertunda.");
  expect(replies[1]).toContain("“air masih aneh”");
  expect(replies[1]).toContain("Jika membalas dengan teks di grup, tag bot.");
  expect(urls).toHaveLength(0);

  const answer = { chatId, timestamp: timestamp + 2000, messageId: "mixed-answer" };
  await incoming("Aku melihat ombaknya tinggi dan petir", answer);
  await incoming("Aku melihat ombaknya tinggi dan petir", answer);
  expect(urls).toHaveLength(1);
  expect(Object.fromEntries(urls[0]!.searchParams)).toMatchObject({
    beach_location: "pantai_depok", lik_codes: "Wn-4,Wn-3", message_id: "mixed-signs",
    created_at_client: String(timestamp), observed_at: String(timestamp),
  });
});

test("a direct conversational report can ask for the missing beach", async () => {
  await incoming("Terlihat ombak besar", { messageId: "conversational-draft" });
  expect(replies[0]).toContain("Balas dengan nama pantainya saja.");
  expect(urls).toHaveLength(0);

  const question = await incoming("Apa benar di Pantai Depok?", { messageId: "conversational-question" });
  expect(await question.json()).toMatchObject({ handled: false });
  expect(urls).toHaveLength(0);

  await incoming("Pantai Depok", { messageId: "conversational-beach" });
  expect(urls).toHaveLength(1);
  expect(Object.fromEntries(urls[0]!.searchParams)).toMatchObject({
    beach_location: "pantai_depok", lik_codes: "Wn-4", message_id: "conversational-draft",
  });
});

test("an incomplete report with both details missing requires a full resend", async () => {
  await incoming("!lapor Wn-4", { messageId: "first" });
  const bothMissing = await incoming("!lapor", { messageId: "second", replyMode: "inline" });
  expect(await bothMissing.json()).toMatchObject({ reply: expect.stringContaining("Kirim ulang laporan dengan detailnya.") });
  const answer = await incoming("Pantai Samas", { messageId: "answer" });
  expect(await answer.json()).toMatchObject({ handled: false });
  expect(urls).toHaveLength(0);
});

test("a pending report is scoped to the reporter and chat and expires", async () => {
  const chat = { chatId: "120363406080394106@g.us" };
  await incoming("!lapor ombak besar", { ...chat, messageId: "group-draft" });
  const cases = [
    { ...chat, from: "628999999999@c.us", messageId: "other-person" },
    { messageId: "other-chat" },
  ];
  for (const extra of cases) {
    expect(await (await incoming("Pantai Samas", extra)).json()).toMatchObject({ handled: false });
  }
  redisNow += 5 * 60;
  expect(await (await incoming("Pantai Samas", { ...chat, messageId: "expired" })).json()).toMatchObject({ handled: false });
  expect(urls).toHaveLength(0);
});

test("the reporter can resend an answer after a submission error", async () => {
  await incoming("!lapor ombak besar", { messageId: "retry-draft" });
  const submit = globalThis.fetch;
  globalThis.fetch = mock(async () => new Response(null, { status: 502 })) as unknown as typeof fetch;
  const failed = await incoming("Pantai Samas", { messageId: "failed-answer", replyMode: "inline" });
  expect(await failed.json()).toMatchObject({ reply: expect.stringContaining("pemrosesan gagal") });
  globalThis.fetch = submit;
  await incoming("Pantai Samas", { messageId: "retry-answer" });
  expect(urls).toHaveLength(1);
  expect(urls[0]!.searchParams.get("message_id")).toBe("retry-draft");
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
