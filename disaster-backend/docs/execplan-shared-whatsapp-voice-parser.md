# Interpret raw WhatsApp voice transcripts in the backend

This living ExecPlan follows `disaster-backend/.agent/PLANS.md`.

## Purpose / Big Picture

In the WhatsApp private pilot, the gateway forwards a voice transcript as received from Whisper. The backend normalizes it, matches its leading command, and returns a fixed reply. A clear report enters the existing report flow. A close command with supporting weather context gets a clarification. Ordinary speech stays silent.

## Progress

- [x] (2026-12-01) Trace the checked-in webhook and the local v3 pilot artifacts.
- [x] (2026-12-01) Implement command matching, persistence, and private gateway transport.
- [x] (2026-12-01) Verify application and adapter behavior locally.
- [ ] Verify the active voice release and fresh end-to-end evidence on the VPS.

## Surprises & Discoveries

The original voice adapter interprets and rewrites a transcript before calling the typed relay. The typed relay has another prefix check. Neither is part of the checked-in gateway hook. The local `samudra-voice-pilot-v3` package is available for comparison. The active VPS release and any applied alias patch require inspection on the VPS.

## Decision Log

The backend accepts exact supported command prefixes. Bounded near matches can prompt clarification. A near spoken report prefix also needs a unique beach and a recognized sign. Spoken `sekarang` resolves to the provider message timestamp only when competing time expressions are absent. Preserve original and normalized voice text alongside the saved structured report.

New received contexts have version 4 so older ignored voice notes stay out of the new flow. The relay checks the backend capability and all five delivery controls before forwarding. Explicit typed audio captions keep sharing the provider receipt with transcripts. Ordinary audio captions leave that receipt available to the transcript.

## Outcomes & Retrospective

The local backend suite passed 251 tests. The private adapter suite passed seven tests and the existing gateway/bridge suites passed six. The SQLite test verifies raw and normalized text, attribution, original time, ranked inference, provisional observations, and a single submission under duplicate callbacks. Live deployment and SQLite evidence remain pending.

## Context and Orientation

`disaster-backend/src/routes/openclaw-webhook.ts` accepts authenticated WhatsApp input. `disaster-backend/src/lib/whatsapp-commands.ts` resolves beaches and signs with `whatsapp-report-text.ts`. `disaster-backend/src/routes/report-submit.ts` persists reports and evaluates eligible observations. A gateway receipt records an attempt for a provider message ID and prevents a repeat send. The private pilot runs separately from the staging backend on the shared VPS.

## Plan of Work

Add backend command recognition before routing. Keep the original message for quoting and identity. Send parsed observation time and structured report fields through the existing submission handler. Store voice input metadata with that report. Add a private adapter that correlates received and transcribed events and forwards the original text. Preserve existing receipts and leave group traffic on the legacy path.

## Concrete Steps

From `disaster-backend`, run `bun test --isolate`. From the repository root, run `node --test openclaw-hooks/private-voice-pilot/private-voice-pilot.test.mjs`. The verification commands and scoped staging order are in `openclaw-hooks/private-voice-pilot/README.md`.

## Validation and Acceptance

A raw voice report with `Lapor, ombak besar di Pantai Lampuk sekarang` saves Wn-4 with the original provider time. A close command such as `Ngapor?` with a recognized location and observation returns a clarification and saves no report. `Saya lapar` is ignored. `Peringatan Lampuuk` uses the active-warning lookup. Repeated callbacks must leave one shared receipt and preserve the original observation, sender, and ID.

## Idempotence and Recovery

The gateway will share receipts across typed and voice events. Existing database rows require no migration. Existing observations and receipts remain in place during any deployment or rollback.

## Artifacts and Notes

The local release bundle contains the backend Docker context and the private gateway module sources, tests, and runbook. The active deployment and SQLite evidence are external to this checkout.

## Interfaces and Dependencies

The authenticated WhatsApp webhook accepts `inputSource: "voice"` for original transcripts. The report submission endpoint keeps its legacy GET contract and accepts voice metadata over an authenticated internal POST. The implementation uses the existing TypeScript parser and Hono routes.
