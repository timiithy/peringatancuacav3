import { redis } from "./redis";
import { inArray } from "drizzle-orm";
import { getDb } from "../db";
import { reports } from "../db/schema";

export const QUEUE_PREFIX = "reports:observed:v1";
const WARNING_PREFIX = "warnings:active";

export type ActiveWarning = {
	codes: string[];
	triggeredAt: number;
	alertId: string;
	alertEvent?: Record<string, unknown>;
};

export async function processReport(
	beachLocation: string,
	likCodes: string[],
	windowMs: number,
	threshold: number,
	observedAt: number,
	reportId: string,
): Promise<{ triggeredCodes: string[]; codeCounts: Record<string, number> }> {
	const now = Date.now();
	const windowStart = now - windowMs;
	const triggeredCodes: string[] = [];
	const codeCounts: Record<string, number> = {};
	if (!Number.isFinite(observedAt) || observedAt > now || observedAt < windowStart) {
		return { triggeredCodes, codeCounts };
	}

	for (const code of likCodes) {
		const key = `${QUEUE_PREFIX}:${beachLocation}:${code.toLowerCase()}`;

		await redis.zAdd(key, { score: observedAt, value: reportId });
		await redis.zRemRangeByScore(key, "-inf", `(${windowStart}`);
		await redis.zRemRangeByScore(key, `(${now}`, "+inf");
		const count = await redis.zCard(key);

		codeCounts[code] = count;

		if (count >= threshold) {
			triggeredCodes.push(code);
		}
	}

	return { triggeredCodes, codeCounts };
}

export async function getReportEvidence(
	beachLocation: string,
	codes: string[],
	windowMs: number,
): Promise<{ reportCount: number; reporterCount: number; firstReportAt: number; lastReportAt: number }> {
	const now = Date.now();
	const observations = await Promise.all(codes.map((code) => {
		const key = `${QUEUE_PREFIX}:${beachLocation}:${code.toLowerCase()}`;
		return redis.zRangeByScoreWithScores(key, now - windowMs, now);
	}));
	const reportIds = new Set<string>();
	let firstReportAt = now;
	let lastReportAt = 0;
	for (const entries of observations) {
		for (const { value, score } of entries) {
			reportIds.add(value);
			firstReportAt = Math.min(firstReportAt, score);
			lastReportAt = Math.max(lastReportAt, score);
		}
	}
	const reporterIds = new Set<string>();
	const ids = [...reportIds];
	for (let start = 0; start < ids.length; start += 500) {
		const rows = await getDb().selectDistinct({ reporterId: reports.reporterId })
			.from(reports).where(inArray(reports.id, ids.slice(start, start + 500)));
		for (const { reporterId } of rows) if (reporterId) reporterIds.add(reporterId);
	}
	return { reportCount: ids.length, reporterCount: reporterIds.size, firstReportAt, lastReportAt: lastReportAt || now };
}

export async function resetQueues(beachLocation: string, codes: string[]): Promise<void> {
	for (const code of codes) {
		const key = `${QUEUE_PREFIX}:${beachLocation}:${code.toLowerCase()}`;
		await redis.del(key);
	}
}

export async function getActiveWarning(beachLocation: string): Promise<ActiveWarning | null> {
	const key = `${WARNING_PREFIX}:${beachLocation}`;
	const val = await redis.get(key);
	if (!val) return null;
	try {
		const warning = JSON.parse(val) as ActiveWarning | null;
		if (!warning || !Array.isArray(warning.codes)) return null;
		const decision = warning.alertEvent?.decision as { final_risk_level?: string; shouldDistribute?: boolean } | undefined;
		const reassurance = warning.alertEvent?.reassurance as { finalLevel?: string } | undefined;
		const level = decision?.final_risk_level ?? reassurance?.finalLevel ?? warning.alertEvent?.riskLevel;
		// Earlier backends also stored NORMAL evaluations under this active key.
		if (decision?.shouldDistribute === false || (typeof level === "string" && /^(?:normal|safe)$/i.test(level))) return null;
		return warning;
	} catch {
		return null;
	}
}

export async function setActiveWarning(
	beachLocation: string,
	codes: string[],
	alertId: string,
	ttlSeconds: number,
	alertEvent?: Record<string, unknown>,
): Promise<void> {
	const key = `${WARNING_PREFIX}:${beachLocation}`;
	const warning: ActiveWarning = {
		codes,
		triggeredAt: Date.now(),
		alertId,
		...(alertEvent ? { alertEvent } : {}),
	};
	await redis.set(key, JSON.stringify(warning), { EX: ttlSeconds });
}
