import { BEACH_REGISTRY, type BeachLocation } from "../types";
import type { SignCode } from "./strong-wind-signs";

const BEACH_VARIANTS: Record<BeachLocation, readonly string[]> = {
	pantai_lampuuk: ["bantai lampu", "lampuk", "lampu uk", "lampu", "lampo", "lampok"],
	pantai_lhoknga: ["lok ngah", "lo ngak", "rangah", "lhok nga"],
	pantai_ulee_lheue: ["ulhee", "ule le ue", "uleh leue", "ule lheue", "ulee lheu", "uleelheue"],
	pantai_depok: ["de pok"],
	pantai_samas: ["sa mas", "pantai sama", "bantai sama", "di sama"],
};

type SignVocabulary = { label: string; variants: readonly string[]; pattern?: RegExp; matchLabel?: false };

const LIK_LABELS: Record<SignCode, SignVocabulary> = {
	"Wn-1": {
		label: "Awan turun",
		variants: [
			"awan merendah", "awan turun ke bawah", "awan tampak turun", "awan bergerak turun", "gumpalan awan turun",
			"awan turun bergerombol", "awan turun dan membentuk gumpalan", "awan turun dan bergumpal",
			"awan turun lalu bergumpal",
		],
	},
	"Wn-2": {
		label: "Awan bergumpal",
		variants: [
			"awan menggumpal", "awan gumpal", "awan saling mendekat", "awan menyatu", "awan saling mendekat dan menyatu",
			"gumpalan awan menyatu", "gumpalan awan saling mendekat", "gumpalan awan tampak saling mendekat",
		],
		pattern: /awan (?:hitam|gelap) (?:dan )?(?:bergumpal|menggumpal|menyatu)/,
	},
	"Wn-3": {
		label: "Kilat",
		variants: ["petir", "kliat", "klat", "kilat menyambar", "kilat berbalas", "kilatan petir", "petir menyambar"],
	},
	"Wn-4": {
		label: "Ombak besar",
		variants: [
			"ombak tinggi", "ombak giang", "ombak deras", "ombak jadi besar", "ombak makin besar",
			"gelombang tinggi", "gelombang besar", "gelombang laut tinggi", "gelombang laut besar",
			"gelombang laut berubah pola dari kecil dan sering hingga besar dan rapat",
		],
		pattern: /ombak\s*(?:besar|tinggi|giang|deras)|gelombang\s*(?:tinggi|besar)/,
	},
	"Wn-5": {
		label: "Lumba-lumba",
		matchLabel: false,
		variants: [
			"lumbalumba mendekat", "lumba lumba mendekat", "lumba lumba mendekati perahu", "lumba lumba menggiring perahu",
		],
	},
	"Wn-6": {
		label: "Burung camar",
		matchLabel: false,
		variants: ["camar terbang cepat sambil bersuara keras", "camar terbang tergesa sambil bersuara keras", "camar terbang cepat dan bersuara keras"],
	},
	"Wn-7": {
		label: "Peralihan angin",
		variants: [
			"pergantian angin", "angin berganti", "angin berubah arah", "angin barat ke timur",
			"angin barat ke angin timur", "angin barat beralih ke angin timur", "angin barat berubah ke timur",
		],
	},
	"Wn-8": {
		label: "Langit mendung",
		variants: ["mendung", "langit berawan", "langit tertutup awan", "awan menutupi langit", "awan gelap menutupi langit", "awan gelap dan menutupi langit"],
	},
	"Wn-9": {
		label: "Hujan saat angin timur",
		variants: [
			"hujan deras saat angin timur", "hujan lebat saat angin timur", "hujan turun saat angin timur",
			"hujan waktu angin timur", "hujan angin timur", "angin timur dan hujan",
			"awan tebal saat angin timur", "langit tertutup awan tebal saat angin timur",
		],
		pattern: /hujan(?: (?:deras|lebat|turun|besar))? (?:saat|dan|dengan|ketika|waktu|disertai) angin timur|angin timur (?:dan|dengan|disertai) hujan/,
	},
	"Wn-10": {
		label: "Cerah saat angin barat",
		matchLabel: false,
		variants: ["langit cerah tanpa awan saat angin barat", "cerah tanpa awan saat angin barat", "cerah dan tanpa awan saat angin barat", "angin barat dan langit cerah tanpa awan", "angin barat langit cerah tanpa awan"],
	},
	"Wn-11": {
		label: "Suara gemuruh",
		variants: ["bunyi gemuruh", "terdengar gemuruh", "gemuruh keras", "suara bergemuruh", "bunyi bergemuruh"],
	},
	"Wn-12": {
		label: "Bintang berkelap-kelip",
		matchLabel: false,
		variants: ["bintang kelap kelip saat angin barat", "bintang berkelap kelip saat angin barat", "bintang berkedip saat angin barat", "bintang berkelap kelip di malam hari saat angin barat"],
	},
	"Wn-13": {
		label: "Bintang tidak terlihat",
		matchLabel: false,
		variants: [
			"bintang tak terlihat", "bintang tidak tampak", "bintang tidak kelihatan", "bintang tak tampak",
			"bintang enggak kelihatan", "bintang nggak kelihatan", "bintang gak kelihatan", "bintang menghilang",
			"bintang hilang", "tidak terlihat bintang", "tidak tampak bintang", "tidak ada bintang", "nggak kelihatan bintang",
		].flatMap((phrase) => [`${phrase} saat angin timur`, `${phrase} di malam hari saat angin timur`, `angin timur dan ${phrase}`]),
	},
	"Wn-14": {
		label: "Bintang dekat bulan",
		variants: ["bintang di dekat bulan", "bintang sejajar dengan bulan", "bintang di samping bulan", "bintang di lingkaran bulan", "bulan didekati bintang"],
	},
	"Wn-15": {
		label: "Kecoa beterbangan",
		variants: ["kecoa terbang", "kecoak terbang", "kecoak beterbangan", "kecoa berterbangan", "lipas terbang", "lipas beterbangan"],
	},
	"Wn-16": {
		label: "Bulan di capit Bintang Kala",
		variants: ["bulan di antara capit bintang kala", "bulan di antara dua capit kalajengking", "bulan di antara capit rasi kalajengking", "bulan di tengah capit kalajengking", "bulan di capit kala jengking"],
	},
	"Wn-17": {
		label: "Paus mengibaskan ekor",
		variants: [
			"paus kibas ekor", "paus mengibas ekor", "paus muncul ke permukaan dan mengibaskan ekor",
			"ikan paus muncul ke permukaan dan mengibaskan ekor", "paus muncul dan mengibaskan ekor",
		],
	},
};

