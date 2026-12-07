import { expect, mock, test } from "bun:test";
import { Hono } from "hono";
import { eq } from "drizzle-orm";

process.env.DATABASE_URL = "sqlite://:memory:";
process.env.OPENCLAW_WEBHOOK_TOKEN = "test-whatsapp-flow";
process.env.REPORTER_HMAC_SECRET = "test-whatsapp-flow-secret-at-least-32-characters";
process.env.OPENCLAW_BROADCAST_GROUPS = "120363400000000000@g.us";

const values = new Map<string, string>();
const sets = new Map<string, Map<string, number>>();
const streams = new Map<string, Record<string, string>[]>();
mock.module("../lib/redis", () => ({ redis: {
	get: async (key: string) => values.get(key) ?? null,
	set: async (key: string, value: string, options?: { NX?: boolean }) => {
		if (options?.NX && values.has(key)) return null;
		values.set(key, value);
		return "OK";
	},
	del: async (key: string) => Number(values.delete(key) || sets.delete(key)),
	eval: async (_script: string, { keys, arguments: [token, , mode, , , , outcome, stored, nextDraft] }: {
		keys: [string, string?, string?, string?]; arguments: string[];
	}) => {
		const [key, replyStream, draftKey, draftLock] = keys;
		if (keys.length === 3 && replyStream && draftKey) {
			if (values.get(replyStream) !== mode || values.has(key) || values.has(draftKey)) return 0;
			values.set(key, token!);
			values.set(draftKey, token!);
			return 1;
		}
		if (values.get(key) !== token) return 0;
		if (keys.length === 1) return Number(values.delete(key));
		if (draftKey && draftLock && values.get(draftLock) === token) {
			if (values.get(draftKey) === stored) {
				if (outcome === "complete") values.delete(draftKey);
				if (outcome === "clarify") values.set(draftKey, nextDraft!);
			}
			values.delete(draftLock);
		}
		values.set(key, "done");
		return 1;
	},
	xAdd: async (key: string, _id: string, fields: Record<string, string>) => {
		if (!streams.has(key)) streams.set(key, []);
		streams.get(key)!.push(fields);
		return "0-0";
	},
	publish: async () => 1,
	zAdd: async (key: string, { score, value }: { score: number; value: string }) => {
		if (!sets.has(key)) sets.set(key, new Map());
		sets.get(key)!.set(value, score);
	},
	zRemRangeByScore: async () => 0,
	zCard: async (key: string) => sets.get(key)?.size ?? 0,
	zRangeByScoreWithScores: async (key: string, start: number, end: number) =>
		[...(sets.get(key) ?? [])].flatMap(([value, score]) => score >= start && score <= end ? [{ value, score }] : []),
} }));
mock.module("../lib/reassurance", () => ({
	reassure: async () => ({ finalLevel: "EKSTREM" }),
	decideWarningLevel: () => ({ finalLevel: "EKSTREM" }),
}));
mock.module("../lib/iot-mqtt", () => ({ publishIotAlertForEvent: async () => ({ published: false }) }));

const { initDb, schema } = await import("../db");
const { BEACH_THRESHOLDS, ALERTS_STREAM, LIVE_OBSERVATION_WINDOW_MS, OPENCLAW_BROADCAST_GROUPS, OPENCLAW_WEBHOOK_TOKEN } = await import("../config");
const { OPENCLAW_OUTBOUND_STREAM } = await import("../lib/openclaw");
const { default: webhook } = await import("./openclaw-webhook");
const { default: submission } = await import("./report-submit");
const db = initDb();
const app = new Hono().route("/api", webhook).route("/api", submission);

