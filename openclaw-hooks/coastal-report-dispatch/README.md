# OpenClaw coastal report dispatch

The plugin claims WhatsApp reports and `!peringatan` queries before the model runs. It forwards the original text, chat ID, sender ID, message ID, and provider timestamp to the backend. The backend returns the fixed reply with the original text quoted. Other messages follow the gateway's normal dispatch policy. [OpenClaw dispatch hooks](https://docs.openclaw.ai/plugins/hooks/messages)

## Gateway setup

On the gateway host, use an OpenClaw version that supports the `before_dispatch` hook. Make this directory available to the gateway process, set `OPENCLAW_WEBHOOK_TOKEN` to the backend credential, and set `BACKEND_WEBHOOK_URL` if the gateway uses a different address from `http://peringatan-backend:3000/api/openclaw/webhook`.

```sh
openclaw plugins install --link ./openclaw-hooks/coastal-report-dispatch
openclaw plugins inspect coastal-report-dispatch --runtime --json
```

Disable the `webhook-relay` internal hook when using this plugin, so the inline dispatcher is the only inbound relay for reporting. For a dedicated group that should accept unmentioned reports, set `requireMention: false` on that group's effective WhatsApp configuration. The backend includes the original text as a quote in the reply body. The gateway can also provide a native WhatsApp reply link through `replyToMode`. [Plugin CLI](https://docs.openclaw.ai/cli/plugins) · [WhatsApp group and reply settings](https://docs.openclaw.ai/channels/whatsapp)

Deploy the backend and outbound bridge together. The bridge sends fixed text and broadcasts using the gateway's `/tools/invoke` `message` tool, so gateway tool policy must permit that tool for the bridge credential. It reads `openclaw:outbound:v2` and persists its Redis cursor and confirmed delivery receipts. Allow the previous bridge to finish relevant deliveries before switching streams. Entries in the older stream are left intact. [Gateway tool endpoint](https://docs.openclaw.ai/gateway/tools-invoke-http-api)

## Behavior and verification

A known WhatsApp message ID is claimed once for up to seven days. When the gateway cannot provide an ID, a known sender and the original provider timestamp allow a fallback identity. Distinct messages from the same account remain separate reports. The reporter count credits their account once per alert.

When either the beach or the natural sign is missing, the bot asks for that detail. The reporter can reply with just the answer in the same chat within five minutes. When both details are missing, the bot asks for a complete report. A typed or voice report without an observation time uses the original WhatsApp message timestamp, including when a reply completes the report. The reporter can also include `sekarang`, a phrase such as `1 jam yang lalu`, or an explicit time with a time zone. The backend applies the observation freshness window to the resulting time. Reports with unclear observation times are saved in history.

The local test suite uses real SQLite with stubbed Redis and inference for the report flow, plus mocked gateway requests for delivery. Verify plugin registration, real WhatsApp delivery and any existing voice transcription in the deployed gateway before relying on them.
