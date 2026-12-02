import { assessSignCodes } from "./strong-wind-signs";
import { GREETING, REPORT_START, matchReportBeach, matchReportObservations, oneEditAway } from "./whatsapp-report-text";

export const MAX_VOICE_TRANSCRIPT_LENGTH = 6000;
// Compatibility normalization can expand one Unicode character to 18 characters.
export const MAX_NORMALIZED_VOICE_TRANSCRIPT_LENGTH = MAX_VOICE_TRANSCRIPT_LENGTH * 18;

type Command = "lapor" | "peringatan";
type CommandMatch = {
	command: Command | "clarify";
	body: string;
	normalizedText: string;
};

const COMMANDS = ["lapor", "peringatan"] as const;
const REPORT_INTENT_PREFIX = /^(?:(?:aku|saya|kami|kita)\s+)?(?:(?:mau|ingin|mohon|hendak|minta|izin|ijin)\s+)?/;
const VOICE_WARNING = /^!?peringatan(?![\p{L}\p{N}_])/u;
const TYPED_WARNING = /^!peringatan(?![\p{L}\p{N}_])/u;

function normalizeText(raw: string): string {
	return raw.normalize("NFKC").toLowerCase().replace(/\r\n?/g, "\n")
		.replace(/[^\S\n]+/g, " ").replace(/@\d+ */g, "").trim();
}

function afterCommand(text: string, length: number): string {
	return text.slice(length).replace(/^[,.:;!?\s-]+/, "").trim();
}

function withinTwoEdits(actual: string, expected: string): boolean {
	if (Math.abs(actual.length - expected.length) > 2) return false;
	let row = Array.from({ length: expected.length + 1 }, (_, index) => index);
	for (let index = 0; index < actual.length; index++) {
		const next = [index + 1];
		for (let offset = 0; offset < expected.length; offset++) {
			next.push(Math.min(row[offset + 1]! + 1, next[offset]! + 1,
				row[offset]! + Number(actual[index] !== expected[offset])));
		}
		row = next;
	}
	return row[expected.length]! <= 2;
}

export function matchWhatsAppCommand(raw: string, voice: boolean): CommandMatch | null {
	const normalizedText = normalizeText(raw);
	const text = normalizedText.replace(GREETING, "");
	const report = text.match(REPORT_START);
	if (report) return { command: "lapor", body: afterCommand(text, report[0].length), normalizedText };
	const warning = text.match(voice ? VOICE_WARNING : TYPED_WARNING);
	if (warning) return { command: "peringatan", body: afterCommand(text, warning[0].length), normalizedText };

	const candidate = text.replace(REPORT_INTENT_PREFIX, "");
	const prefix = candidate.match(/^(!?)([\p{L}]{3,16})(?![\p{L}\p{N}_])/u);
	if (!prefix || (!voice && prefix[1] !== "!")) return null;
	const token = prefix[2]!;
	const body = afterCommand(candidate, prefix[0].length);
	const matches = COMMANDS.filter((command) => oneEditAway(token, command)
		|| (voice && command === "lapor" && withinTwoEdits(token, command)));
	if (matches.length === 0) return null;
	// Ordinary speech can be close to a short command. Require a grounded report
	// before prompting for a near match without an explicit command marker.
	if (voice && prefix[1] !== "!") {
		if (matches.includes("lapor") && !parseLaporCommand(body).ok) return null;
		if (matches.includes("peringatan") && body && !matchReportBeach(body)) return null;
	}
	return { command: "clarify", body, normalizedText };
}

export function voiceSaysNow(text: string): boolean {
	return /\b(?:waktu\s+)?sekarang[.!?,\s]*$/i.test(text)
		&& !/\b(?:kemarin|tadi|sebelumnya|besok|nanti|lalu|pukul|jam)\b/i.test(text)
		&& !/\b(?:hari|minggu|bulan|tahun)\s+(?:ini|depan)\b/i.test(text)
		&& !/\b(?:\d+|satu|dua|tiga|empat|lima|enam|tujuh|delapan|sembilan|sepuluh)\s+(?:menit|detik|hari|minggu|bulan|tahun)\b/i.test(text)
		&& !/\b(?:tidak|bukan|belum|jangan|nggak|enggak|gak)\s+(?:untuk\s+|waktu\s+)?sekarang\b/i.test(text);
}

export type LaporResult =
	| { ok: true; beachLocation: string; likCodes: string[] }
	| { ok: false; missing: "location" | "signs"; clarification?: string };

export function parseLaporCommand(text: string): LaporResult {
	const location = matchReportBeach(text);
	if (!location) {
		return { ok: false, missing: "location" };
	}

	// Explicit codes are authoritative, so prose cannot add an unrelated sign.
	const explicitCodes = [...text.normalize("NFKC").toLowerCase().matchAll(/\bwn-\d+\b/g)].map((match) => match[0]);
	if (explicitCodes.length) {
		const assessment = assessSignCodes(explicitCodes);
		if (!assessment) return { ok: false, missing: "signs" };
		return { ok: true, beachLocation: location, likCodes: [...assessment.rankedCodes, ...assessment.unrankedCodes] };
	}

	const { codes: likCodes, clarification } = matchReportObservations(text);
	if (clarification) return { ok: false, missing: "signs", clarification };
	if (likCodes.length === 0) {
		return { ok: false, missing: "signs" };
	}

	return { ok: true, beachLocation: location, likCodes };
}

export function parsePeringatanCommand(text: string): string | null {
	return matchReportBeach(text);
}

export function getMissingLocationMessage(): string {
	return "Di pantai mana, Bang? Lampuuk, Lhoknga, Ulee Lheue, Depok, atau Samas?";
}

export function getMissingSignsMessage(): string {
	return "Tanda alam apa yang terlihat? Misalnya ombak besar, petir, atau langit mendung.";
}
