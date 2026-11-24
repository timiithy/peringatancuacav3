import { OPENCLAW_BROADCAST_GROUPS } from "../config";
import { redis } from "./redis";

export const OPENCLAW_OUTBOUND_STREAM = "openclaw:outbound:v2";

export async function sendOpenClawAlert(text: string, excludeChatId?: string): Promise<void> {
	const targets = OPENCLAW_BROADCAST_GROUPS.filter((chatId) => chatId !== excludeChatId);
	if (!targets.length) return;
	await redis.xAdd(OPENCLAW_OUTBOUND_STREAM, "*", {
		text,
		target: targets.join(","),
		timestamp: String(Date.now()),
		type: "broadcast",
	});
	console.log(`[openclaw] queued broadcast: ${(text || "").substring(0, 60)}`);
}

export async function sendOpenClawReply(toChatId: string, text: string): Promise<void> {
	await redis.xAdd(OPENCLAW_OUTBOUND_STREAM, "*", {
		text,
		target: toChatId,
		timestamp: String(Date.now()),
		type: "reply",
	});
	console.log(`[openclaw] queued reply to ${toChatId}: ${(text || "").substring(0, 60)}`);
}