test("one WhatsApp report stores all signs and supports multiple indicators through inference", async () => {
	const beach = "pantai_samas";
	const originalThreshold = BEACH_THRESHOLDS[beach]!;
	BEACH_THRESHOLDS[beach] = 3;
	const originalFetch = globalThis.fetch;
	const predictions: { lik_codes: string[] }[] = [];
	globalThis.fetch = mock(async (input: string | URL | Request, options?: RequestInit) => {
		const url = new URL(String(input));
		if (url.pathname === "/api/report/submit") return app.request(url.toString(), options);
		if (url.pathname !== "/predict") throw new Error(`Unexpected request to ${url.pathname}`);
		const payload = JSON.parse(String(options?.body));
		predictions.push(payload);
		return Response.json({
			triggered_lik_codes: payload.lik_codes, active_warning: payload.lik_codes,
			community_characteristics: "Actionable", action_recommendation: "Aman untuk melaut",
		});
	}) as unknown as typeof fetch;
	const chatId = "120363400000000000@g.us";
	const originalText = "Aku mau lapor awan turun dan membentuk gumpalan, ombak besar dan paus muncul dan mengibaskan ekor di Pantai Samas sekarang";
	const timestamp = Date.now() - 1000;
	const incoming = async (messageId: string, senderId: string, text = originalText) => {
		const response = await app.request("/api/openclaw/webhook", {
			method: "POST", headers: { authorization: `Bearer ${OPENCLAW_WEBHOOK_TOKEN}`, "content-type": "application/json" },
			body: JSON.stringify({ direction: "incoming", from: chatId, chatId, senderId, messageId, text, timestamp, replyMode: "inline" }),
		});
		expect(response.status).toBe(200);
		return await response.json() as { reply?: string; duplicate?: boolean };
	};
	try {
		const first = await incoming("multi-1", "628123456789@c.us");
		expect(first.reply).toContain("menunggu laporan tambahan");
		expect(await incoming("multi-1", "628123456789@s.whatsapp.net")).toMatchObject({ duplicate: true });
		await incoming("multi-2", "628123456789@s.whatsapp.net");
		const third = await incoming("multi-3", "628999999999@c.us");

		const reports = await db.select().from(schema.reports);
		expect(reports).toHaveLength(3);
		for (const report of reports) {
			expect(JSON.parse(report.naturalSigns)).toEqual(["Wn-1", "Wn-4", "Wn-17"]);
			expect(JSON.parse(report.rawBody!).timing).toMatchObject({ observedAt: timestamp, createdAtClient: timestamp });
		}
		expect(new Set(reports.map((report) => report.reporterId)).size).toBe(2);
		expect(predictions).toHaveLength(1);
		expect(predictions[0]!.lik_codes).toEqual(["Wn-1", "Wn-4"]);
		const alerts = streams.get(ALERTS_STREAM) ?? [];
		expect(alerts).toHaveLength(1);
		expect(JSON.parse(alerts[0]!.json!)).toMatchObject({ reporterCount: 2, reportCount: 3, riskLevel: "ekstrem" });
		expect(third.reply).toStartWith(`> ${originalText}\n\n`);
		expect(third.reply).toContain("BAHAYA (EKSTREM)");
		expect(third.reply).toContain("Jangan melaut");
		expect(third.reply).toContain("Pengamatan sementara — Wn-17");
		expect(third.reply).not.toContain("Aman");
		expect(streams.get(OPENCLAW_OUTBOUND_STREAM)).toBeUndefined();

		const historical = await incoming("relative-stale", "628123456789@c.us", "!lapor ombak besar di pantai samas 1 jam yang lalu");
		expect(historical.reply).toContain("Pengamatan sudah terlalu lama");
		const [saved] = await db.select().from(schema.reports).where(eq(schema.reports.id, "whatsapp:relative-stale"));
		expect(JSON.parse(saved!.rawBody!)).toMatchObject({ timing: { observedAt: timestamp - 3_600_000,
			createdAtClient: timestamp, disposition: "ARCHIVED_STALE" }, acknowledgement: { status: "archived" } });
		expect(predictions).toHaveLength(1);
	} finally {
		globalThis.fetch = originalFetch;
		BEACH_THRESHOLDS[beach] = originalThreshold;
	}
});

