import { Hono } from "hono";
import { redis } from "../lib/redis";
import { OPENCLAW_OUTBOUND_STREAM, sendOpenClawReply } from "../lib/openclaw";
import { parseMessageTimestamp } from "../lib/observation-time";
import { OPENCLAW_WEBHOOK_TOKEN } from "../config";
import { gatewayAuth } from "../middleware/gatewayAuth";
import { normalizeWhatsAppSender } from "../lib/reporter";
import { beachName, formatActiveWarning, formatObservationList, listActiveWhatsAppWarnings, noActiveWarning, type WarningResult } from "../lib/whatsapp-status";
import {
	parseLaporDetails,
	normalizeWhatsAppText,
	parsePeringatanCommand,
	getMissingLocationMessage,
	getMissingSignsMessage,
	isObservationStatement,
	matchWhatsAppCommand,
	MAX_VOICE_TRANSCRIPT_LENGTH,
	relativeObservationOffsetMs,
	type LaporDetails,
} from "../lib/whatsapp-commands";

const route = new Hono();

type OpenClawWebhookEvent = {
	direction?: "incoming" | "outgoing";
	from?: string;
	to?: string;
	senderId?: string | null;
	chatId?: string;
	text?: string;
	messageId?: string;
	ack?: number;
	timestamp?: number | string;
	observedAt?: number | string;
	replyMode?: "inline";
	inputSource?: "voice";
};

const EXPERIMENT_ID_REGEX = /\[([A-Z0-9-]+)\]/;
const REPORT_FAILURE = "Laporan belum dapat dikonfirmasi karena pemrosesan gagal. Silakan coba kirim lagi.";
const REPORT_RATE_LIMITED = "Terlalu banyak laporan dalam waktu singkat. Silakan tunggu sebentar sebelum mengirim lagi.";
const STATUS_FAILURE = "Info peringatan belum dapat diambil. Silakan coba lagi.";
const COMMAND_CLARIFICATION = "Perintah belum jelas. Mulai ulang pesan dengan Lapor untuk mencatat pengamatan, atau Peringatan untuk melihat peringatan aktif.";
const DRAFT_TTL_SECONDS = 5 * 60;
const COMMAND_CLAIM_SECONDS = 120;
const COMMAND_RECEIPT_SECONDS = 7 * 24 * 60 * 60;

type SubmissionReceipt = {
	ok?: boolean;
	reportId?: string;
	status?: string;
	shouldDistribute?: boolean;
	alertEvent?: WarningResult;
	signAssessment?: { unrankedCodes?: string[] };
};

type ReportDetails = { beachLocation: string; likCodes: string[] };
type ReportInput = Pick<OpenClawWebhookEvent, "messageId" | "timestamp" | "observedAt"> & {
	text: string;
	voice?: { rawText: string; normalizedText: string };
};
type ReportDraft = {
	input: ReportInput;
	beachLocation: string | null;
	likCodes: string[];
	clarifications?: string[];
};
type DraftAnswer = {
	key: string;
	stored: string;
} & (
	| { kind: "submit"; input: ReportInput; details: ReportDetails }
	| { kind: "clarify"; draft: ReportDraft; reply: string }
);

function askForDetail(question: string, detail: string, chatId: string): string {
	const groupHint = chatId.endsWith("@g.us") ? " Jika membalas dengan teks di grup, tag bot." : "";
	return `${question} Balas dengan ${detail} saja.${groupHint}`;
}

function askForSigns(likCodes: string[], question: string, chatId: string): string {
	const retained = likCodes.length
		? `Tanda yang dipahami — ${formatObservationList(likCodes)}. Laporan masih tertunda.\n`
		: "";
	return askForDetail(`${retained}${question}`, "tanda alam yang terlihat", chatId);
}

function reportDraftKey(chatId: string, sender: string): string {
	const conversation = normalizeWhatsAppSender(chatId) ?? chatId;
	const scope = new Bun.CryptoHasher("sha256").update(JSON.stringify([conversation, sender])).digest("hex");
	return `whatsapp:report-draft:${scope}`;
}

