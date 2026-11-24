import { ALLOWED_BEACH_LOCATIONS, BEACH_REGISTRY } from "../types";
import { getActiveWarning } from "./crowdsource";
import { getLikLabel } from "./whatsapp-report-text";

const beaches = new Map<string, string>(BEACH_REGISTRY.map(({ slug, name }) => [slug, name]));

export function beachName(slug: string): string {
	return beaches.get(slug) ?? slug;
}

export function formatObservationList(codes: string[]): string {
	return codes.map((code) => `${getLikLabel(code)} (${code})`).join(", ");
}

export type WarningResult = {
	riskLevel?: string;
	decision?: { final_risk_level?: string; shouldDistribute?: boolean };
	reassurance?: { finalLevel?: string };
	beachLocation?: string;
	reportCount?: number;
	reporterCount?: number;
	firstReportAt?: number;
	lastReportAt?: number;
	ml?: { triggered_lik_codes?: string[] };
};

const warnings = {
	waspada: { status: "🟡 WASPADA", action: "Pantau kondisi dan peringatan resmi sebelum melaut." },
	siaga: { status: "🟠 SIAGA", action: "Tunda keberangkatan dan amankan perahu serta alat tangkap jika aman dilakukan." },
	ekstrem: { status: "🔴 BAHAYA (EKSTREM)", action: "Jangan melaut. Ikuti arahan petugas dan peringatan resmi." },
};

export function formatActiveWarning(slug: string, result: WarningResult, codes = result.ml?.triggered_lik_codes ?? []): string | null {
	if (result.decision?.shouldDistribute === false) return null;
	const level = (result.decision?.final_risk_level ?? result.reassurance?.finalLevel ?? result.riskLevel)?.toLowerCase();
	const key = level === "unsafe" ? "waspada" : level === "unsafe-high" ? "siaga" : level;
	if (key !== "waspada" && key !== "siaga" && key !== "ekstrem") return null;

	const { status, action } = warnings[key];
	const lines = [`Peringatan aktif di ${beachName(slug)} · ${status}`];
	if (codes.length) lines.push(`Tanda peringatan — ${formatObservationList(codes)}`);
	if (typeof result.reportCount === "number" && typeof result.reporterCount === "number") {
		lines.push(`Laporan — ${result.reportCount} · Pelapor unik teridentifikasi — ${result.reporterCount}`);
	}
	lines.push(`Rekomendasi — ${action}`);
	return lines.join("\n");
}

export function noActiveWarning(slug?: string | null): string {
	return `Saat ini belum ada peringatan aktif yang tercatat${slug ? ` di ${beachName(slug)}` : ""}.`;
}

export async function listActiveWhatsAppWarnings(beachFilter?: string | null): Promise<string[]> {
	const replies = await Promise.all((beachFilter ? [beachFilter] : ALLOWED_BEACH_LOCATIONS).map(async (beach) => {
		const warning = await getActiveWarning(beach);
		if (!warning) return null;
		return warning.alertEvent
			? formatActiveWarning(beach, warning.alertEvent, warning.codes)
			: `Ada catatan peringatan aktif di ${beachName(beach)}. Tingkat dan rekomendasinya belum tersedia.`;
	}));
	return replies.filter((reply) => reply !== null);
}