test("raw voice notes use the backend parser before SQLite submission", async () => {
	const originalFetch = globalThis.fetch;
	const broadcastGroups = OPENCLAW_BROADCAST_GROUPS.splice(0);
	const predictions: { lik_codes: string[] }[] = [];
	globalThis.fetch = mock(async (input: string | URL | Request, options?: RequestInit) => {
		const url = new URL(String(input));
		if (url.pathname === "/api/report/submit") return app.request(url.toString(), options);
		if (url.pathname !== "/predict") throw new Error(`Unexpected request to ${url.pathname}`);
		const payload = JSON.parse(String(options?.body));
		predictions.push(payload);
		return Response.json({ triggered_lik_codes: payload.lik_codes, community_characteristics: "Actionable" });
	}) as unknown as typeof fetch;
	const sender = "628123456789@s.whatsapp.net";
	const timestamp = Date.now() - 1000;
	const incoming = async (messageId: string, text: string, originalTimestamp?: number) => app.request("/api/openclaw/webhook", {
		method: "POST",
		headers: { authorization: `Bearer ${OPENCLAW_WEBHOOK_TOKEN}`, "content-type": "application/json" },
		body: JSON.stringify({ direction: "incoming", from: sender, senderId: sender, messageId,
			text, timestamp: originalTimestamp, replyMode: "inline", inputSource: "voice" }),
	});
	const report = async (id: string) => (await db.select().from(schema.reports).where(eq(schema.reports.id, `whatsapp:${id}`)))[0];
	try {
		const rawText = "  ＬＡＰＯＲ？ Ombak besar di Pantai Lampuk  sekarang. ";
		const replies = await Promise.all([incoming("voice-rank", rawText, timestamp), incoming("voice-rank", rawText, timestamp)]);
		const results = await Promise.all(replies.map((response) => response.json() as Promise<{ duplicate?: boolean; reply?: string }>));
		expect(results.filter((result) => result.duplicate === true)).toHaveLength(1);
		expect(results.find((result) => result.reply)?.reply).toContain("Laporan tercatat");
		const ranked = await report("voice-rank");
		expect(ranked?.reporterId).toMatch(/^wa:/);
		const metadata = JSON.parse(ranked!.rawBody!);
		expect(metadata).toMatchObject({ observedAt: timestamp, createdAtClient: timestamp,
			voice: { rawText, normalizedText: "lapor? ombak besar di pantai lampuk sekarang." },
			acknowledgement: { status: "triggered", inferenceStatus: "evaluated" },
		});
		expect(predictions).toEqual([expect.objectContaining({ lik_codes: ["Wn-4"] })]);
		expect((await db.select().from(schema.shapPredictions)).filter((row) => row.reportId === ranked!.id)).toHaveLength(1);

		const provisional = await incoming("voice-provisional", "Lapor, Wn-17 di Lampuuk.", timestamp);
		expect(await provisional.json()).toMatchObject({ command: "lapor", reply: expect.stringContaining("bukti belum cukup") });
		expect(JSON.parse((await report("voice-provisional"))!.rawBody!)).toMatchObject({
			timing: { observedAt: timestamp, createdAtClient: timestamp, disposition: "ACCEPTED_LIVE" },
			acknowledgement: { status: "pending_validation" },
		});

		const staleTimestamp = timestamp - LIVE_OBSERVATION_WINDOW_MS;
		const stale = await incoming("voice-stale", "Lapor, petir di Lampuuk.", staleTimestamp);
		expect(await stale.json()).toMatchObject({ reply: expect.stringContaining("Pengamatan sudah terlalu lama") });
		expect(JSON.parse((await report("voice-stale"))!.rawBody!)).toMatchObject({
			timing: { observedAt: staleTimestamp, createdAtClient: staleTimestamp, disposition: "ARCHIVED_STALE" },
			acknowledgement: { status: "archived" },
		});

		const missingTime = await incoming("voice-no-time", "Lapor, petir di Lampuuk sekarang.");
		expect(await missingTime.json()).toMatchObject({ reply: expect.stringContaining("Kapan tanda ini terlihat?") });
		expect(JSON.parse((await report("voice-no-time"))!.rawBody!).acknowledgement.status).toBe("time_uncertain");
		expect(predictions).toHaveLength(1);

		const ambiguous = await incoming("voice-ambiguous", "Ngapor? Ombak besar di Pantai Lampuk sekarang.", timestamp);
		expect(await ambiguous.json()).toMatchObject({ command: "clarify", reply: expect.stringContaining("Perintah belum jelas") });
		expect(await report("voice-ambiguous")).toBeUndefined();
		const transcript = "Lahor, omok besar dipantai sama sekarang.";
		const unclearCommand = await incoming("voice-several-errors", transcript, timestamp);
		expect(await unclearCommand.json()).toMatchObject({ command: "clarify", reply: expect.stringContaining("Perintah belum jelas") });
		expect(await report("voice-several-errors")).toBeUndefined();
		expect(predictions).toHaveLength(1);
		const ordinary = await incoming("voice-chat", "Saya lapar di Pantai Lampuuk sekarang.", timestamp);
		expect(await ordinary.json()).toEqual({ success: true, handled: false });
		expect(await report("voice-chat")).toBeUndefined();
		const warning = await incoming("voice-warning", "Peringatan Lampuuk", timestamp);
		expect(await warning.json()).toMatchObject({ command: "peringatan", handled: true });
		expect(await report("voice-warning")).toBeUndefined();
		expect(streams.get(OPENCLAW_OUTBOUND_STREAM)).toBeUndefined();

		const draftText = "Lapor Wn-17";
		const draft = await incoming("voice-draft", draftText, timestamp);
		expect(await draft.json()).toMatchObject({ reply: expect.stringContaining("Balas dengan nama pantainya saja") });
		expect(await report("voice-draft")).toBeUndefined();
		const answer = await app.request("/api/openclaw/webhook", {
			method: "POST",
			headers: { authorization: `Bearer ${OPENCLAW_WEBHOOK_TOKEN}`, "content-type": "application/json" },
			body: JSON.stringify({ direction: "incoming", from: sender, senderId: sender, messageId: "voice-draft-answer",
				text: "Pantai Lampuuk", timestamp: timestamp + 100, replyMode: "inline" }),
		});
		expect(await answer.json()).toMatchObject({ reply: expect.stringContaining("Laporan tercatat.") });
		const completed = await report("voice-draft");
		expect(completed).toBeDefined();
		expect(JSON.parse(completed!.rawBody!)).toMatchObject({
			beach_location: "pantai_lampuuk",
			timing: { observedAt: timestamp, createdAtClient: timestamp },
			voice: { rawText: draftText, normalizedText: "lapor wn-17" },
		});
		expect(await report("voice-draft-answer")).toBeUndefined();

		const mixedText = "Aku melihat ombak besar dan airnya terlihat aneh di Pantai Depok.";
		const mixed = await incoming("voice-mixed", mixedText, timestamp);
		expect(await mixed.json()).toMatchObject({ reply: expect.stringContaining("Ombak besar (Wn-4). Laporan masih tertunda.") });
		expect(await report("voice-mixed")).toBeUndefined();
		const mixedAnswer = await incoming("voice-mixed-answer", "Aku melihat petir", timestamp + 200);
		expect(await mixedAnswer.json()).toMatchObject({ reply: expect.stringContaining("Laporan tercatat.") });
		const resolved = await report("voice-mixed");
		expect(JSON.parse(resolved!.naturalSigns).sort()).toEqual(["Wn-3", "Wn-4"]);
		expect(JSON.parse(resolved!.rawBody!)).toMatchObject({
			timing: { observedAt: timestamp, createdAtClient: timestamp },
			voice: { rawText: mixedText },
		});
		expect(await report("voice-mixed-answer")).toBeUndefined();
	} finally {
		globalThis.fetch = originalFetch;
		OPENCLAW_BROADCAST_GROUPS.push(...broadcastGroups);
	}
});

test("the voice submission POST requires gateway auth and a stable WhatsApp report ID", async () => {
	const endpoint = "/api/report/submit?channel=WA&beach_location=pantai_lampuuk&lik_codes=Wn-4";
	const body = JSON.stringify({ rawText: "Lapor ombak besar di Lampuuk", normalizedText: "lapor ombak besar di lampuuk" });
	const baseHeaders = { "content-type": "application/json" };
	expect((await app.request(endpoint, { method: "POST", headers: baseHeaders, body })).status).toBe(401);
	expect((await app.request(endpoint, { method: "POST", headers: { ...baseHeaders,
		authorization: `Bearer ${OPENCLAW_WEBHOOK_TOKEN}` }, body })).status).toBe(400);
});
