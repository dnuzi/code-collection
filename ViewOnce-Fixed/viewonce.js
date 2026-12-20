'use strict';
// =====================================================================
//  View-Once Decrypt  (for @dnuzi/baileys)
//  Credits : DanuZz
//  Team    : MovaNest Tm
//  GitHub  : github.com/dnuzi        Web: danuz.top
//
//  Opens view-once photos, videos, round videos, voice notes and text
//  that YOUR linked account received, and sends a normal copy to
//  yourself, the same chat, or a number you choose.
//
//  Usage (reply to a view-once message):
//     .vv            -> send here (same chat)
//     .vv me         -> send to your own inbox
//     .vv 947XXXXXXXX -> send to that number (your friend)
//  Auto mode (every view-once you receive):  attach(sock, { auto: 'me' })
//
//  Note: WhatsApp delivers view-once media only to phone-type logins,
//  so call loginAsAndroid() BEFORE creating the socket (see index.js).
//  Only messages received while the bot is online can be opened.
// =====================================================================

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { pipeline } = require('stream/promises');
const baileys = require('@dnuzi/baileys');

const { downloadMediaMessage, jidNormalizedUser, proto } = baileys;

const CREDIT = '© View-Once Decrypt by DanuZz | MovaNest Tm';
const VO_WRAPPERS = ['viewOnceMessage', 'viewOnceMessageV2', 'viewOnceMessageV2Extension'];
const OTHER_WRAPPERS = ['ephemeralMessage', 'deviceSentMessage', 'documentWithCaptionMessage'];
const MEDIA_TYPES = ['imageMessage', 'videoMessage', 'ptvMessage', 'audioMessage'];
const LABEL = { imageMessage: 'Photo', videoMessage: 'Video', ptvMessage: 'Round video', audioMessage: 'Voice note', extendedTextMessage: 'Text' };
const MAX_BYTES = 64 * 1024 * 1024;
const TMP_DIR = path.join(os.tmpdir(), 'vo-decrypt');

// ---------- 1. log in as Android (needed to receive view-once media) ----------
function loginAsAndroid() {
    const payload = proto && proto.ClientPayload;
    if (!payload || !payload.encode) return console.warn('[vo] cannot set the Android login on this baileys version');
    const encode = payload.encode;
    payload.encode = function (message, writer) {
        if (message && message.userAgent && !message.devicePairingData) {
            message.userAgent.platform = payload.UserAgent.Platform.ANDROID;
            message.userAgent.osVersion = '13';
            delete message.webInfo;
        }
        return encode.call(this, message, writer);
    };
}

// ---------- 2. find the view-once content inside any message ----------
// message -> { type, node, viewOnce } or null
function extractViewOnce(message) {
    let cur = message, viewOnce = false;
    for (let i = 0; i < 8 && cur; i++) {
        const w = [...VO_WRAPPERS, ...OTHER_WRAPPERS].find((k) => cur[k] && cur[k].message);
        if (!w) break;
        if (VO_WRAPPERS.includes(w)) viewOnce = true;
        cur = cur[w].message;
    }
    if (!cur) return null;
    if (cur.conversation) return { type: 'extendedTextMessage', node: { text: cur.conversation }, viewOnce };
    const type = [...MEDIA_TYPES, 'extendedTextMessage'].find((k) => cur[k]);
    if (!type) return null;
    return { type, node: cur[type], viewOnce: viewOnce || !!cur[type].viewOnce };
}

// small bounded store: the original message keeps the download keys
const store = new Map();
function remember(m) {
    const f = extractViewOnce(m.message);
    if (!f || !f.viewOnce) return null;
    if (!(f.node.mediaKey || f.node.text)) return null;
    store.set(`${m.key.remoteJid}:${m.key.id}`, m);
    while (store.size > 200) store.delete(store.keys().next().value);
    return f;
}

const toJid = (v) => (String(v).includes('@') ? v : `${String(v).replace(/\D/g, '')}@s.whatsapp.net`);