async function findDraftAnswer(
	key: string, text: string, timestamp: OpenClawWebhookEvent["timestamp"], chatId: string,
): Promise<DraftAnswer | null> {
	const stored = await redis.get(key);
	if (!stored) return null;
	const draft = JSON.parse(stored) as ReportDraft;
	const initialTime = parseMessageTimestamp(draft.input.timestamp);
	const answerTime = parseMessageTimestamp(timestamp);
	if (initialTime !== undefined && answerTime !== undefined && answerTime < initialTime) return null;

	const response = normalizeWhatsAppText(text);
	if (!isObservationStatement(response)) return null;
	const answer = parseLaporDetails(response);
	// A location in a sign reply must agree with the location already recorded.
	if (draft.beachLocation && answer.beachLocation && answer.beachLocation !== draft.beachLocation) return null;
	const beachLocation = draft.beachLocation ?? answer.beachLocation;
	if (!beachLocation) return null;

	const likCodes = draft.beachLocation ? [...new Set([...draft.likCodes, ...answer.likCodes])] : draft.likCodes;
	if (draft.beachLocation) {
		if (!answer.likCodes.length && !answer.clarifications.length) return null;
		const clarifications = [...answer.clarifications, ...(draft.clarifications ?? []).slice(1)];
		if (clarifications[0]) {
			return {
				kind: "clarify", key, stored,
				draft: { ...draft, likCodes, clarifications },
				reply: askForSigns(likCodes, clarifications[0], chatId),
			};
		}
	}
	if (!likCodes.length) return null;

	// The signs in the follow-up still use the original report's time.
	const original = draft.beachLocation ? `${likCodes.join(" ")} ${draft.input.text}` : draft.input.text;
	return {
		kind: "submit", key, stored, details: { beachLocation, likCodes },
		input: { ...draft.input, text: `${original}\n${response}` },
	};
}

async function claimDraftAnswer(key: string, token: string, answer: DraftAnswer): Promise<boolean> {
	const result = await redis.eval(`
		if redis.call('GET', KEYS[2]) ~= ARGV[3] then return 0 end
		if redis.call('EXISTS', KEYS[1], KEYS[3]) ~= 0 then return 0 end
		redis.call('SET', KEYS[1], ARGV[1], 'EX', ARGV[2])
		redis.call('SET', KEYS[3], ARGV[1], 'EX', ARGV[2])
		return 1`, {
		keys: [key, answer.key, answer.key + ":answer"],
		arguments: [token, String(COMMAND_CLAIM_SECONDS), answer.stored],
	});
	return result === 1;
}

function quoteReply(text: string, reply: string): string {
	return `${text.trim().slice(0, 1500).split(/\r?\n/).map((line) => `> ${line}`).join("\n")}\n\n${reply}`;
}

async function finishCommand(
	key: string, token: string, target: string, reply: string, inline: boolean, answer: DraftAnswer | null, succeeded: boolean,
): Promise<boolean> {
	const nextDraft = succeeded && answer?.kind === "clarify" ? JSON.stringify(answer.draft) : "";
	// Update the draft and enqueue the legacy reply while the command lock is held.
	const completed = await redis.eval(`
		if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end
		if ARGV[3] == 'queue' then
			redis.call('XADD', KEYS[2], '*', 'text', ARGV[4], 'target', ARGV[5], 'timestamp', ARGV[6], 'type', 'reply')
		end
		if #KEYS == 4 and redis.call('GET', KEYS[4]) == ARGV[1] then
			if redis.call('GET', KEYS[3]) == ARGV[8] then
				if ARGV[7] == 'complete' then redis.call('DEL', KEYS[3])
				elseif ARGV[7] == 'clarify' then redis.call('SET', KEYS[3], ARGV[9], 'KEEPTTL') end
			end
			redis.call('DEL', KEYS[4])
		end
		redis.call('SET', KEYS[1], 'done', 'EX', ARGV[2])
		return 1`, {
		keys: [key, OPENCLAW_OUTBOUND_STREAM, ...(answer ? [answer.key, answer.key + ":answer"] : [])],
		arguments: [token, String(COMMAND_RECEIPT_SECONDS), inline ? "inline" : "queue", reply, target, String(Date.now()),
			nextDraft ? "clarify" : succeeded ? "complete" : "retry", answer?.stored ?? "", nextDraft],
	});
	return completed === 1;
}