// These Whisper substitutions are meaningful only as part of a weather phrase.
const TRANSCRIPT_WORD_VARIANTS = new Map([
	["ombak", ["omok"]],
	["gelombang", ["glombang", "belum bang"]],
	["awan", ["awal"]],
	["angin", ["amin"]],
]);

const LOCATION_CUES = new Set(["di", "dari", "ke", "pantai", "bantai", "dekat", "sekitar"]);
const NEGATIONS = new Set(["tidak", "tak", "bukan", "belum", "tanpa", "tiada", "enggak", "nggak", "gak", "ga"]);
const NEGATION_FILLERS = new Set(["ada", "lagi", "terlalu", "terasa", "sedang", "pernah", "melihat", "mendengar", "merasakan", "terdengar", "terlihat", "tampak", "terjadi"]);
const SIGN_NOUN_PREFIXES = new Set(["burung", "ikan", "gumpalan"]);
const LIST_CONNECTORS = new Set(["dan", "atau", "maupun", "serta"]);

function words(text: string): string[] {
	return text.match(/[\p{L}\p{N}]+/gu) ?? [];
}

export const REPORT_START = /^(?:!lapor|(?:\b(?:aku|saya|kami|kita)\s+)?(?:(?:mau|ingin|mohon|hendak|minta|izin|ijin)\s+)?(?:lapor(?:kan)?|melaporkan))(?![\p{L}\p{N}_])/u;
export const GREETING = /^(?:halo|hai|permisi)[,\s]+/;

function reportBody(text: string): string {
	return text.normalize("NFKC").toLowerCase().trim()
		.replace(GREETING, "").replace(REPORT_START, "").replace(/^!?peringatan\b/, "")
		.replace(/\bwaktu[ \t]*=[ \t]*\S+/g, " ");
}

// Damerau–Levenshtein with a cutoff of one, excluding equality.
export function oneEditAway(actual: string, expected: string): boolean {
	const lengthDifference = actual.length - expected.length;
	if (Math.abs(lengthDifference) > 1 || actual === expected) return false;

	let first = 0;
	while (first < Math.min(actual.length, expected.length) && actual[first] === expected[first]) first++;
	if (lengthDifference === 1) return actual.slice(first + 1) === expected.slice(first);
	if (lengthDifference === -1) return actual.slice(first) === expected.slice(first + 1);
	return actual.slice(first + 1) === expected.slice(first + 1)
		|| (actual[first] === expected[first + 1] && actual[first + 1] === expected[first]
			&& actual.slice(first + 2) === expected.slice(first + 2));
}

