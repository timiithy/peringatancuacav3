"""Pass native bot mentions from the WhatsApp receiver to the Samudra relay."""

from hashlib import sha256
import json


RECEIVER_COMPANIONS = {
    "send-api-DD93aPIQ.js": "fd53af112fc765cc69343aade96207cc7fd3ea862d81673f80284f29b11c0fe9",
    "identity-BNDkpR8N.js": "fcb2f13726cc3514b3ea4431fccb4046bd265ff60f3564061ed653d6f31ea9f0",
}


def verify_receiver_dependencies(directory, raw):
    for name, expected in RECEIVER_COMPANIONS.items():
        if sha256((directory / name).read_bytes()).hexdigest() != expected or name.encode() not in raw:
            raise ValueError("The receiver uses a different native mention or identity helper.")
    if (b"const mentionedJids = extractMentionedJids(msg.message);" not in raw
            or b"mentionedJids: mentionedJids ?? void 0" not in raw):
        raise ValueError("The receiver does not expose the reviewed native WhatsApp mention IDs.")
    _, processor, body = raw.partition(b"async function processMessage(params) {")
    if not processor or b"const account = inboundPolicy.account;" not in body.split(b"emitWhatsAppMessageReceivedHooksIfEnabled({", 1)[0]:
        raise ValueError("The receiver does not expose the reviewed WhatsApp account context.")


def mention_edits(group_id):
    group = json.dumps(group_id)
    received = "toInternalMessageReceivedContext(canonical)"
    emitter = "function emitWhatsAppMessageReceivedHooks(params) {\n\tconst canonical = deriveInboundMessageHookContext(params.ctx);"
    caller = "emitWhatsAppMessageReceivedHooksIfEnabled({\n\t\tcfg: params.cfg,\n\t\tctx: ctxPayload,"
    debounce = "const shouldDebounce = (msg) => {\n\t\t\t\tif (msg.mediaPath || msg.mediaType) return false;"
    return (
        (received, "samudraReceivedContext"),
        (emitter, emitter + """
	const samudraReceivedContext = toInternalMessageReceivedContext(canonical);
	if (params.ctx.SamudraBotMentioned === true) {
		samudraReceivedContext.metadata = { ...samudraReceivedContext.metadata, samudraBotMentioned: true };
	}"""),
        (caller, f"""emitWhatsAppMessageReceivedHooksIfEnabled({{
		cfg: params.cfg,
		ctx: {{
			...ctxPayload,
			SamudraBotMentioned: params.msg.chatType === "group" && params.msg.chatId === {group}
				&& params.msg.isBatched !== true
				&& getMentionIdentities(params.msg, account.authDir)
					.some(target => identitiesOverlap(getSelfIdentity(params.msg, account.authDir), target))
		}},"""),
        (debounce, debounce.replace("\n", f"\n\t\t\t\tif (msg.chatType === \"group\" && msg.chatId === {group}) return false;\n", 1)),
    )


def internal_hook_edits():
    plugin_hook = 'if (hookRunner?.hasHooks("message_received")) fireAndForgetBoundedHook('
    emit_guard = """
	if (!shouldEmitWhatsAppMessageReceivedHooks({
		cfg: params.cfg,
		accountId: params.accountId
	})) return;
	emitWhatsAppMessageReceivedHooks({
		ctx: params.ctx,
		sessionKey: params.sessionKey
	});"""
    return (
        (plugin_hook, plugin_hook.replace("if (", "if (params.emitPluginHooks !== false && ", 1)),
        (emit_guard, """
	const emitPluginHooks = shouldEmitWhatsAppMessageReceivedHooks({
		cfg: params.cfg,
		accountId: params.accountId
	});
	if (!emitPluginHooks && params.ctx.SamudraBotMentioned !== true) return;
	emitWhatsAppMessageReceivedHooks({
		ctx: params.ctx,
		sessionKey: params.sessionKey,
		emitPluginHooks
	});"""),
    )


def replace_once(source, old, new):
    if source.count(old) != 1:
        raise ValueError("The WhatsApp receiver does not have the reviewed mention or debounce code.")
    return source.replace(old, new, 1)


def patch_receiver(raw, group_id, original_hash):
    source = raw.decode()
    previous_edits = mention_edits(group_id)
    edits = previous_edits + internal_hook_edits()
    if sha256(raw).hexdigest() != original_hash:
        # Accept the original tag update and repeat runs of the current update.
        for installed in (edits, previous_edits):
            restored = source
            try:
                for old, new in reversed(installed):
                    restored = replace_once(restored, new, old)
            except ValueError:
                continue
            if sha256(restored.encode()).hexdigest() == original_hash:
                source = restored
                break
        else:
            raise ValueError("The installed WhatsApp receiver differs from the reviewed version.")
    for old, new in edits:
        source = replace_once(source, old, new)
    return source.encode()
