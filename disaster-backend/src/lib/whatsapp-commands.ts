import { assessSignCodes } from "./strong-wind-signs";
import { matchReportBeach, matchReportObservations } from "./whatsapp-report-text";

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
