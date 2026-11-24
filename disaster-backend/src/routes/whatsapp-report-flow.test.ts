import { expect, mock, test } from "bun:test";
import { Hono } from "hono";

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
	eval: async (_script: string, { keys, arguments: [token] }: { keys: string[]; arguments: string[] }) => {
		const key = keys[0]!;
		if (values.get(key) !== token) return 0;
		if (keys.length === 1) return Number(values.delete(key));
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
const { BEACH_THRESHOLDS, ALERTS_STREAM, OPENCLAW_WEBHOOK_TOKEN } = await import("../config");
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
	const originalText = "Aku mau lapor awan turun dan membentuk gumpalan, ombak besar dan paus muncul dan mengibaskan ekor di Pantai Samas waktu=sekarang";
	const timestamp = Date.now() - 1000;
	const incoming = async (messageId: string, senderId: string) => {
		const response = await app.request("/api/openclaw/webhook", {
			method: "POST", headers: { authorization: `Bearer ${OPENCLAW_WEBHOOK_TOKEN}`, "content-type": "application/json" },
			body: JSON.stringify({ direction: "incoming", from: chatId, chatId, senderId, messageId, text: originalText, timestamp, replyMode: "inline" }),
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
		for (const report of reports) expect(JSON.parse(report.naturalSigns)).toEqual(["Wn-1", "Wn-4", "Wn-17"]);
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
	} finally {
		globalThis.fetch = originalFetch;
		BEACH_THRESHOLDS[beach] = originalThreshold;
	}
});
