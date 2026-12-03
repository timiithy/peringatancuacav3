import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createPilotHandler } from './pilot-relay.mjs';
import { createVoiceHandler, VoiceContextStore } from './voice-adapter.mjs';

const phone = '628123456789';
const sender = `${phone}@s.whatsapp.net`;
const sessionKey = `agent:samudra-reporting:whatsapp:direct:${sender}`;
const originalTimestamp = 1796106000;
const privateHealth = {
  ok: true, whatsapp: { rawVoiceTranscripts: true },
  delivery: { sse: false, ws: false, push: false, iotMqtt: false, whatsappBroadcast: false },
};

function fixture(t, { reply = { success: true, handled: true, command: 'clarify', reply: 'Perintah belum jelas.' },
  health = privateHealth, delivery = { ok: true, result: { messageId: 'sent-id' } } } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'samudra-voice-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const config = {
    enabled: true, readOnlyPilot: false, stagingSubmissionPilot: true, requireDeliveryIsolation: true,
    pilotPhone: phone, backendUrl: 'http://test-backend/api/openclaw/webhook', gatewayUrl: 'http://test-gateway',
    backendToken: 'test-inbound', gatewayToken: 'test-outbound', receiptsDirectory: join(directory, 'receipts'),
  };
  const requests = [];
  const legacyEvents = [];
  const fetchImpl = async (url, options) => {
    const { pathname } = new URL(url);
    requests.push({ pathname, body: options?.body && JSON.parse(options.body) });
    if (pathname === '/api/health') return Response.json(health);
    if (pathname === '/api/openclaw/webhook') return Response.json(reply);
    if (pathname === '/tools/invoke') return Response.json(delivery);
    throw new Error(`Unexpected URL ${url}`);
  };
  const voiceDirectory = join(directory, 'received');
  const logger = { log() {}, error() {} };
  const getConfig = () => config;
  const makeHandler = () => createVoiceHandler({ getConfig, voiceDirectory, logger, typedHandler:
    createPilotHandler({ getConfig, fetchImpl, logger, legacy: (event) => legacyEvents.push(event) }) });
  return { handler: makeHandler(), makeHandler, requests, legacyEvents, voiceDirectory, config };
}

function event(action, messageId, fields = {}) {
  return { type: 'message', action, sessionKey, context: {
    channelId: 'whatsapp', from: sender, conversationId: sender, messageId,
    ...(action === 'received' && { accountId: 'default', timestamp: originalTimestamp, content: '<media:audio>', mediaType: 'audio/ogg' }),
    ...fields,
  } };
}

const testGroup = '120363400010101010@g.us';
const otherGroup = '120363400020202020@g.us';

function groupEvent(action, messageId, fields = {}, chatId = testGroup) {
  return {
    ...event(action, messageId, { from: chatId, conversationId: chatId, isGroup: true,
      metadata: { senderId: sender }, ...fields }),
    sessionKey: `agent:samudra-reporting:whatsapp:group:${chatId}`,
  };
}

test('sends raw transcript once with its original metadata and delivers the backend decision', async (t) => {
  const { handler, makeHandler, requests, config } = fixture(t);
  const transcript = '  Ｎｇａｐｏｒ？  Ombak besar di Pantai Lampuk sekarang. ';
  await handler(event('received', 'voice-1'));
  assert.deepEqual(requests, []);
  const voice = event('transcribed', 'voice-1', { transcript, timestamp: 1796106030, from: `whatsapp:${sender}` });
  await Promise.all([handler(voice), handler(voice)]);
  await makeHandler()(voice);
  assert.deepEqual(requests.map((request) => request.pathname), ['/api/health', '/api/openclaw/webhook', '/tools/invoke']);
  assert.deepEqual(requests[1].body, { direction: 'incoming', from: sender, senderId: sender, chatId: sender,
    text: transcript, messageId: 'voice-1', timestamp: originalTimestamp, inputSource: 'voice', replyMode: 'inline' });
  assert.equal(requests[2].body.args.message, 'Perintah belum jelas.');
  const key = createHash('sha256').update(JSON.stringify([sender, 'voice-1'])).digest('hex');
  const receipt = JSON.parse(readFileSync(join(config.receiptsDirectory, `${key}.json`), 'utf8'));
  assert.equal(receipt.command, 'clarify');
  assert.equal(receipt.state, 'sent');
});

test('ordinary speech is decided by the backend and produces no WhatsApp send', async (t) => {
  const { handler, requests } = fixture(t, { reply: { success: true, handled: false } });
  await handler(event('received', 'voice-2', { content: 'catatan biasa', timestamp: undefined }));
  await handler(event('transcribed', 'voice-2', { transcript: 'Saya lapar.', timestamp: 1796106030 }));
  assert.deepEqual(requests.map((request) => request.pathname), ['/api/health', '/api/openclaw/webhook']);
  assert.equal(requests[1].body.text, 'Saya lapar.');
  assert.equal('timestamp' in requests[1].body, false);
});