function stableMessageId(event: OpenClawWebhookEvent, target: string, text: string): string | undefined {
	if (typeof event.messageId === "string" && event.messageId.trim() && event.messageId.length <= 256) return event.messageId;
	const timestamp = parseMessageTimestamp(event.timestamp);
	const sender = normalizeWhatsAppSender(event.senderId === undefined ? event.from : event.senderId);
	if (!timestamp || !sender) return undefined;
	return `fallback:${new Bun.CryptoHasher("sha256").update(JSON.stringify([target, sender, timestamp, text])).digest("hex")}`;
}

async function startLapor(
	input: ReportInput, chatId: string, sender: string | null, draftKey: string | null,
	details: LaporDetails = parseLaporDetails(input.text),
): Promise<string> {
	const { beachLocation, likCodes, clarifications } = details;
	const [clarification] = clarifications;
	const needsSigns = !likCodes.length || Boolean(clarification);
	const needsLocation = !beachLocation;
	if (beachLocation && !needsSigns) {
		if (draftKey) await redis.del(draftKey);
		return submitLapor({ beachLocation, likCodes }, input, chatId, sender);
	}

	const question = beachLocation ? clarification ?? getMissingSignsMessage() : getMissingLocationMessage();
	if (draftKey && input.messageId && needsLocation !== needsSigns) {
		const draft: ReportDraft = { input, beachLocation, likCodes, clarifications };
		await redis.set(draftKey, JSON.stringify(draft), { EX: DRAFT_TTL_SECONDS });
		return beachLocation ? askForSigns(likCodes, question, chatId) : askForDetail(question, "nama pantainya", chatId);
	}

	if (draftKey) await redis.del(draftKey);
	if (!beachLocation && clarifications.length) {
		return `${getMissingLocationMessage()} ${clarifications.join(" ")} Kirim ulang laporan dengan detailnya.`;
	}
	return `${question} Kirim ulang laporan dengan detailnya.`;
}

async function submitLapor(report: ReportDetails, input: ReportInput, chatId: string, sender: string | null): Promise<string> {
	const { text, voice } = input;
	const params = new URLSearchParams({
		beach_location: report.beachLocation,
		lik_codes: report.likCodes.join(","),
		channel: "WA",
	});
	const createdAtClient = parseMessageTimestamp(input.timestamp);
	const explicitTime = /\bwaktu\s*=\s*(\S+)/i.exec(text);
	const timeToken = voice ? explicitTime?.[1]?.replace(/[.!?,;]+$/, "") : text.match(/\bwaktu=(\S+)/i)?.[1];
	const offsetMs = timeToken === "sekarang" ? 0
		: /\bwaktu\s*=/.test(text) ? undefined : relativeObservationOffsetMs(text);
	// Relative and omitted observation times use the original WhatsApp timestamp.
	const observedAt = offsetMs !== undefined && input.observedAt === undefined
		? createdAtClient === undefined ? undefined : createdAtClient - offsetMs
		: parseMessageTimestamp(input.observedAt ?? timeToken);
	if (createdAtClient !== undefined) params.set("created_at_client", String(createdAtClient));
	if (observedAt !== undefined && observedAt > 0) params.set("observed_at", String(observedAt));
	if (input.messageId) params.set("message_id", input.messageId);

	try {
		const res = await fetch(
			`http://localhost:3000/api/report/submit?${params.toString()}`,
			{ ...(voice && { method: "POST", body: JSON.stringify(voice) }), headers: {
				authorization: `Bearer ${OPENCLAW_WEBHOOK_TOKEN}`,
				...(voice && { "content-type": "application/json" }),
				...(sender && { "x-whatsapp-sender": sender }),
				"x-whatsapp-reply-chat": chatId,
			}, signal: AbortSignal.timeout(40_000) },
		);
		if (res.status === 429) return REPORT_RATE_LIMITED;
		if (!res.ok) return REPORT_FAILURE;
		const data = await res.json() as SubmissionReceipt | null;
		if (data?.ok !== true || typeof data.reportId !== "string" || !data.reportId.trim()) return REPORT_FAILURE;

		const details = `Pantai — ${beachName(report.beachLocation)}\nTanda tercatat — ${formatObservationList(report.likCodes)}`;
		if (data.status === "archived") return `Laporan diterima sebagai riwayat. Pengamatan sudah terlalu lama untuk peringatan saat ini.\n${details}`;
		if (data.status === "time_uncertain") {
			return `Laporan diterima sebagai riwayat.\n${details}\nKapan tanda ini terlihat? Kirim ulang laporan lengkap dengan waktu pengamatan, misalnya sekarang atau 1 jam yang lalu. Untuk tanggal dan jam tertentu, sertakan zona waktu, misalnya waktu=2026-11-24T08:00:00+07:00.`;
		}

		const provisional = data.signAssessment?.unrankedCodes ?? [];
		const lines = ["Laporan tercatat.", details];
		if (provisional.length) lines.push(`Pengamatan sementara — ${provisional.join(", ")}. Kode ini belum digunakan untuk peringatan.`);
		if (data.status === "queued") lines.push("Status laporan — menunggu laporan tambahan untuk evaluasi.");
		else if (data.status === "pending_validation") lines.push("Status laporan — bukti belum cukup untuk evaluasi peringatan.");
		else if (data.status === "triggered") {
			const active = data.shouldDistribute && data.alertEvent ? formatActiveWarning(report.beachLocation, data.alertEvent) : null;
			if (data.shouldDistribute && !active) return REPORT_FAILURE;
			lines.push(active ?? "Laporan telah dievaluasi. Hasil laporan ini belum memicu peringatan baru.");
		} else return REPORT_FAILURE;
		return lines.join("\n");
	} catch (err) {
		console.error("[openclaw-webhook] lapor fetch error:", err);
		return REPORT_FAILURE;
	}
}

