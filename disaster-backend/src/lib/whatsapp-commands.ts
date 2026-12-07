import { assessSignCodes } from "./strong-wind-signs";
import { GREETING, REPORT_START, matchReportBeach, matchReportObservations, oneEditAway } from "./whatsapp-report-text";

export const MAX_VOICE_TRANSCRIPT_LENGTH = 6000;
// Compatibility normalization can expand one Unicode character to 18 characters.
export const MAX_NORMALIZED_VOICE_TRANSCRIPT_LENGTH = MAX_VOICE_TRANSCRIPT_LENGTH * 18;

type Command = "lapor" | "peringatan";
export type LaporDetails = { beachLocation: string | null; likCodes: string[]; clarifications: string[] };
type CommandMatch = {
	command: Command | "clarify";
	body: string;
	normalizedText: string;
	conversationalReport?: LaporDetails;
};

const COMMANDS = ["lapor", "peringatan"] as const;
const REPORT_INTENT_PREFIX = /^(?:(?:aku|saya|kami|kita)\s+)?(?:(?:mau|ingin|mohon|hendak|minta|izin|ijin)\s+)?/;
const VOICE_WARNING = /^!?peringatan(?![\p{L}\p{N}_])/u;
const TYPED_WARNING = /^!peringatan(?![\p{L}\p{N}_])/u;
const NATURAL_WARNING = /^(?:(?:aku|saya|kami|kita)\s+)?(?:(?:bagaimana|gimana|apa|apakah|adakah)\s+)?(?:(?:ada|mau|ingin|tolong|bisa|boleh)\s+)?(?:(?:cek|lihat|liat|cari|tahu|mengetahui|minta)\s+)?(?:(?:info(?:rmasi)?|status)\s+)?(?:peringatan|kondisi)\b/u;
const OBSERVATION_CUE = /\b(?:melihat|lihat|menyaksikan|mengamati|mendengar|dengar|merasakan|terlihat|kelihatan|tampak|nampak|terdengar|kedengaran|terasa|terpantau|teramati|ada|terjadi)\b/;
const OBSERVATION_LEAD = /^(?:(?:aku|saya|kami|kita|gue|gua|gw|tadi|barusan|kemarin|sekarang|baru|saja|sempat|sedang|lagi|langsung)\b\s*)*$/;
const LOCATION_LEAD = /^(?:di|dekat|sekitar|pantai|bantai)\b/;
const NON_OBSERVATION = /\?|\b(?:apakah|apa ada|ada yang (?:melihat|lihat)|jika|kalau|kalo|seandainya|misalnya|katanya|kabarnya|konon|prediksi|besok|nanti|akan|bakal)\b/;
const SECONDHAND_OBSERVATION = /\b(?:melihat|lihat|mendengar|dengar|dari|lewat|melalui|dalam|di)\s+(?:(?:ada|sebuah)\s+)?(?:video|foto|rekaman|berita|kabar|unggahan|posting(?:an)?)\b/;

export function isObservationStatement(text: string): boolean {
	return !NON_OBSERVATION.test(text) && !SECONDHAND_OBSERVATION.test(text);
}