test('an explicit caption and its transcript share the provider receipt', async (t) => {
  const { handler, requests } = fixture(t, { reply: { success: true, handled: true, command: 'lapor', reply: 'Laporan tercatat.' } });
  await Promise.all([
    handler(event('received', 'audio-caption', { content: '!lapor Wn-4 di Lampuuk waktu=sekarang' })),
    handler(event('transcribed', 'audio-caption', { transcript: 'Lapor, ombak besar di Lampuuk sekarang.' })),
  ]);
  assert.equal(requests.filter((request) => request.pathname === '/api/openclaw/webhook').length, 1);
  assert.equal(requests[1].body.inputSource, undefined);
  assert.equal(requests[2].body.args.message, 'Laporan tercatat.');
});

test('typed private messages reach the shared backend recognition', async (t) => {
  const { handler, requests } = fixture(t);
  await handler(event('received', 'typed-1', { content: 'Saya mau lapor ombak besar di Lampuuk', mediaType: undefined }));
  assert.equal(requests[1].body.text, 'Saya mau lapor ombak besar di Lampuuk');
  assert.equal(requests[1].body.inputSource, undefined);
});

test('groups are opt-in and unmatched senders or old contexts cannot forward transcripts', async (t) => {
  const { handler, requests, legacyEvents, voiceDirectory } = fixture(t);
  const context = new VoiceContextStore(voiceDirectory);
  const key = createHash('sha256').update(JSON.stringify([sender, 'old'])).digest('hex');
  context.remember(key, { version: 3, messageId: 'old', sessionKey, pilot: sender, accountId: 'default', from: sender, audio: true });
  await handler(event('transcribed', 'old', { transcript: 'Lapor' }));
  await handler(event('received', 'private-original'));
  await handler(event('transcribed', 'private-original', { transcript: 'Lapor', from: '628999999999@s.whatsapp.net' }));
  await handler(event('received', 'group', { isGroup: true }));
  await handler(event('transcribed', 'group', { isGroup: true, transcript: 'Lapor' }));
  assert.deepEqual(requests, []);
  assert.equal(legacyEvents.length, 1);
});

test('sends group text reports and plain follow-ups to staging under the real sender', async (t) => {
  const { handler, requests, config } = fixture(t);
  config.testGroupId = testGroup;
  for (const [messageId, content] of [['group-report', '!lapor ombak besar'], ['group-answer', 'Pantai Samas']]) {
    await handler(groupEvent('received', messageId, { content, mediaType: undefined }));
  }
  const forwarded = requests.filter(({ pathname }) => pathname === '/api/openclaw/webhook');
  const sent = requests.filter(({ pathname }) => pathname === '/tools/invoke');
  assert.deepEqual(forwarded.map(({ body }) => [body.text, body.chatId, body.senderId]), [
    ['!lapor ombak besar', testGroup, sender], ['Pantai Samas', testGroup, sender],
  ]);
  assert.deepEqual(sent.map(({ body }) => body.args.target), [testGroup, testGroup]);
});

test('mention-only group text requires the native bot tag and strips it from the report or answer', async (t) => {
  const { handler, requests, config } = fixture(t);
  config.testGroupId = testGroup;
  config.requireGroupTextMention = true;
  const message = { content: '@+628678901234 !lapor ombak besar', mediaType: undefined };
  await handler(groupEvent('received', 'literal-tag', message));
  await handler(groupEvent('received', 'tagged-someone-else', {
    ...message, metadata: { senderId: sender, samudraBotMentioned: false },
  }));
  await handler(groupEvent('received', 'plain-answer', { ...message, content: 'Pantai Samas' }));
  assert.deepEqual(requests, []);

  for (const [messageId, content] of [['native-tag', message.content], ['tagged-answer', '@12987654321 Pantai Samas']]) {
    await handler(groupEvent('received', messageId, { ...message, content,
      metadata: { senderId: sender, samudraBotMentioned: true },
    }));
  }
  const forwarded = requests.filter(({ pathname }) => pathname === '/api/openclaw/webhook');
  assert.deepEqual(forwarded.map(({ body }) => body.text), ['!lapor ombak besar', 'Pantai Samas']);

  await handler(event('received', 'private-no-tag', { content: '!lapor ombak besar di Pantai Samas', mediaType: undefined }));
  assert.equal(requests.filter(({ pathname }) => pathname === '/api/openclaw/webhook').at(-1).body.chatId, sender);
});

