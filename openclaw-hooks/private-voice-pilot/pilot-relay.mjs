import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

export function personalId(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim().toLowerCase();
  if (/^\+?[1-9]\d{6,19}$/.test(text)) return text.replace(/^\+/, '') + '@s.whatsapp.net';
  const match = text.match(/^(\d{7,20})(?::\d+)?@(s\.whatsapp\.net|c\.us|lid)$/);
  return match ? `${match[1]}@${match[2] === 'c.us' ? 's.whatsapp.net' : match[2]}` : null;
}

export function receiptId(body) {
  if (body?.ok !== true || body.result?.isError === true || body.result?.details?.ok === false) return null;
  const candidates = [body.result?.details, body.result];
  for (const item of body.result?.content || []) {
    if (item.type === 'text') {
      try { candidates.push(JSON.parse(item.text)); } catch {}
    }
  }
  for (const candidate of candidates) {
    const id = candidate?.result?.messageId || candidate?.messageId;
    if (typeof id === 'string' && id.trim()) return id;
  }
  return null;
}

export class ReceiptStore {
  constructor(directory) { this.directory = directory; }
  claim(key) {
    fs.mkdirSync(this.directory, { recursive: true, mode: 0o700 });
    const file = path.join(this.directory, key + '.json');
    let descriptor;
    try { descriptor = fs.openSync(file, 'wx', 0o600); }
    catch (error) { if (error.code === 'EEXIST') return false; throw error; }
    try {
      fs.writeFileSync(descriptor, JSON.stringify({ state: 'attempting', at: Date.now() }));
      fs.fsyncSync(descriptor);
    } finally { fs.closeSync(descriptor); }
    return true;
  }
  save(key, result) {
    const file = path.join(this.directory, key + '.json');
    const temporary = file + '.' + randomUUID() + '.tmp';
    try {
      const descriptor = fs.openSync(temporary, 'wx', 0o600);
      try { fs.writeFileSync(descriptor, JSON.stringify(result)); fs.fsyncSync(descriptor); }
      finally { fs.closeSync(descriptor); }
      fs.renameSync(temporary, file);
    } finally {
      // Only this call's exclusively-created temporary file can be removed.
      try { fs.unlinkSync(temporary); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
  }
}

function timestampIdentity(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return String(value);
  if (typeof value === 'string' && value.trim()) return value;
  return null;
}

async function deliveryIsolated(fetchImpl, config) {
  try {
    const endpoint = new URL('/api/health', config.backendUrl);
    const response = await fetchImpl(endpoint.toString(), { signal: AbortSignal.timeout(5000) });
    if (!response.ok) return false;
    const health = await response.json();
    return health.ok === true && health.whatsapp?.rawVoiceTranscripts === true
      && health.delivery?.sse === false && health.delivery?.ws === false
      && health.delivery?.push === false && health.delivery?.iotMqtt === false
      && health.delivery?.whatsappBroadcast === false;
  } catch { return false; }
}

export function createPilotHandler({ legacy, getConfig, fetchImpl = fetch, logger = console, storeFactory = directory => new ReceiptStore(directory) }) {
  return async function handler(event, { audioCaption = false, voice = false } = {}) {
    let config;
    try { config = getConfig(); }
    catch { logger.error('[staging-pilot] configuration unavailable; forwarding paused'); return; }
    if (config.enabled !== true) return legacy(event);
    const submissionMode = config.readOnlyPilot === false && config.stagingSubmissionPilot === true
      && config.requireDeliveryIsolation === true;
    if ((config.readOnlyPilot !== true && !submissionMode) || !personalId(config.pilotPhone)) {
      logger.error('[staging-pilot] invalid pilot configuration; forwarding paused'); return;
    }
    const ctx = event.context || {};
    const meta = ctx.metadata || {};
    if (event.type !== 'message' || event.action !== 'received'
        || !String(ctx.channelId || '').toLowerCase().includes('whatsapp')
        || (ctx.accountId && ctx.accountId !== 'default')) return legacy(event);
    const identifiers = [ctx.conversationId, ctx.chatId, event.sessionKey, meta.chatId];
    if (identifiers.some(value => typeof value === 'string' && (value.includes('@g.us') || value.includes(':group:')))
        || ctx.isGroup === true || meta.isGroup === true) return legacy(event);
    if (meta.fromMe === true || ctx.fromMe === true) return;
    const senders = [meta.senderE164, meta.senderId, ctx.senderId, ctx.from].map(personalId).filter(Boolean);
    const pilot = personalId(config.pilotPhone);
    if (!senders.includes(pilot)) return legacy(event);

    const original = typeof ctx.content === 'string' ? ctx.content : '';
    if (!original.trim() || (voice && !submissionMode)) return;
    const clean = voice ? '' : original.normalize('NFKC').replace(/@\d+\s*/g, '').trim();
    // Keep explicit typed captions eligible without claiming ordinary audio placeholders.
    const typedCommand = /^!(lapor|peringatan)\b/i.exec(clean)?.[1]?.toLowerCase();
    if (!typedCommand && (!submissionMode || audioCaption)) return;
    const originalId = ctx.messageId || meta.messageId;
    const timestamp = ctx.timestamp;
    const identity = typeof originalId === 'string' && originalId.trim()
      ? originalId : timestampIdentity(timestamp) ? JSON.stringify([timestamp, original]) : null;
    if (!identity) { logger.error('[staging-pilot] message identity unavailable; no forwarding'); return; }
    const key = createHash('sha256').update(JSON.stringify([pilot, identity])).digest('hex');
    const fullReport = typedCommand === 'lapor' && !/^!lapor\s*$/i.test(clean);
    let command = typedCommand ?? null;
    let submissionRequested = false;
    const metadata = () => ({ command, submissionRequested, inputSource: voice ? 'voice' : 'text',
      ...(originalId && { incomingMessageId: originalId }), receiptVersion: 4 });
    let store;
    try {
      store = storeFactory(config.receiptsDirectory);
      if (!store.claim(key)) return;
    } catch { logger.error('[staging-pilot] receipt storage unavailable; no forwarding'); return; }

    try {
      let reply;
      if (fullReport && !submissionMode) {
        const { previewReport } = await import('./report-preview.mjs');
        reply = previewReport(clean);
      } else {
        if (submissionMode && (typeof originalId !== 'string' || !originalId.trim() || originalId.length > 256)) {
          if (!typedCommand) throw new Error('missing_provider_identity');
          reply = '[UJI STAGING] Identitas pesan asli belum tersedia. Laporan ini belum dikirim.';
        } else if (submissionMode && !await deliveryIsolated(fetchImpl, config)) {
          if (!typedCommand) throw new Error('staging_isolation_unavailable');
          reply = '[UJI STAGING] Layanan pelaporan uji belum siap. Laporan ini belum dikirim.';
        }
        if (!reply) {
          const response = await fetchImpl(config.backendUrl, {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: `Bearer ${config.backendToken}` },
            body: JSON.stringify({ direction: 'incoming', from: pilot, senderId: pilot, chatId: pilot,
              text: original, ...(originalId && { messageId: originalId }),
              ...(timestamp !== undefined && { timestamp }), ...(voice && { inputSource: 'voice' }), replyMode: 'inline' }),
            signal: AbortSignal.timeout(submissionMode ? 45000 : 15000),
          });
          if (!response.ok) throw new Error('backend_http');
          const result = await response.json();
          if (result.success !== true || typeof result.handled !== 'boolean') throw new Error('backend_shape');
          command = result.command ?? null;
          submissionRequested = submissionMode && command === 'lapor';
          if (!result.handled || result.duplicate === true) {
            store.save(key, { ...metadata(), state: result.handled ? 'backend_duplicate' : 'ignored', at: Date.now() });
            return;
          }
          if (typeof result.reply !== 'string' || !result.reply.trim()) throw new Error('backend_reply');
          reply = (submissionMode ? '[UJI STAGING]\n\n' : '[UJI STAGING — bukan laporan atau peringatan baru]\n\n') + result.reply;
        }
      }
      const response = await fetchImpl(config.gatewayUrl.replace(/\/$/, '') + '/tools/invoke', {
        method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${config.gatewayToken}` },
        body: JSON.stringify({ tool: 'message', sessionKey: 'main', idempotencyKey: `samudra-pilot-${key}`,
          args: { action: 'send', channel: 'whatsapp', accountId: 'default', target: config.pilotPhone, message: reply } }),
        signal: AbortSignal.timeout(20000),
      });
      if (!response.ok) throw new Error('gateway_http');
      const accepted = receiptId(await response.json());
      if (!accepted) throw new Error('gateway_receipt');
      store.save(key, { ...metadata(), state: 'sent', messageId: accepted, at: Date.now() });
      logger.log(`[staging-pilot] accepted entry=${key.slice(0, 12)} messageId=${accepted}`);
    } catch {
      try { store.save(key, { ...metadata(), state: 'needs_review', at: Date.now() }); } catch {}
      logger.error(`[staging-pilot] entry=${key.slice(0, 12)} needs review; automatic retry withheld`);
    }
  };
}
