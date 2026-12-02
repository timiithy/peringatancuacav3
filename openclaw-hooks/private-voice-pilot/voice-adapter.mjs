import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { personalId } from './pilot-relay.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const identity = value => typeof value === 'string' && value.trim() && value.length <= 256 ? value : null;
const address = value => personalId(typeof value === 'string' ? value.replace(/^whatsapp:/i, '') : value);
const group = event => {
  const c = event.context || {}, m = c.metadata || {};
  return c.isGroup === true || m.isGroup === true || Boolean(c.groupId)
    || [event.sessionKey, c.conversationId, c.chatId, c.from, m.chatId]
      .some(value => typeof value === 'string' && (value.includes('@g.us') || value.includes(':group:')));
};
const list = value => Array.isArray(value) ? value : [];
const audio = c => [c.mediaType, ...list(c.mediaTypes), c.metadata?.mediaType,
  ...list(c.metadata?.mediaTypes), ...list(c.media).map(item => item?.contentType || item?.kind)]
  .some(value => typeof value === 'string' && /^(?:audio\/|audio$)/i.test(value))
  || /<media:audio>|\[voice note\]/i.test(c.content || '');

export class VoiceContextStore {
  constructor(directory) { this.directory = directory; }
  remember(key, record) {
    fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const file = path.join(this.directory, key + '.json');
    let descriptor;
    try { descriptor = fs.openSync(file, 'wx', 0o600); }
    catch (error) { if (error.code === 'EEXIST') return this.read(key); throw error; }
    try { fs.writeFileSync(descriptor, JSON.stringify(record)); fs.fsyncSync(descriptor); }
    finally { fs.closeSync(descriptor); }
    return record;
  }
  read(key) {
    try { return JSON.parse(fs.readFileSync(path.join(this.directory, key + '.json'), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }
  claimForward(key, record) {
    const file = path.join(this.directory, key + '.forward.json');
    let descriptor;
    try { descriptor = fs.openSync(file, 'wx', 0o600); }
    catch (error) { if (error.code === 'EEXIST') return false; throw error; }
    try { fs.writeFileSync(descriptor, JSON.stringify(record)); fs.fsyncSync(descriptor); }
    finally { fs.closeSync(descriptor); }
    return true;
  }
}

function active(c) {
  return c?.enabled === true && c.readOnlyPilot === false && c.stagingSubmissionPilot === true
    && c.requireDeliveryIsolation === true && personalId(c.pilotPhone);
}

export function createVoiceHandler({ typedHandler, getConfig, voiceDirectory,
  storeFactory = directory => new VoiceContextStore(directory), logger = console }) {
  return async function voiceHandler(event) {
    if (event?.type !== 'message' || !['received', 'transcribed'].includes(event.action)) return;
    let config;
    try { config = getConfig(); }
    catch { logger.error('[voice-pilot] config unavailable'); return; }
    if (!active(config)) return event.action === 'received' ? typedHandler(event) : undefined;
    const c = event.context || {}, m = c.metadata || {};
    const pilot = personalId(config.pilotPhone);
    const senders = [c.from, c.senderId, m.senderE164, m.senderId].map(address).filter(Boolean);
    const eligible = String(c.channelId || '').toLowerCase() === 'whatsapp'
      && !group(event) && c.fromMe !== true && m.fromMe !== true
      && (!c.accountId || c.accountId === 'default') && (event.action === 'transcribed' || senders.includes(pilot));
    if (!eligible) return event.action === 'received' ? typedHandler(event) : undefined;
    const messageId = identity(c.messageId || m.messageId);
    const sessionKey = identity(event.sessionKey);
    if (!messageId || !sessionKey) return event.action === 'received' ? typedHandler(event) : undefined;
    const key = hash(JSON.stringify([pilot, messageId]));
    let store;
    try { store = storeFactory(voiceDirectory); }
    catch { logger.error('[voice-pilot] context storage unavailable'); return event.action === 'received' ? typedHandler(event) : undefined; }

    if (event.action === 'received') {
      try {
        const record = { version: 4, messageId, sessionKey, pilot, accountId: 'default',
          from: c.from, senderId: m.senderId || c.senderId, senderE164: m.senderE164,
          conversationId: c.conversationId, audio: audio(c),
          ...(c.timestamp !== undefined && { timestamp: c.timestamp }) };
        store.remember(key, record);
      } catch { logger.error('[voice-pilot] original context not retained; voice forwarding will require review'); }
      return typedHandler(event, { audioCaption: audio(c) });
    }

    const transcript = c.transcript;
    if (typeof transcript !== 'string' || !transcript.trim() || transcript.length > 6000) return;
    let record;
    try { record = store.read(key); }
    catch { logger.error('[voice-pilot] original context unreadable'); return; }
    if (!record || record.version !== 4 || record.messageId !== messageId || record.pilot !== pilot
        || record.accountId !== 'default' || record.sessionKey !== sessionKey
        || (record.conversationId && c.conversationId && record.conversationId !== c.conversationId)
        || !(record.audio || audio(c))) {
      logger.error('[voice-pilot] transcript lacks matching original private audio context'); return;
    }
    const originalAddresses = [record.from, record.senderId, record.senderE164].map(address).filter(Boolean);
    if (!senders.some(sender => sender === pilot || originalAddresses.includes(sender))) {
      logger.error('[voice-pilot] transcript sender does not match the original private sender'); return;
    }
    try {
      // A caption may already have used this provider ID. Never reinterpret its transcript as a new report.
      if (fs.existsSync(path.join(config.receiptsDirectory, key + '.json'))) return;
      if (!store.claimForward(key, { version: 4, kind: 'voice_forward_attempt', messageId,
        transcriptHash: hash(transcript), attemptedAt: Date.now() })) return;
    } catch { logger.error('[voice-pilot] forwarding receipt unavailable; no forwarding'); return; }
    // Reuse the original identity and timestamp, including an absent timestamp. Do not use hook arrival time.
    logger.log(`[voice-pilot] forward-request entry=${key.slice(0, 12)}`);
    return typedHandler({ type: 'message', action: 'received', sessionKey: record.sessionKey,
      context: { channelId: 'whatsapp', accountId: 'default', from: record.from,
        messageId: record.messageId, content: transcript, conversationId: record.conversationId,
        ...(record.timestamp !== undefined && { timestamp: record.timestamp }),
        metadata: { senderId: record.senderId, senderE164: record.senderE164 } } }, { voice: true });
  };
}