export function normalizeWhatsAppText(raw: string): string {
	return raw.normalize("NFKC").toLowerCase().replace(/\r\n?/g, "\n")
		.replace(/[^\S\n]+/g, " ").replace(/^@\+?[\p{L}\p{N}_]+\s*/u, "")
		.replace(/@\d+ */g, "").trim();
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
	const normalizedText = normalizeWhatsAppText(raw);
	const text = normalizedText.replace(GREETING, "");
	const report = text.match(REPORT_START);
	if (report) return { command: "lapor", body: afterCommand(text, report[0].length), normalizedText };
	const warning = text.match(voice ? VOICE_WARNING : TYPED_WARNING);
	if (warning) return { command: "peringatan", body: afterCommand(text, warning[0].length), normalizedText };
	if (NATURAL_WARNING.test(text)) {
		return { command: "peringatan", body: text, normalizedText };
	}
	const conversationalReport = parseConversationalObservation(text);
	if (conversationalReport) return { command: "lapor", body: text, normalizedText, conversationalReport };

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

const NUMBER_WORDS = { satu: 1, dua: 2, tiga: 3, empat: 4, lima: 5, enam: 6, tujuh: 7, delapan: 8, sembilan: 9 };
const TIME_AMOUNTS: Record<string, number> = { ...NUMBER_WORDS, setengah: 0.5, sepuluh: 10, sebelas: 11 };
const TIME_UNITS_MS: Record<string, number> = { detik: 1000, menit: 60_000, jam: 3_600_000, hari: 86_400_000 };
const DIGIT_WORDS = `(?:${Object.keys(NUMBER_WORDS).join("|")})`;
const AMOUNT_PATTERN = String.raw`(?:\d+|setengah|sepuluh|sebelas|${DIGIT_WORDS}(?:\s+(?:belas|puluh(?:\s+${DIGIT_WORDS})?))?)`;
const UNIT_PATTERN = Object.keys(TIME_UNITS_MS).join("|");
const RELATIVE_TIME = new RegExp(
	String.raw`(?<!\d[.,-])(?<!-)\b(?:waktu\s+)?(?:(?<now>sekarang)|(?:tadi\s+)?(?:sekitar\s+)?`
	+ String.raw`(?:(?<amount>${AMOUNT_PATTERN})\s+(?<unit>${UNIT_PATTERN})|(?<singular>se(?:${UNIT_PATTERN})))\s+(?:yang\s+)?lalu)\b`,
	"gi",
);
const OTHER_TIME = /\b(?:kemarin|tadi|sebelum(?:nya)?|besok|nanti|pukul|jam|sekarang|semalam|lusa)\b|\b(?:pagi|siang|sore|malam|hari|minggu|bulan|tahun)\s+(?:ini|depan|lalu)\b|\byang\s+lalu\b/i;
const OTHER_DURATION = new RegExp(String.raw`\b${AMOUNT_PATTERN}\s+(?:${UNIT_PATTERN}|minggu|bulan|tahun)\b`, "i");
const CLOCK_OR_DATE = /\b(?:\d{1,2}:\d{2}|\d{4}-\d{2}-\d{2})\b/;
const PARTIAL_AMOUNT = /\b(?:puluh|belas|(?:se)?ratus|(?:se)?ribu|(?:se)?juta)\s*$/i;
const AMOUNT_RANGE = new RegExp(String.raw`\b${AMOUNT_PATTERN}\s*(?:atau|sampai|hingga|[-–—])\s*$`, "i");
const NEGATED_TIME = /\b(?:tidak|tak|bukan|belum|jangan|nggak|enggak|gak|tanpa)\s+(?:(?:untuk|waktu|sekitar|sampai)\s+)*$/i;
const TIME_CLAUSE_BREAK = /[.!?;,\r\n]+|\b(?:tapi|tetapi|namun|melainkan|sedangkan)\b|\bdan\s+(?=(?:sekarang\s+)?(?:saya|aku|kami|kita)\b)/i;

function parseConversationalObservation(text: string): LaporDetails | null {
	if (!isObservationStatement(text)) return null;
	const cue = OBSERVATION_CUE.exec(text);
	const lead = cue && text.slice(0, cue.index).replace(RELATIVE_TIME, " ").replace(/,/g, " ").trim();
	const opensWithCue = lead !== null && (OBSERVATION_LEAD.test(lead) || (LOCATION_LEAD.test(lead) && matchReportBeach(lead) !== null));
	const beachLocation = matchReportBeach(text);
	if (!opensWithCue && !beachLocation) return null;

	const { startsWithSign, ...report } = parseLaporDetails(text, beachLocation);
	if (!opensWithCue && !startsWithSign) return null;
	return report.likCodes.length || (beachLocation && report.clarifications.length) ? report : null;
}

function hasReportObservation(clause: string): boolean {
	return /\bwn-\d+\b/i.test(clause) || matchReportObservations(clause).codes.length > 0;
}

function parseTimeAmount(amount: string): number {
	const [first, scale, last] = amount.toLowerCase().split(/\s+/);
	const count = TIME_AMOUNTS[first!] ?? Number(first);
	if (scale === "belas") return count + 10;
	if (scale === "puluh") return count * 10 + (last ? TIME_AMOUNTS[last]! : 0);
	return count;
}

export function relativeObservationOffsetMs(text: string): number | undefined {
	const [match, competing] = text.matchAll(RELATIVE_TIME);
	// Default to the message time only when there is no time detail to interpret.
	if (!match) return OTHER_TIME.test(text) || OTHER_DURATION.test(text) || CLOCK_OR_DATE.test(text) ? undefined : 0;
	if (competing) return undefined;
	const beforeTime = text.slice(0, match.index);
	if (NEGATED_TIME.test(beforeTime) || PARTIAL_AMOUNT.test(beforeTime) || AMOUNT_RANGE.test(beforeTime)) return undefined;
	const remainder = beforeTime + " " + text.slice(match.index + match[0].length);
	if (OTHER_TIME.test(remainder) || OTHER_DURATION.test(remainder) || CLOCK_OR_DATE.test(remainder) || /\blalu\b/i.test(remainder)) return undefined;

	// Keep time phrases attached to an observation or an adjacent report detail.
	const clauses = text.split(TIME_CLAUSE_BREAK).map((clause) => clause.trim()).filter(Boolean);
	const index = clauses.findIndex((clause) => clause.includes(match[0]));
	if (index === -1) return undefined;
	const detail = clauses[index]!.replace(match[0], " ").trim();
	if (!hasReportObservation(detail)) {
		const standaloneTime = !detail || /^(?:ya|bang|pak|bu|kak|terima kasih)(?:\s+(?:bang|pak|bu|kak))?$/i.test(detail);
		const locationDetail = /^(?:di|dekat|sekitar|pantai)\b/i.test(detail) && matchReportBeach(detail) !== null;
		if (!(standaloneTime || locationDetail)) return undefined;
		if (![clauses[index - 1], clauses[index + 1]].some((clause) => clause && hasReportObservation(clause))) return undefined;
	}

	const { now, amount, unit, singular } = match.groups!;
	if (now) return 0;
	const quantity = singular ? 1 : parseTimeAmount(amount!);
	const unitName = (singular?.slice(2) ?? unit!).toLowerCase();
	const offset = quantity * TIME_UNITS_MS[unitName]!;
	return Number.isSafeInteger(offset) && offset > 0 ? offset : undefined;
}

export type LaporResult =
	| { ok: true; beachLocation: string; likCodes: string[] }
	| { ok: false; missing: "location" | "signs"; clarification?: string };

export function parseLaporDetails(text: string, beachLocation = matchReportBeach(text)): LaporDetails & { startsWithSign: boolean } {
	// Explicit codes are authoritative, so prose cannot add an unrelated sign.
	const explicitCodes = [...text.normalize("NFKC").toLowerCase().matchAll(/\bwn-\d+\b/g)].map((match) => match[0]);
	if (explicitCodes.length) {
		const assessment = assessSignCodes(explicitCodes);
		if (!assessment) return { beachLocation, likCodes: [], clarifications: [], startsWithSign: false };
		return {
			beachLocation,
			likCodes: [...assessment.rankedCodes, ...assessment.unrankedCodes],
			clarifications: matchReportObservations(text, true).clarifications,
			startsWithSign: false,
		};
	}

	const { codes: likCodes, clarifications, startsWithSign } = matchReportObservations(text);
	return { beachLocation, likCodes, clarifications, startsWithSign };
}

export function parseLaporCommand(text: string): LaporResult {
	const { beachLocation, likCodes, clarifications: [clarification] } = parseLaporDetails(text);
	if (!beachLocation) return { ok: false, missing: "location" };
	if (!likCodes.length || clarification) return { ok: false, missing: "signs", ...(clarification && { clarification }) };
	return { ok: true, beachLocation, likCodes };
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
