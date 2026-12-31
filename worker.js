/**
 * Особистий проксі для плагіна «Обхід блокувань». Працює на Cloudflare Workers і в server.mjs.
 *
 *   https://адреса/КЛЮЧ/                          перевірка, що проксі живий
 *   https://адреса/КЛЮЧ/unblock.js                плагін, у якому адресу проксі вже вписано
 *   https://адреса/КЛЮЧ/https://site.com/file     той самий файл, але через проксі
 *
 * Без ключа проксі не відповідає, інакше ним користувався б хто завгодно.
 */

// Впишіть свій ключ: латинські літери й цифри, від 6 символів
const KEY = '';

const PLUGIN = 'https://fikus-sup4ik.github.io/lampa-unblock/unblock.js';

const DROP_REQUEST = /^(host|origin|referer|cookie|connection|accept-encoding|content-length|cf-.*|x-forwarded-.*|x-real-ip|sec-.*|true-client-ip|cdn-loop)$/i;
const DROP_RESPONSE = /^(set-cookie|content-security-policy.*|x-frame-options|strict-transport-security|access-control-.*|cross-origin-.*|connection|keep-alive|transfer-encoding|alt-svc|clear-site-data|report-to|nel)$/i;
const PRIVATE = /^(localhost|.*\.(local|localhost|internal|lan)|0\..*|10\..*|127\..*|169\.254\..*|192\.168\..*|172\.(1[6-9]|2\d|3[01])\..*|\[.*\])$/i;

function cors(request) {
    const origin = request.headers.get('origin');
    const headers = {
        'access-control-allow-origin': origin ?? '*',
        'access-control-allow-methods': 'GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS',
        'access-control-allow-headers': request.headers.get('access-control-request-headers') ?? '*',
        'access-control-expose-headers': 'content-length, content-range, accept-ranges, content-type, date, x-proxy-error',
        'access-control-max-age': '86400',
        vary: 'origin',
    };

    if (origin) headers['access-control-allow-credentials'] = 'true';
    if (request.headers.get('access-control-request-private-network')) headers['access-control-allow-private-network'] = 'true';

    return headers;
}

function fail(request, status, message) {
    return Response.json({ error: message }, { status, headers: { ...cors(request), 'x-proxy-error': '1', 'cache-control': 'no-store' } });
}

/** Адреси всередині плейлиста HLS мають теж вести через проксі: рідний плеєр телевізора сам цього не зробить */
function rewritePlaylist(text, base, prefix) {
    const wrap = (link) => {
        try {
            const url = new URL(link, base);

            return /^https?:$/.test(url.protocol) ? prefix + url.href : link;
        } catch {
            return link;
        }
    };

    return text.split('\n').map((line) => {
        const clean = line.trim();

        if (!clean) return line;
        if (clean[0] === '#') return line.replace(/URI="([^"]+)"/g, (_, link) => `URI="${wrap(link)}"`);

        return wrap(clean);
    }).join('\n');
}

async function fromGitHub() {
    // Cloudflare довго тримає файл у кеші, тому адреса щохвилини інша
    const answer = await fetch(`${PLUGIN}?t=${Math.floor(Date.now() / 60000)}`);

    return answer.ok ? answer.text() : '';
}

export async function handle(request, key, loadPlugin = fromGitHub) {
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors(request) });
    if (!key || key.length < 6) return fail(request, 500, 'KEY is not set');

    const here = new URL(request.url);
    const start = `/${key}/`;

    if (here.pathname !== `/${key}` && !here.pathname.startsWith(start)) return fail(request, 403, 'Wrong key');

    const rest = here.pathname.slice(start.length);

    if (!rest) return Response.json({ ok: true, country: request.cf?.country ?? '' }, { headers: { ...cors(request), 'cache-control': 'no-store' } });

    if (rest === 'unblock.js') {
        const plugin = await loadPlugin();

        if (!plugin) return fail(request, 502, 'Plugin is not available');

        return new Response(`window.lampa_unblock_proxy = ${JSON.stringify(here.origin + `/${key}`)};\n${plugin}`, {
            headers: { ...cors(request), 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' },
        });
    }

    let target;

    try {
        // Дорогою «//» інколи стискається до «/»
        target = new URL(rest.replace(/^(https?):\/+/i, '$1://') + here.search);
    } catch {
        return fail(request, 400, 'Bad address');
    }

    if (!/^https?:$/.test(target.protocol) || PRIVATE.test(target.hostname)) return fail(request, 400, 'Address is not allowed');
    if (target.host === here.host) return fail(request, 400, 'Loop');

    const headers = new Headers();

    for (const [name, value] of request.headers) if (!DROP_REQUEST.test(name)) headers.set(name, value);

    const hasBody = !['GET', 'HEAD'].includes(request.method);
    let answer;

    try {
        answer = await fetch(target, {
            method: request.method,
            headers,
            body: hasBody ? await request.arrayBuffer() : undefined,
            redirect: 'manual',
            signal: request.signal,
        });
    } catch (error) {
        return fail(request, 502, String(error?.message ?? error));
    }

    const prefix = here.origin + start;
    const out = new Headers(cors(request));

    for (const [name, value] of answer.headers) if (!DROP_RESPONSE.test(name)) out.set(name, value);
    out.set('vary', 'origin');

    // fetch уже розпакував тіло, тому стиснутий розмір більше не правильний
    if (out.has('content-encoding')) {
        out.delete('content-encoding');
        out.delete('content-length');
    }

    const location = answer.headers.get('location');

    if (location) {
        try {
            out.set('location', prefix + new URL(location, target).href);
        } catch {
            out.delete('location');
        }
    }

    const playlist = /mpegurl/i.test(out.get('content-type') ?? '') || /\.m3u8$/i.test(target.pathname);

    if (playlist && request.method === 'GET' && answer.status === 200) {
        const text = await answer.text();

        out.delete('content-length');

        // Список каналів IPTV не чіпаємо, лише потік HLS
        return new Response(/#EXT-X-(TARGETDURATION|STREAM-INF|MEDIA)/.test(text) ? rewritePlaylist(text, target, prefix) : text, { status: 200, headers: out });
    }

    return new Response([204, 205, 304].includes(answer.status) ? null : answer.body, { status: answer.status, headers: out });
}

export default {
    fetch: (request, env) => handle(request, env?.KEY || KEY),
};