async function handlePeringatan(text: string): Promise<string> {
	const beachFilter = parsePeringatanCommand(text);

	try {
		const replies = await listActiveWhatsAppWarnings(beachFilter);
		return replies.join("\n\n") || noActiveWarning(beachFilter);
	} catch (err) {
		console.error("[openclaw-webhook] peringatan fetch error:", err);
		return STATUS_FAILURE;
	}
}

route.post("/openclaw/webhook", gatewayAuth, async (c) => {
	try {
		const body = await c.req.json<OpenClawWebhookEvent>().catch(() => null);
		if (!body) {
			console.log("[openclaw-webhook] Invalid JSON body");
			return c.json({ success: false, error: "Invalid JSON" }, 400);
		}

		const { direction, from, to, text, messageId, ack } = body;
		console.log("[openclaw-webhook] Received event:", { direction, messageId, ack });

		if (!direction) {
			console.log("[openclaw-webhook] Missing direction");
			return c.json({ success: false, error: "Missing direction" }, 400);
		}

		const timestamp = Date.now();
		let experimentId: string | null = null;

		if (typeof text === "string") {
			const match = text.match(EXPERIMENT_ID_REGEX);
			if (match && match[1]) {
				experimentId = match[1];
				console.log("[openclaw-webhook] Extracted experimentId:", experimentId);
			}
		}

		if (direction === "incoming") {
			if (!from || typeof text !== "string" || !text.trim()) {
				console.log("[openclaw-webhook] Missing required fields for incoming");
				return c.json({ success: false, error: "Missing from or text" }, 400);
			}

			const replyTarget = body.chatId || to || from;
			const inline = body.replyMode === "inline";
			const voice = body.inputSource === "voice";
			if (voice && (!inline || typeof messageId !== "string" || !messageId.trim() || messageId.length > 256 || text.length > MAX_VOICE_TRANSCRIPT_LENGTH)) {
				return c.json({ success: false, error: "Voice input requires inline delivery, a provider message ID, and a bounded transcript" }, 400);
			}
			const match = matchWhatsAppCommand(text, voice);
			const originalId = stableMessageId(body, replyTarget, text);
			const sender = normalizeWhatsAppSender(body.senderId === undefined ? from : body.senderId);
			const draftKey = sender && originalId && text.length <= MAX_VOICE_TRANSCRIPT_LENGTH
				? reportDraftKey(replyTarget, sender) : null;
			const canAnswerDraft = !match || (match.conversationalReport && !match.conversationalReport.beachLocation);
			const answer = canAnswerDraft && draftKey ? await findDraftAnswer(draftKey, text, body.timestamp, replyTarget) : null;
			const command = answer ? "lapor" : match?.command;
			const key = command && originalId ? `whatsapp:commands:${originalId}` : null;
			const token = crypto.randomUUID();
			const handled = { success: true, handled: true, command };
			const failure = command === "lapor" ? REPORT_FAILURE : STATUS_FAILURE;
			if (key) {
				try {
					const claimed = answer ? await claimDraftAnswer(key, token, answer)
						: await redis.set(key, token, { NX: true, EX: COMMAND_CLAIM_SECONDS }) === "OK";
					if (!claimed) {
						return c.json({ ...handled, duplicate: true });
					}
				} catch (error) {
					if (inline) return c.json({ ...handled, reply: quoteReply(text, failure) });
					throw error;
				}
			}

			const logIncoming = () => redis.xAdd("whatsapp:incoming", "*", {
				timestamp: String(timestamp),
				from,
				...(voice && command ? { inputSource: "voice", command } : { text }),
				...(originalId && { messageId: originalId }),
				...(body.timestamp !== undefined && { createdAtClient: String(body.timestamp) }),
				...(body.observedAt !== undefined && { observedAt: String(body.observedAt) }),
				...(experimentId && { experimentId }),
			});
			if (!match && !answer) {
				if (!voice) await logIncoming();
				return c.json({ success: true, handled: false });
			}

			let reply: string;
			try {
				await logIncoming();
				if (answer?.kind === "clarify") {
					reply = answer.reply;
				} else if (answer?.kind === "submit") {
					reply = await submitLapor(answer.details, answer.input, replyTarget, sender);
				} else if (match?.command === "lapor") {
					reply = await startLapor({
						text: match.body, messageId: originalId, timestamp: body.timestamp, observedAt: body.observedAt,
						...(voice && { voice: { rawText: text, normalizedText: match.normalizedText } }),
					}, replyTarget, sender, draftKey, match.conversationalReport);
				} else {
					reply = match?.command === "peringatan" ? await handlePeringatan(match.body) : COMMAND_CLARIFICATION;
				}
			} catch (error) {
				console.error("[openclaw-webhook] command failed:", error);
				reply = failure;
			}

			const quoted = quoteReply(text, reply);
			try {
				const succeeded = reply !== REPORT_FAILURE && reply !== REPORT_RATE_LIMITED;
				if (key && !await finishCommand(key, token, replyTarget, quoted, inline, answer, succeeded)) {
					return c.json({ ...handled, duplicate: true });
				}
				if (!key && !inline) await sendOpenClawReply(replyTarget, quoted);
				return c.json({ ...handled, ...(inline && { reply: quoted }) });
			} catch (error) {
				if (inline) return c.json({ ...handled, reply: quoteReply(text, failure) });
				throw error;
			}
		} else if (direction === "outgoing") {
			if (!to || !text) {
				console.log("[openclaw-webhook] Missing required fields for outgoing");
				return c.json({ success: false, error: "Missing to or text" }, 400);
			}

			await redis.xAdd("whatsapp:outgoing", "*", {
				timestamp: String(timestamp),
				to,
				text,
				...(experimentId && { experimentId }),
			});

			console.log("[openclaw-webhook] Logged to whatsapp:outgoing stream");
		} else if (direction === "ack") {
			if (!messageId || !from) {
				console.log("[openclaw-webhook] Missing required fields for ack");
				return c.json({ success: false, error: "Missing messageId or from" }, 400);
			}

			const ackLevel = ack ?? 0;

			await redis.xAdd("whatsapp:acks", "*", {
				timestamp: String(timestamp),
				messageId,
				chatId: from,
				ack: String(ackLevel),
				...(experimentId && { experimentId }),
			});

			console.log("[openclaw-webhook] Logged to whatsapp:acks stream, ack level:", ackLevel);
		} else {
			console.log("[openclaw-webhook] Unknown direction:", direction);
			return c.json({ success: false, error: "Unknown direction" }, 400);
		}

		return c.json({ success: true });
	} catch (error) {
		console.error("[openclaw-webhook] Error:", error);
		return c.json({ success: false, error: "Internal server error" }, 500);
	}
});

export default route;
