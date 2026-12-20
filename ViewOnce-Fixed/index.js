'use strict';
// =====================================================================
//  Example bot using viewonce.js
//  Credits : DanuZz  |  Team : MovaNest Tm  |  github.com/dnuzi
// =====================================================================
const pino = require('pino');
const readline = require('readline');
const {
    default: makeWASocket, useMultiFileAuthState, DisconnectReason, Browsers
} = require('@dnuzi/baileys');
const vo = require('./viewonce');

const OWNERS = ['94775628152'];   // numbers allowed to use .vv (your own number always works)
const AUTO = 'off';               // 'off' | 'me' (every view-once to your inbox) | 'chat'

vo.loginAsAndroid();              // must run BEFORE makeWASocket

async function start() {
    const { state, saveCreds } = await useMultiFileAuthState('./session');
    const sock = makeWASocket({
        auth: state,
        logger: pino({ level: 'silent' }),
        browser: Browsers.ubuntu('Chrome'),
        printQRInTerminal: false
    });

    if (!sock.authState.creds.registered) {
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
        rl.question('Your WhatsApp number (e.g. 947XXXXXXXX): ', async (n) => {
            rl.close();
            const code = await sock.requestPairingCode(n.replace(/\D/g, ''));
            console.log('Pairing code:', code);
        });
    }

    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('connection.update', ({ connection, lastDisconnect }) => {
        if (connection === 'open') console.log('Connected | View-Once Decrypt by DanuZz | MovaNest Tm');
        if (connection === 'close') {
            const code = lastDisconnect?.error?.output?.statusCode;
            if (code !== DisconnectReason.loggedOut) start();
            else console.log('Logged out. Delete ./session and run again.');
        }
    });

    vo.attach(sock, { prefix: '.', owners: OWNERS, auto: AUTO });
}
start();