test('pairs a group voice transcript with its original group, sender, and timestamp', async (t) => {
  const { handler, requests, config } = fixture(t);
  config.testGroupId = testGroup;
  config.requireGroupTextMention = true;
  const transcript = 'Lapor ombak besar di Pantai Samas';
  await handler(groupEvent('received', 'group-audio'));
  await handler(groupEvent('transcribed', 'group-audio', { transcript }, otherGroup));
  await handler(groupEvent('transcribed', 'group-audio', { transcript, metadata: { senderId: '628999999999@s.whatsapp.net' } }));
  assert.equal(requests.length, 0);
  const original = groupEvent('transcribed', 'group-audio', { transcript, timestamp: originalTimestamp + 10 });
  await Promise.all([handler(original), handler(original)]);
  assert.deepEqual(requests.map(({ pathname }) => pathname), ['/api/health', '/api/openclaw/webhook', '/tools/invoke']);
  assert.deepEqual(requests[1].body, { direction: 'incoming', from: sender, senderId: sender, chatId: testGroup,
    text: transcript, messageId: 'group-audio', timestamp: originalTimestamp, inputSource: 'voice', replyMode: 'inline' });
  assert.equal(requests[2].body.args.target, testGroup);
});

test('a tagged group audio caption does not claim the voice report before transcription', async (t) => {
  const { handler, requests, config } = fixture(t);
  config.testGroupId = testGroup;
  config.requireGroupTextMention = true;
  await handler(groupEvent('received', 'group-caption', {
    content: '@628678901234 !lapor ombak besar di Pantai Samas',
    metadata: { senderId: sender, samudraBotMentioned: true },
  }));
  assert.deepEqual(requests, []);
  await handler(groupEvent('transcribed', 'group-caption', { transcript: 'Lapor petir di Pantai Samas.' }));
  assert.equal(requests[1].body.inputSource, 'voice');
  assert.equal(requests[1].body.text, 'Lapor petir di Pantai Samas.');
});

test('keeps the pilot scoped to one group and tester when metadata is missing or conflicting', async (t) => {
  const { handler, config, requests, legacyEvents } = fixture(t);
  config.testGroupId = testGroup;
  const typed = { content: '!lapor ombak besar di Samas', mediaType: undefined };
  await handler(groupEvent('received', 'other-group', typed, otherGroup));
  await handler(groupEvent('received', 'group-other-sender', { ...typed, metadata: { senderId: '628999999999@s.whatsapp.net' } }));
  await handler(groupEvent('received', 'group-no-sender', { ...typed, metadata: {} }));
  await handler(groupEvent('received', 'group-conflict', { ...typed, conversationId: otherGroup }));
  await handler(groupEvent('received', 'bot-own-message', { ...typed, fromMe: true }));
  config.enabled = false;
  await handler(groupEvent('received', 'group-disabled', typed));
  assert.equal(requests.length, 0);
  assert.equal(legacyEvents.length, 1);
});

test('a backend without voice support or complete delivery isolation gets no transcript', async (t) => {
  for (const health of [{ ...privateHealth, whatsapp: {} }, { ...privateHealth, delivery: { ...privateHealth.delivery, whatsappBroadcast: true } }]) {
    const { handler, requests } = fixture(t, { health });
    await handler(event('received', 'blocked'));
    await handler(event('transcribed', 'blocked', { transcript: 'Lapor, ombak besar di Lampuuk sekarang.' }));
    assert.deepEqual(requests.map((request) => request.pathname), ['/api/health']);
  }
});

test('an unavailable reporting service sends a plain failure reply for a typed command', async (t) => {
  const health = { ...privateHealth, delivery: { ...privateHealth.delivery, sse: true } };
  const { handler, requests } = fixture(t, { health });
  await handler(event('received', 'typed-blocked', { content: '!lapor Wn-4 di Lampuuk sekarang', mediaType: undefined }));
  assert.deepEqual(requests.map((request) => request.pathname), ['/api/health', '/tools/invoke']);
  assert.equal(requests[1].body.args.message, 'Layanan pelaporan sedang tidak tersedia. Laporan ini belum dikirim.');
});

test('an unconfirmed WhatsApp send retains the receipt for review across restarts', async (t) => {
  const { handler, makeHandler, requests, config } = fixture(t, { delivery: { ok: true } });
  await handler(event('received', 'uncertain'));
  const voice = event('transcribed', 'uncertain', { transcript: 'Lapor, ombak besar di Lampuuk sekarang.' });
  await handler(voice);
  await makeHandler()(voice);
  assert.equal(requests.filter((request) => request.pathname === '/tools/invoke').length, 1);
  const key = createHash('sha256').update(JSON.stringify([sender, 'uncertain'])).digest('hex');
  assert.equal(JSON.parse(readFileSync(join(config.receiptsDirectory, `${key}.json`), 'utf8')).state, 'needs_review');
});