type Span = { start: number; end: number };

function overlaps(left: Span, right: Span): boolean {
	return left.start < right.end && right.start < left.end;
}

const BEACH_NAMES = BEACH_REGISTRY.map(({ slug, name }) => {
	const canonical = words(name.toLowerCase()).slice(1);
	const aliases = [canonical, ...BEACH_VARIANTS[slug].map(words)];
	return { slug, canonical, aliases };
});

export function matchReportBeach(text: string): BeachLocation | null {
	const tokens = words(reportBody(text).replace(/\b(di|ke|dari)(pantai)\b/g, "$1 $2"));
	const matches = new Set<BeachLocation>();
	const exactSpans: Span[] = [];
	for (let start = 0; start < tokens.length; start++) {
		for (const { slug, aliases } of BEACH_NAMES) {
			for (const alias of aliases) {
				if (alias.every((word, offset) => tokens[start + offset] === word)) {
					matches.add(slug);
					exactSpans.push({ start, end: start + alias.length });
				}
			}
		}
	}

	const knownSpans = [...exactSpans];
	for (let start = 0; start < tokens.length; start++) {
		const previous = tokens[start - 1] ?? "";
		const followsOtherBeach = LIST_CONNECTORS.has(previous) && knownSpans.some(({ end }) => end === start - 1);
		if (start > 0 && !LOCATION_CUES.has(previous) && !followsOtherBeach) continue;
		for (const { slug, canonical } of BEACH_NAMES) {
			const end = start + canonical.length;
			const candidate = tokens.slice(start, end).join(" ");
			// "sama" is also a conjunction. Its location forms are explicit aliases.
			if (end > tokens.length || candidate === "sama") continue;
			if (exactSpans.some((span) => overlaps(span, { start, end }))) continue;
			if (oneEditAway(candidate, canonical.join(" "))) {
				matches.add(slug);
				knownSpans.push({ start, end });
			}
		}
	}

	return matches.size === 1 ? matches.values().next().value ?? null : null;
}

const SIGN_NOUNS = /\b(awan|awal|gelombang|glombang|ombak|angin|amin|langit|bintang|bulan|suara|bunyi|ekor|hujan|perahu|camar|kecoak?|air|laut|kilat|petir|lumba|paus|lipas|cuaca)nya\b/g;
const OBSERVATION_SUBJECTS = new Set([
	"awan", "langit", "kilat", "petir", "ombak", "omok", "gelombang", "glombang", "air", "laut", "pasang",
	"lumba", "lumbalumba", "burung", "camar", "angin", "hujan", "suara", "bunyi", "bintang", "bulan",
	"kecoa", "kecoak", "lipas", "paus", "cuaca", "ikan", "cahaya",
]);
const VAGUE_OBSERVATION = /\b(?:aneh|berbeda|tidak (?:jelas|biasa|normal)|kurang jelas)\b/;

function transcriptVariants(phrase: string[]): string[][] {
	return phrase.reduce<string[][]>((variants, word) => variants.flatMap((prefix) =>
		[word, ...(TRANSCRIPT_WORD_VARIANTS.get(word) ?? [])].map((variant) => [...prefix, ...words(variant)])), [[]]);
}

const SIGN_PHRASES = (Object.entries(LIK_LABELS) as [SignCode, SignVocabulary][]).map(([code, entry]) => {
	const phrases = (entry.matchLabel === false ? entry.variants : [entry.label.toLowerCase(), ...entry.variants]).map(words);
	return {
		code,
		phrases,
		transcriptPhrases: phrases.flatMap((phrase) => transcriptVariants(phrase).slice(1)),
		pattern: entry.pattern && new RegExp(`\\b(?:${entry.pattern.source})\\b`, "g"),
	};
});

function phraseDistance(tokens: string[], start: number, phrase: string[]): number {
	if (start + phrase.length > tokens.length) return Infinity;
	let distance = 0;
	for (let offset = 0; offset < phrase.length; offset++) {
		const expected = phrase[offset]!;
		const actual = tokens[start + offset]!;
		if (actual === expected) continue;
		if (distance > 0 || phrase.length === 1 || expected.length < 4 || actual.length < 4
			|| NEGATIONS.has(expected) || NEGATIONS.has(actual) || !oneEditAway(actual, expected)) return Infinity;
		distance++;
	}
	return distance;
}

