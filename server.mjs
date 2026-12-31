// Той самий проксі на своєму комп'ютері або сервері, а ще Lampa, в якій плагін уже встановлено.
//
//   node server.mjs          http://localhost:9120, доступно лише з цього комп'ютера
//   node server.mjs --lan    те саме для телефона й телевізора в домашній мережі
//
// Якщо на комп'ютері ввімкнено VPN, телевізор через цей проксі теж ходитиме крізь VPN.

import { randomBytes } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { networkInterfaces } from 'node:os';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { handle } from './worker.js';

const PORT = Number(process.env.PORT) || 9120;
const LAN = process.argv.includes('--lan');
const LAMPA = 'http://lampa.mx';
const KEY = process.env.KEY || await savedKey();

// Ключ лишається тим самим після перезапуску, щоб не вводити його на телевізорі знову
async function savedKey() {
    const file = new URL('.key', import.meta.url);

    try {
        return (await readFile(file, 'utf8')).trim();
    } catch {
        const key = randomBytes(4).toString('hex');
        await writeFile(file, key);
        return key;
    }
}

const SETUP = `<script>
(function () {
    var mine = location.origin + '/unblock.js', list = [];
    try { list = JSON.parse(localStorage.getItem('plugins') || '[]'); } catch (e) {}
    if (!list.some(function (plugin) { return plugin.url === mine; })) list.push({ url: mine, status: 1, name: 'Обхід блокувань', author: '' });
    localStorage.setItem('plugins', JSON.stringify(list));
    if (!localStorage.getItem('language')) localStorage.setItem('language', 'uk');
})();
</script>`;

async function lampa(request) {
    const { pathname, search } = new URL(request.url);
    const answer = await fetch(LAMPA + pathname + search, { signal: AbortSignal.timeout(20_000) });
    const type = answer.headers.get('content-type') ?? 'application/octet-stream';
    const body = Buffer.from(await answer.arrayBuffer());
    const html = type.includes('text/html');

    return new Response(html ? body.toString('utf8').replace(/<head[^>]*>/i, (tag) => tag + SETUP) : body, {
        status: answer.status,
        headers: { 'content-type': type, 'cache-control': html || !answer.ok ? 'no-store' : 'max-age=3600', 'access-control-allow-origin': '*' },
    });
}

async function route(request) {
    const { pathname } = new URL(request.url);

    if (pathname === '/unblock.js') {
        return new Response(await readFile(new URL('unblock.js', import.meta.url)), {
            headers: { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store', 'access-control-allow-origin': '*' },
        });
    }

    if (request.method === 'OPTIONS' || pathname.startsWith(`/${KEY}`)) return handle(request, KEY);
    if (request.method !== 'GET') return new Response('GET only', { status: 405 });

    return lampa(request);
}

const server = createServer(async (incoming, outgoing) => {
    const stop = new AbortController();
    outgoing.on('close', () => stop.abort());

    try {
        const hasBody = !['GET', 'HEAD'].includes(incoming.method);
        const answer = await route(new Request(`http://${incoming.headers.host}${incoming.url}`, {
            method: incoming.method,
            headers: incoming.headers,
            body: hasBody ? Readable.toWeb(incoming) : undefined,
            duplex: hasBody ? 'half' : undefined,
            signal: stop.signal,
        }));

        outgoing.writeHead(answer.status, Object.fromEntries(answer.headers));
        if (answer.body) await pipeline(Readable.fromWeb(answer.body), outgoing);
        else outgoing.end();
    } catch (error) {
        if (stop.signal.aborted) return;
        console.error(error.message);
        if (!outgoing.headersSent) outgoing.writeHead(502);
        outgoing.end();
    }
});

server.on('error', (error) => {
    console.error(error.code === 'EADDRINUSE' ? `Порт ${PORT} зайнятий. Інший порт задає змінна PORT.` : error.message);
    process.exit(1);
});

server.listen(PORT, LAN ? '0.0.0.0' : '127.0.0.1', () => {
    console.log(`Lampa з плагіном: http://localhost:${PORT}`);
    console.log(`Адреса проксі:    http://localhost:${PORT}/${KEY}`);
    if (!LAN) return;

    for (const address of Object.values(networkInterfaces()).flat()) {
        if (address.family !== 'IPv4' || address.internal) continue;

        console.log(`\nДля телевізора й телефона (${address.address}):`);
        console.log(`  плагін: http://${address.address}:${PORT}/unblock.js`);
        console.log(`  проксі: http://${address.address}:${PORT}/${KEY}`);
    }
});
