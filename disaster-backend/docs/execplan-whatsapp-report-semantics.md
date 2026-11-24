# Interpret and acknowledge WhatsApp coastal reports

This ExecPlan follows `disaster-backend/.agent/PLANS.md`.

## Purpose / Big Picture

Fishermen can report several coastal observations in one WhatsApp message. The system asks about specific missing details, records a complete report once, and replies using the backend recording and warning results.

## Progress

- [x] (2026-11-24) Trace OpenClaw ingress, report matching, persistence, evidence queues, and outbound replies.
- [x] (2026-11-24) Correct phrase classification and recognize explicit natural-language reporting intent.
- [x] (2026-11-24) Verify persisted observation arrays, distinct evidence counts, and coherent alert status.
- [x] (2026-11-24) Verify duplicate handling and fixed quoted replies with adapter tests.

## Surprises & Discoveries

The database already accepts an array of observations. The displayed reporter count sums individual sign queues and can count the same report twice. The status lookup reads recent alert history, while current warnings have separate expiring Redis records. The current observer hook can forward repeats and cannot prevent normal OpenClaw model dispatch.

Both submission paths previously stored NORMAL model evaluations as active warnings. The backend now writes the active record for a distributable warning and recognizes old NORMAL records as evaluations. The morning WhatsApp message reads the same active warning records as `!peringatan`.

## Decision Log

Keep the catalog and per-beach report thresholds. Present distinct persisted reports and identified reporters as separate counts. Use exact phrase evidence and conservative typo recovery, and ask a targeted follow-up when an observation lacks a distinguishing detail. Interpret explicit reporting language and keep ordinary WhatsApp conversation out of the report flow.

Read warning status from the active warning records and the backend's final risk decision. Use provider message IDs to prevent repeated processing. Provide an OpenClaw dispatch plugin for fixed replies so handled reports bypass model dispatch.

Use a level-specific recommendation from the final risk level in WhatsApp. The report keeps any model-specific recommendation in the stored model output. Use a new outbound stream so the upgraded bridge can persist its cursor without replaying entries that the previous bridge may have sent.

## Outcomes & Retrospective

The integration test stored three reports from two WhatsApp accounts in SQLite. Each report retained two ranked indicators and one provisional indicator. After the configured test threshold, both ranked codes were sent to inference together. The alert reported three distinct reports and two attributed reporters. Replaying a message ID produced no additional report or reply. The gateway adapter tests exercised direct and inline delivery with mocked requests. Gateway configuration, native quoted delivery, and any voice-transcript transformations remain unverified on the live installation.

## Context and Orientation

`openclaw-hooks/webhook-relay` forwards WhatsApp input. `disaster-backend/src/routes/openclaw-webhook.ts` interprets and submits reports. `whatsapp-report-text.ts` contains the Indonesian phrase vocabulary. `report-submit.ts` stores WhatsApp reports and calls the model after per-sign thresholds are reached. `crowdsource.ts` tracks those queues and active warnings. `docs/strong-wind-rule-mapping.md` defines each observation.

## Plan of Work

Recognize independent and compound observation phrases. Remove keyword aliases that assert unrelated observations and add contextual clarification. Pass all accepted indicators into a single submission. Preserve ranked and provisional treatment and use report IDs to compute evidence across matched indicators. Format reply and broadcast status from the same final warning result. Protect inbound processing with a Redis claim and let a supported OpenClaw dispatch plugin own handled messages.

## Concrete Steps

Run `bun test --isolate` from `disaster-backend`. From the repository root run `bun test --isolate openclaw-hooks/webhook-relay/handler.test.ts openclaw-hooks/coastal-report-dispatch/index.test.mjs openclaw-bridge/outbound-message.test.mjs` and `git -c core.whitespace=cr-at-eol diff --check`. On the configured gateway, run `openclaw plugins inspect coastal-report-dispatch --runtime --json` to verify the `before_dispatch` registration. Follow the deployment settings in `openclaw-hooks/coastal-report-dispatch/README.md`.

## Validation and Acceptance

`aku mau lapor awan turun bergerombol di Pantai Samas` must enter the existing report flow. `awan gelap`, `awn gelap`, and `awn glp` must get the same response. A single report can persist several codes, while a compound phrase containing `dan` can resolve to one code. Replaying the same WhatsApp message ID must avoid a second report and reply. A status query without active warnings must return `belum ada peringatan aktif yang tercatat`.

## Idempotence and Recovery

Reuse the persisted reporting receipt and the original message identifier. Live transport verification requires the configured WhatsApp gateway. Existing observations remain in the same storage format.

## Artifacts and Notes

The tests exercise webhook requests without sending WhatsApp messages.

## Interfaces and Dependencies

Keep `!lapor`, `!peringatan`, and the existing report APIs. Use the existing Redis and SQLite clients. The OpenClaw dispatch plugin uses its gateway host's plugin interface.

The final revision records the integration evidence, bridge rollout details, and remaining live verification.