// ---------- 3. decrypt + send ----------
// found = extractViewOnce(...) result, source = the original message (for its key)
async function openViewOnce(sock, source, found, dest, opts = {}) {
    const { type, node } = found;
    const caption = [node.caption || node.text || '', '', CREDIT].join('\n').trim();

    if (type === 'extendedTextMessage') {
        return sock.sendMessage(dest, { text: `${node.text || ''}\n\n${CREDIT}` }, opts.send);
    }
    if (!node.mediaKey) throw new Error('No download key. Only view-once received while online can be opened.');
    if (Number(node.fileLength || 0) > MAX_BYTES) throw new Error('File is too big (max 64MB).');

    const kind = type === 'ptvMessage' ? 'videoMessage' : type;
    const msg = { key: source.key, message: { [kind]: node } };
    const file = path.join(TMP_DIR, `vo-${crypto.randomBytes(8).toString('hex')}`);
    try {
        await fs.promises.mkdir(TMP_DIR, { recursive: true });
        // stream to disk so big videos do not sit in RAM
        const stream = await downloadMediaMessage(msg, 'stream', {}, { reuploadRequest: sock.updateMediaMessage });
        await pipeline(stream, fs.createWriteStream(file));
        const media = { url: file };
        const mimetype = node.mimetype;

        if (kind === 'imageMessage') return await sock.sendMessage(dest, { image: media, caption }, opts.send);
        if (kind === 'audioMessage') {
            const sent = await sock.sendMessage(dest, { audio: media, mimetype: mimetype || 'audio/ogg; codecs=opus', ptt: !!node.ptt }, opts.send);
            await sock.sendMessage(dest, { text: CREDIT }, { quoted: sent });
            return sent;
        }
        return await sock.sendMessage(dest, { video: media, mimetype: mimetype || 'video/mp4', caption, ...(type === 'ptvMessage' ? { ptv: true } : {}) }, opts.send);
    } finally {
        fs.promises.unlink(file).catch(() => {});
    }
}

// ---------- 4. hook it onto a socket ----------
// options: { prefix: '.', owners: ['947XXXXXXXX'], auto: 'off' | 'me' | 'chat' }
function attach(sock, options = {}) {
    const prefix = options.prefix || '.';
    const owners = (options.owners || []).map((n) => String(n).replace(/\D/g, ''));
    const auto = options.auto || 'off';
    const myJid = () => jidNormalizedUser(sock.user.id);

    sock.ev.on('messages.upsert', async ({ messages, type }) => {
        if (type !== 'notify' && type !== 'append') return;
        for (const m of messages) {
            try {
                if (!m.message) continue;

                // keep every incoming view-once (and auto-open if enabled)
                const found = remember(m);
                if (found && !m.key.fromMe && auto !== 'off') {
                    const dest = auto === 'chat' ? m.key.remoteJid : myJid();
                    await openViewOnce(sock, m, found, dest, { send: auto === 'chat' ? { quoted: m } : {} });
                }

                // .vv command (reply to a view-once)
                const ctxHolder = Object.values(m.message).find((v) => v && v.contextInfo);
                const text = m.message.conversation || (m.message.extendedTextMessage && m.message.extendedTextMessage.text) || '';
                if (!text.toLowerCase().startsWith(`${prefix}vv`)) continue;

                const sender = String(m.key.participant || m.key.remoteJid).split('@')[0].split(':')[0];
                const allowed = m.key.fromMe || owners.includes(sender);
                if (!allowed) continue;

                const chat = m.key.remoteJid;
                const ctx = ctxHolder && ctxHolder.contextInfo;
                if (!ctx || !ctx.quotedMessage) {
                    await sock.sendMessage(chat, { text: `Reply to a view-once message with ${prefix}vv\n\n${CREDIT}` }, { quoted: m });
                    continue;
                }

                const saved = store.get(`${chat}:${ctx.stanzaId}`);
                const f = (saved && extractViewOnce(saved.message)) || extractViewOnce(ctx.quotedMessage);
                if (!f || !f.viewOnce) {
                    await sock.sendMessage(chat, { text: `❌ That is not a view-once message.\n\n${CREDIT}` }, { quoted: m });
                    continue;
                }

                const arg = (text.split(/\s+/)[1] || '').toLowerCase();
                const dest = arg === 'me' ? myJid() : /\d{6,}/.test(arg) ? toJid(arg) : chat;
                const src = saved || { key: { remoteJid: chat, id: ctx.stanzaId, participant: ctx.participant, fromMe: false } };

                await sock.sendMessage(chat, { react: { text: '👀', key: m.key } });
                await openViewOnce(sock, src, f, dest, { send: dest === chat ? { quoted: m } : {} });
                await sock.sendMessage(chat, { react: { text: '✅', key: m.key } });
            } catch (e) {
                console.error('[vo]', e.message || e);
                try { await sock.sendMessage(m.key.remoteJid, { text: `❌ ${e.message || e}\n\n${CREDIT}` }, { quoted: m }); } catch { /* ignore */ }
            }
        }
    });
}

module.exports = { loginAsAndroid, extractViewOnce, openViewOnce, attach, CREDIT };