function isNegated(tokens: string[], start: number): boolean {
	let previous = start - 1;
	// A match can start inside a noun phrase like "burung camar" or "ikan paus".
	if (SIGN_NOUN_PREFIXES.has(tokens[previous] ?? "")) previous--;
	while (previous >= 0 && NEGATION_FILLERS.has(tokens[previous]!)) previous--;
	return NEGATIONS.has(tokens[previous] ?? "");
}

type SignMatch = Span & { code: SignCode };

function insideNegation(tokens: string[], span: Span, negated: Span[]): boolean {
	const followsNegatedItem = LIST_CONNECTORS.has(tokens[span.start - 1] ?? "")
		&& negated.some(({ end }) => end === span.start - 1);
	return isNegated(tokens, span.start) || followsNegatedItem || negated.some((other) => overlaps(other, span));
}

function positiveMatches(tokens: string[], matches: SignMatch[]) {
	const negated: Span[] = [];
	const positive = matches.filter((match) => {
		if (insideNegation(tokens, match, negated)) {
			negated.push(match);
			return false;
		}
		return true;
	});
	return { positive, negated };
}

function matchSignClause(tokens: string[]) {
	const exact: SignMatch[] = [];
	const fuzzy: SignMatch[] = [];
	const clause = tokens.join(" ");
	for (const { code, phrases, transcriptPhrases, pattern } of SIGN_PHRASES) {
		for (let start = 0; start < tokens.length; start++) {
			for (const phrase of phrases) {
				const distance = phraseDistance(tokens, start, phrase);
				if (distance > 1) continue;
				const match = { code, start, end: start + phrase.length };
				(distance === 0 ? exact : fuzzy).push(match);
			}
			for (const phrase of transcriptPhrases) {
				if (phrase.every((word, offset) => tokens[start + offset] === word)) {
					exact.push({ code, start, end: start + phrase.length });
				}
			}
		}
		if (!pattern) continue;
		for (const match of clause.matchAll(pattern)) {
			const start = clause.slice(0, match.index).split(" ").length - 1;
			const matchedWords = words(match[0]);
			exact.push({ code, start, end: start + matchedWords.length });
		}
	}

	const specific = exact.filter((match) => !exact.some((other) =>
		other.code !== match.code && other.start <= match.start && other.end >= match.end
		&& other.end - other.start > match.end - match.start));
	const unmatched = fuzzy.filter((match) => !exact.some((other) => overlaps(match, other)));
	const ambiguous = [
		...specific.filter((match) => specific.some((other) =>
			other.code !== match.code && other.start === match.start && other.end === match.end)),
		...unmatched.filter((match) => unmatched.some((other) => other.code !== match.code && overlaps(match, other))),
	];
	const candidates = [...specific, ...unmatched].filter((match) => !ambiguous.includes(match));
	const { positive, negated } = positiveMatches(tokens, candidates.sort((left, right) => left.start - right.start));
	return { positive, negated, ambiguous: ambiguous.filter((match) => !insideNegation(tokens, match, negated)) };
}

const CLARIFICATIONS = [
	[/\b(?:(?:awan|awal) (?:gelap|hitam|rendah)|langit (?:gelap|hitam|merah|kemerahan))\b/g, "Awannya turun, bergumpal atau menyatu, atau menutupi langit?"],
	[/\b(?:awan|awal) tebal\b/g, "Apakah awan tebal terlihat saat angin timur?"],
	[/\b(?:hujan\w*)\b/g, "Apakah hujan terjadi saat angin timur?"],
	[/\b(?:angin|amin) (?:kencang|kencnag|ribut|keras|deras|kuat)\b/g, "Apakah arah angin berubah dari barat ke timur?"],
	[/\b(?:bintang (?:tak|tidak|nggak|enggak|gak) (?:terlihat|tampak|kelihatan)|(?:tak|tidak|nggak) (?:ada|terlihat|tampak|kelihatan) bintang|bintang (?:menghilang|hilang))\b/g, "Apakah bintang tidak terlihat saat angin timur?"],
	[/\bbintang (?:berkelap kelip|kelap kelip|berkedip)\b/g, "Apakah bintang berkelap-kelip saat angin barat?"],
	[/\b(?:langit cerah|cerah tanpa awan)\b/g, "Apakah langit cerah tanpa awan saat angin barat?"],
	[/\b(?:lumba lumba|lumbalumba)\b/g, "Apakah lumba-lumba mendekati atau seperti menggiring perahu?"],
	[/\b(?:burung camar|camar)\b/g, "Apa yang dilakukan burung camar, misalnya terbang cepat sambil bersuara keras?"],
	[/\bpaus\b/g, "Apakah paus mengibaskan ekornya?"],
	[/\b(?:cuaca (?:buruk|ekstrem|aneh|tidak biasa|jelek)|air (?:laut )?naik|pasang (?:tinggi|besar)|angin puting beliung|ikan (?:naik|muncul|loncat))\b/g, "Tanda alam apa lagi yang terlihat, misalnya ombak besar, petir, atau langit mendung?"],
] as const;

