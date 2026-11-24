# Match beach names and weather observations in WhatsApp report text

This ExecPlan follows `disaster-backend/.agent/PLANS.md`. Maintain its progress, decisions, discoveries, and outcomes as the work proceeds.

## Purpose / Big Picture

A reporter can use familiar phrasing or make a small spelling mistake in a WhatsApp `!lapor` report. Text produced by Whisper can use the same parser. For example, `!lapor Bantai lampu, belum bang tinggi waktu=sekarang` should resolve to Pantai Lampuuk and `Wn-4`. A clear report continues through the existing submission flow without a confirmation step.

## Progress

- [x] (2026-11-24) Read the Whisper samples and trace the WhatsApp report path and the project’s indicator definitions.
- [x] (2026-11-24) Implement the beach and indicator vocabulary, normalization, and one-edit matching.
- [x] (2026-11-24) Verify the parser and the WhatsApp webhook with representative transcripts and ambiguity cases.

## Surprises & Discoveries

The checked-out webhook accepts incoming text beginning with `!lapor`. The checked-out code contains no Whisper integration. The parser can also be called directly with transcript text. The report backend can already validate all 17 codes.

The samples include changes much larger than one character, such as `belum bang` for `gelombang`. They also include `sama`, an everyday Indonesian word that needs location context before it can mean Samas. Depok has no misspelling in the supplied samples.

The default backend test runner shares module mocks across files. The existing webhook mock for `openclaw.ts` supplies `sendOpenClawReply`, while the report tests also import `sendOpenClawAlert`. Running the files in isolation allows each test to use its own mocks. The project-wide TypeScript check emits errors in existing backend modules and scripts. The changed matcher and webhook test pass the targeted check.

## Decision Log

Keep the existing WhatsApp report entry point and submission behavior. Match normalized vocabulary first and limit fuzzy correction to one character insertion, deletion, substitution, or adjacent swap. This avoids broad guesses about reportable conditions. Treat the observed Whisper substitutions as vocabulary entries and require weather context for shared words such as `awan` and `angin`.

Use the beach registry for canonical names and the existing Wn policy for observation codes. Keep explicit codes authoritative. Reject a report when matching finds multiple beach IDs. Retain more than one observation when separate phrases identify them.

Apply fuzzy corrections to beach candidates in location positions and to phrases with more than one weather word. A short single word stays in the exact vocabulary. Apply recognized negation before emitting an observation code. Treat wording such as `bintang tidak terlihat` as a distinct observation with its own vocabulary entry.

## Outcomes & Retrospective

The WhatsApp command parser resolves variants for all five beaches and all 17 Wn indicators. The webhook test verifies that a matched transcript produces one immediate report submission using the original observation time and message ID. The parser preserves explicit codes and keeps the five beach IDs and 17 observation IDs expected by the existing backend. The full backend suite recorded 231 passes with file isolation.

## Context and Orientation

`disaster-backend/src/lib/whatsapp-commands.ts` parses report commands and formats alert replies. `disaster-backend/src/routes/openclaw-webhook.ts` passes a `!lapor` message to that parser, submits its structured report, and replies with the result. `disaster-backend/src/types.ts` lists the five beaches. `docs/strong-wind-rule-mapping.md` defines the Wn-1 through Wn-17 observations and their eligibility for inference.

## Plan of Work

`disaster-backend/src/lib/whatsapp-report-text.ts` holds the beach and indicator vocabularies, normalization, and one-edit matching. `whatsapp-commands.ts` reuses it for `!lapor` and `!peringatan`. The webhook still receives the original message for time handling. Parser cases cover the supplied Whisper samples, all 17 indicator codes, exact aliases, realistic typos, and negated observations. The webhook test exercises the normal entry point with a sample transcript.

## Concrete Steps

From `disaster-backend`, run `bun test src/lib/whatsapp-commands.test.ts src/routes/openclaw-webhook.test.ts` and expect 87 passes. Run `bun test --isolate` for full backend coverage and expect 231 passes. Run `bun x --no-install tsc --noEmit --target esnext --module preserve --moduleResolution bundler --strict --skipLibCheck --verbatimModuleSyntax --noUncheckedIndexedAccess src/lib/whatsapp-commands.test.ts src/routes/openclaw-webhook.test.ts` to check the affected modules and their dependencies.

## Validation and Acceptance

A report such as `!lapor Bantai lampu, belum bang tinggi waktu=sekarang` must forward the canonical beach and `Wn-4` through the existing endpoint. A report that names two beaches should get the existing location prompt. The phrase `tidak ada ombak besar` should produce no wave observation. `WN-16` should continue to take precedence over surrounding weather prose.

## Idempotence and Recovery

The parser is a pure function of its input. Tests use a mocked report endpoint. No deployment configuration or data migration is needed for the code change.

## Artifacts and Notes

The supplied sample spellings are represented in parser and webhook test cases. The local checkout can verify matching after text arrives at the parser.

## Interfaces and Dependencies

Keep `parseLaporCommand(text: string)` and its result type compatible with the webhook. Use TypeScript and standard JavaScript string operations. The matching code does not require a new package.

The final revision records the verified matcher boundaries, the test-isolation requirement, and the available TypeScript verification commands.
