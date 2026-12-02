# Samudra private voice parser

The private pilot forwards matching Whisper transcript events as `inputSource: "voice"` to the backend. The backend owns command recognition and returns a fixed inline reply. The adapter and relay replace `voice-adapter.mjs` and `pilot-relay.mjs` in the existing `/root/.openclaw/hooks/webhook-relay` hook. They use its existing `handler.ts`, `HOOK.md`, `handler.legacy.ts`, and `report-preview.mjs` files. The hook wrapper supplies the existing configuration and directories.

The relay checks the staging health response for raw transcript support and all five delivery settings before forwarding. A provider ID identifies both a typed audio caption and its transcript. Explicit typed audio captions retain their earlier priority when the received event arrives first. Ordinary audio placeholders and captions leave the receipt available to a later transcript. A newly captured received context uses version 4 in the existing `voice-v3/received` directory. Earlier context and receipt files stay available as history and the version check prevents old ignored notes from being reinterpreted.

## Verification before deployment

On the VPS, read the voice release pointer and run that release's verifier directly. The direct invocation accepts recovery release names containing underscores.

```bash
cat /root/samudra-voice-pilot/active-release
python3 "$(cat /root/samudra-voice-pilot/active-release)/voice-pilot.py" verify
```

The verifier reads the staging database and writes its evidence JSON inside the selected release. Check the active adapter and the release manifest for any earlier command-alias update. Capture only public verification output and hashes of the active hook modules. The hook directory and release also contain private config and artifacts.

## Staging order

Use the existing scoped staging deployment procedure to build the backend from the bundled `disaster-backend/` context and replace only the `backend` service in project `samudra-staging`. Keep `/root/samudra-submit-pilot/release-Lwqoq677/private/isolated.yml` in its verified Compose override stack, with its current database mount, network, environment, and credentials. After the backend update, its health response should show `whatsapp.rawVoiceTranscripts: true` and `false` for `delivery.sse`, `ws`, `push`, `iotMqtt`, and `whatsappBroadcast`.

With the active voice release established, inspect the root `/root/openclaw` gateway's container ownership, mount, hook files and event subscriptions. Test the bundled modules with `node --test openclaw-hooks/private-voice-pilot/private-voice-pilot.test.mjs`. Back up the two active modules and preserve their owner and permissions when installing the replacements. Restart only the root gateway and verify that its relay still subscribes to `message:received` and `message:transcribed`. The old adapter and relay can be restored as a pair, with the new backend retaining support for the old gateway requests.

## Live private verification

Use fresh voice notes in the selected private chat. Send a clear ranked report, a Wn-17 provisional report, a close command with a clear beach and sign, an ordinary phrase, and a warning lookup. Check persisted report IDs, original observation time and reporter attribution, both transcript representations for saved reports, and a prediction for the eligible ranked report. A close command should yield one clarification and zero report rows. The v4 attempt records and shared receipts contain only identifiers, hashes, command outcomes, and delivery status. The stored report metadata contains the transcript. The v3 verifier targets the earlier adapter and its release guardians, so v4 evidence should be read from the v4 attempt IDs and the SQLite report and prediction rows.