function findClarification(tokens: string[], segment: Span, matches: SignMatch[], negated: Span[]): string | undefined {
	const clause = tokens.slice(segment.start, segment.end).join(" ");
	for (const [pattern, question] of CLARIFICATIONS) {
		for (const match of clause.matchAll(pattern)) {
			const start = segment.start + clause.slice(0, match.index).split(" ").length - 1;
			const span = { start, end: start + words(match[0]).length };
			if (NEGATIONS.has(tokens[span.end] ?? "")) continue;
			if (!insideNegation(tokens, span, negated) && !matches.some((accepted) => overlaps(accepted, span))) return question;
		}
	}
}

function observationSegments(tokens: string[], matches: Span[]): Span[] {
	const segments: Span[] = [];
	let start = 0;
	for (let end = 0; end < tokens.length; end++) {
		const covered = matches.some((match) => match.start <= end && end < match.end);
		if (!covered && (LIST_CONNECTORS.has(tokens[end]!) || tokens[end] === "sama")) {
			segments.push({ start, end });
			start = end + 1;
		}
	}
	segments.push({ start, end: tokens.length });
	return segments;
}

function unclearObservation(tokens: string[], segment: Span, matched: Span[], negated: Span[]): string | undefined {
	for (let start = segment.start; start < segment.end; start++) {
		const previous = tokens[start - 1] ?? "";
		if (!OBSERVATION_SUBJECTS.has(tokens[start]!) || LOCATION_CUES.has(previous)) continue;
		const subject = { start, end: start + 1 };
		if (insideNegation(tokens, subject, negated) || matched.some((span) => overlaps(span, subject))) continue;
		const nextMatch = matched.find((span) => span.start > start && span.start < segment.end);
		const phrase = tokens.slice(start, nextMatch?.start ?? segment.end).join(" ")
			.replace(/\b(?:di|dari|dekat|sekitar) (?:pantai|bantai)\b.*$/, "").trim();
		if (/^bulan (?:(?:yang )?lalu|ini|depan)\b/.test(phrase)) continue;
		if (!VAGUE_OBSERVATION.test(phrase) && (matched.some((span) => overlaps(span, segment))
			|| tokens.slice(segment.start, segment.end).some((word) => NEGATIONS.has(word)))) continue;
		return `Bisa jelaskan apa yang terlihat pada bagian “${phrase.slice(0, 120)}”?`;
	}
}

export function matchReportObservations(text: string, explicitCodes = false) {
	const clauses = reportBody(text).replace(/\b(di|ke|dari)(pantai|bantai)\b/g, "$1 $2")
		.replace(/\bawn\b/g, "awan").replace(/\bglp\b/g, "gelap").replace(SIGN_NOUNS, "$1")
		.split(/[.!?;,\r\n]+|\b(?:tapi|tetapi|namun|melainkan|sedangkan)\b/);
	const codes = new Set<SignCode>();
	const clarifications: string[] = [];
	let startsWithSign = false;
	for (const [index, clause] of clauses.entries()) {
		const tokens = words(clause);
		const { positive, negated, ambiguous } = matchSignClause(tokens);
		if (index === 0) startsWithSign = positive.some(({ start }) => start === 0);
		for (const { code } of positive) codes.add(code);
		const spans = [...positive, ...negated, ...ambiguous].sort((left, right) => left.start - right.start);
		for (const segment of observationSegments(tokens, spans)) {
			if (explicitCodes && tokens.slice(segment.start, segment.end).some((word, index, part) =>
				word === "wn" && /^\d+$/.test(part[index + 1] ?? ""))) continue;
			const targeted = findClarification(tokens, segment, positive, negated);
			const clarification = targeted ?? (ambiguous.some((span) => overlaps(span, segment))
				? "Ada tanda alam yang belum jelas. Bisa jelaskan lagi apa yang terlihat?"
				: unclearObservation(tokens, segment, positive, negated));
			if (clarification) clarifications.push(clarification);
		}
	}
	return { codes: [...codes], clarifications, startsWithSign };
}

export function getLikLabel(code: string): string {
	const canonical = code.toLowerCase().replace(/^wn-/, "Wn-");
	return Object.hasOwn(LIK_LABELS, canonical) ? LIK_LABELS[canonical as SignCode].label : code;
}
