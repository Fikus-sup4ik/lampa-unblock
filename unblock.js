/**
 * Обхід блокувань для Lampa: сайти, які закрила мережа, відкриває через особистий проксі (worker.js).
 *
 * Справжній VPN або зміну DNS плагін зробити не може: він працює всередині сторінки. Зате може
 * направити через проксі запити самої Lampa: каталог, постери, пошук відео та саме відео.
 *
 * Один файл без збірки, ES5: має працювати й на телевізорах зі старим Chrome.
 */
(function () {
    'use strict';

    if (window.lampa_unblock_ready) return;
    window.lampa_unblock_ready = true;

    var ID = 'unblock';
    var TIMEOUT = 7000;             // скільки чекати на сайт, перш ніж вважати його закритим
    var BLOCKED_LIFE = 43200000;    // через 12 годин перевіряємо, чи не відкрився
    var OPEN_LIFE = 600000;         // відкритий сайт не перевіряємо повторно 10 хвилин
    var ICON = '<svg viewBox="0 0 24 24" fill="none" xmlns="http://www.w3.org/2000/svg"><path d="M12 2.5l8 3v6c0 5-3.4 8.6-8 10-4.6-1.4-8-5-8-10v-6z" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/><path d="M8 12h7.5M12.5 8.8l3.2 3.2-3.2 3.2" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>';
    var PRIVATE = /^(localhost|.*\.(local|localhost|internal|lan)|[^.:]+|0\..*|10\..*|127\..*|169\.254\..*|192\.168\..*|172\.(1[6-9]|2\d|3[01])\..*|\[.*\])$/i;

    var nativeFetch = window.fetch;
    var blocked = {};               // адреса сайту: коли дізналися, що він закритий
    var opened = {};
    var checking = {};

    try {
        blocked = JSON.parse(localStorage.getItem(ID + '_blocked') || '{}') || {};
    } catch (e) {}

    function t(key) {
        return Lampa.Lang.translate(ID + '_' + key);
    }

    function save() {
        try {
            localStorage.setItem(ID + '_blocked', JSON.stringify(blocked));
        } catch (e) {}
    }

    function setting(name, empty) {
        return Lampa.Storage.get(ID + '_' + name, empty);
    }

    // ------------------------------------------------------------------ Адреси

    var link = document.createElement('a');

    /** Розбирає адресу. Для своїх файлів, домашньої мережі та blob: повертає порожньо, їх проксі не стосується */
    function parse(url) {
        link.href = url;
        link.href = link.href;      // старі браузери інакше не заповнюють host

        if (!/^https?:$/.test(link.protocol) || !link.hostname) return null;
        if (link.host === location.host || PRIVATE.test(link.hostname)) return null;

        return { href: link.href, site: link.protocol + '//' + link.host, name: link.hostname.toLowerCase() };
    }

    function proxy() {
        var address = String(setting('proxy', '') || '').replace(/\s+/g, '').replace(/\/+$/, '');

        if (!address) return '';

        return (/^https?:\/\//i.test(address) ? address : 'https://' + address) + '/';
    }

    /** Сайти, які користувач сам вписав у налаштуваннях */
    function listed(name) {
        var list = String(setting('sites', '') || '').toLowerCase().split(/[\s,;]+/);

        for (var i = 0; i < list.length; i++) {
            var site = list[i].replace(/^https?:\/\//, '').replace(/[\/:].*$/, '');

            if (site && (name === site || name.slice(-site.length - 1) === '.' + site)) return true;
        }

        return false;
    }

    /** Головне: повертає адресу через проксі або ту саму, якщо проксі не потрібен */
    function route(url) {
        var mode = setting('mode', 'auto');
        var base = mode === 'off' ? '' : proxy();

        if (!base || !url) return url;

        var address = parse(String(url));

        if (!address || address.href.indexOf(base) === 0) return url;
        if (mode !== 'all' && !blocked[address.site] && !listed(address.name)) return url;

        return base + address.href;
    }

    // ------------------------------------------------------------------ Перевірка сайтів

    /** Сайти, без яких Lampa порожня: каталог, постери та сервер самої Lampa. Адреси залежать від її налаштувань */
    function mainSites() {
        var sites = [];

        [Lampa.TMDB.api(''), Lampa.TMDB.image(''), 'https://' + Lampa.Manifest.cub_domain + '/'].forEach(function (url) {
            var address = parse(url);

            if (address && sites.indexOf(address.site) < 0) sites.push(address.site);
        });

        return sites;
    }

    /** Чи відповідає адреса взагалі. Відповідь прочитати не можна, але заблокований сайт не дасть жодної */
    function reach(url, options, done) {
        var finished = false;

        function finish(ok, answer) {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            done(ok, answer);
        }

        var timer = setTimeout(function () {
            finish(false);
        }, TIMEOUT);

        options.cache = 'no-store';
        options.credentials = 'omit';

        nativeFetch.call(window, url, options).then(function (answer) {
            finish(true, answer);
        }, function () {
            finish(false);
        });
    }

    /**
     * Перевіряє сайт напряму, а якщо він мовчить, то через проксі.
     * Закритим вважаємо, лише коли через проксі він відкрився: інакше просто немає інтернету або сайт лежить.
     */
    function check(site, done) {
        if (checking[site]) return checking[site].push(done);
        if (!nativeFetch) return done('unknown');

        checking[site] = [done];

        function finish(state) {
            var waiting = checking[site];

            delete checking[site];

            if (state === 'blocked') {
                blocked[site] = Date.now();
                delete opened[site];
            } else if (state === 'open') {
                delete blocked[site];
                opened[site] = Date.now();
            }

            save();
            for (var i = 0; i < waiting.length; i++) waiting[i](state);
        }

        reach(site + '/favicon.ico', { mode: 'no-cors' }, function (direct) {
            if (direct) return finish('open');

            var base = proxy();

            if (!base) return finish('closed');

            reach(base + site + '/favicon.ico', {}, function (ok, answer) {
                finish(ok && !answer.headers.get('x-proxy-error') ? 'blocked' : 'dead');
            });
        });
    }

    /** Запит не вдався. Можливо, сайт закрито: наступні запити до нього підуть через проксі */
    function failed(url) {
        if (setting('mode', 'auto') !== 'auto' || !proxy()) return;

        var address = parse(url);

        if (!address || address.href.indexOf(proxy()) === 0) return;
        if (blocked[address.site] || Date.now() - (opened[address.site] || 0) < OPEN_LIFE) return;

        // Відповіді «сайт лежить» теж вистачає на 10 хвилин
        opened[address.site] = Date.now();

        check(address.site, function (state) {
            if (state === 'blocked' && window.appready) Lampa.Noty.show(address.name + ': ' + t('found'));
        });
    }

    // ------------------------------------------------------------------ Перехоплення запитів

    function hookXhr() {
        var proto = window.XMLHttpRequest.prototype;
        var open = proto.open;

        proto.open = function (method, url) {
            var xhr = this;
            var args = Array.prototype.slice.call(arguments);

            xhr.unblock_url = String(url);
            args[1] = route(url);

            if (!xhr.unblock_watch && xhr.addEventListener) {
                xhr.unblock_watch = true;

                var watch = function () {
                    failed(xhr.unblock_url);
                };

                xhr.addEventListener('error', watch);
                xhr.addEventListener('timeout', watch);
            }

            return open.apply(xhr, args);
        };
    }

    function hookFetch() {
        if (!nativeFetch) return;

        window.fetch = function (input, options) {
            var plain = typeof input === 'string' || (window.URL && input instanceof window.URL);

            if (!plain) return nativeFetch.apply(window, arguments);

            var url = String(input);
            var answer = nativeFetch.call(window, route(url), options);

            answer.then(null, function (error) {
                if (!error || error.name !== 'AbortError') failed(url);
            });

            return answer;
        };
    }

    /** Постери та відео браузер вантажить сам, тому адресу міняємо в момент, коли її записують у src */
    function hookSource(type) {
        var proto = type && type.prototype;
        var source = proto && Object.getOwnPropertyDescriptor(proto, 'src');

        if (!source || !source.set || !source.configurable) return;

        Object.defineProperty(proto, 'src', {
            configurable: true,
            enumerable: source.enumerable,
            get: source.get,
            set: function (url) {
                var node = this;

                if (/^(https?:)?\/\//i.test(url)) {
                    node.unblock_url = String(url);

                    if (!node.unblock_watch) {
                        node.unblock_watch = true;
                        node.addEventListener('error', function () {
                            if (node.unblock_url) failed(node.unblock_url);
                        });
                    }

                    url = route(url);
                } else node.unblock_url = '';

                source.set.call(node, url);
            }
        });
    }

    function routeVideo(item) {
        if (!item) return;
        if (typeof item.url === 'string') item.url = route(item.url);

        if (item.quality && typeof item.quality === 'object') {
            for (var name in item.quality) {
                var value = item.quality[name];

                if (typeof value === 'string') item.quality[name] = route(value);
                else if (value && typeof value.url === 'string') value.url = route(value.url);
            }
        }

        if (Object.prototype.toString.call(item.subtitles) === '[object Array]') {
            item.subtitles.forEach(function (subtitle) {
                if (subtitle && typeof subtitle.url === 'string') subtitle.url = route(subtitle.url);
            });
        }
    }

    function routePlaylist(list) {
        if (Object.prototype.toString.call(list) === '[object Array]') list.forEach(routeVideo);
    }

    /** Плеєр телевізора та зовнішні плеєри отримують адресу від Lampa, а не через src */
    function hookPlayer() {
        Lampa.Player.listener.follow('create', function (event) {
            routeVideo(event.data);
            if (event.data) routePlaylist(event.data.playlist);
        });

        var playlist = Lampa.Player.playlist;

        try {
            Lampa.Player.playlist = function (list) {
                routePlaylist(list);
                return playlist.apply(Lampa.Player, arguments);
            };
        } catch (e) {}

        // В Android частина запитів іде повз браузер
        if (Lampa.Platform.is('android')) {
            Lampa.Listener.follow('request_before', function (event) {
                if (event.params && typeof event.params.url === 'string') event.params.url = route(event.params.url);
            });
        }
    }

    // ------------------------------------------------------------------ Налаштування

    function addWords() {
        var words = {
            title: ['Обход блокировок', 'Обхід блокувань', 'Unblock'],
            mode: ['Режим', 'Режим', 'Mode'],
            mode_about: ['Авто: через прокси идут только сайты, которые закрыла сеть', 'Авто: через проксі йдуть лише сайти, які закрила мережа', 'Auto: only the sites your network blocks go through the proxy'],
            mode_auto: ['Авто', 'Авто', 'Auto'],
            mode_all: ['Всё через прокси', 'Усе через проксі', 'Everything through the proxy'],
            mode_off: ['Выключено', 'Вимкнено', 'Off'],
            proxy: ['Адрес прокси', 'Адреса проксі', 'Proxy address'],
            proxy_about: ['Вместе с ключом, например name.workers.dev/key', 'Разом із ключем, наприклад name.workers.dev/key', 'Including the key, for example name.workers.dev/key'],
            sites: ['Всегда через прокси', 'Завжди через проксі', 'Always through the proxy'],
            sites_about: ['Сайты через запятую, если авто их не заметило', 'Сайти через кому, якщо авто їх не помітило', 'Comma-separated sites that auto mode missed'],
            check: ['Проверить', 'Перевірити', 'Check'],
            check_about: ['Работает ли прокси и какие сайты закрыты', 'Чи працює проксі та які сайти закриті', 'Whether the proxy works and which sites are blocked'],
            wait: ['Проверяю…', 'Перевіряю…', 'Checking…'],
            found: ['закрыт сетью, теперь идёт через прокси. Откройте ещё раз', 'закрито мережею, тепер іде через проксі. Відкрийте ще раз', 'is blocked and now goes through the proxy. Open it again'],
            tmdb: ['Каталог закрыт сетью, включён встроенный прокси TMDB. Перезапустите Lampa', 'Каталог закрито мережею, увімкнено вбудований проксі TMDB. Перезапустіть Lampa', 'The catalogue is blocked, the built-in TMDB proxy is now on. Restart Lampa'],
            state_open: ['открывается напрямую', 'відкривається напряму', 'opens directly'],
            state_blocked: ['закрыт, идёт через прокси', 'закрито, йде через проксі', 'blocked, goes through the proxy'],
            state_closed: ['закрыт, нужен прокси', 'закрито, потрібен проксі', 'blocked, a proxy is needed'],
            state_dead: ['не отвечает даже через прокси', 'не відповідає навіть через проксі', 'no answer even through the proxy'],
            state_unknown: ['проверить не удалось', 'перевірити не вдалося', 'could not check'],
            proxy_ok: ['работает', 'працює', 'works'],
            proxy_key: ['отвечает, но ключ неверный', 'відповідає, але ключ неправильний', 'answers, but the key is wrong'],
            proxy_bad: ['не отвечает', 'не відповідає', 'does not answer'],
            proxy_none: ['адрес не указан', 'адресу не вказано', 'no address set']
        };
        var add = {};

        for (var key in words) add[ID + '_' + key] = { ru: words[key][0], uk: words[key][1], en: words[key][2] };

        Lampa.Lang.add(add);
    }

    function checkProxy(done) {
        var base = proxy();

        if (!base) return done('none');
        if (!nativeFetch) return done('bad');

        reach(base, {}, function (ok, answer) {
            if (!ok) return done('bad');
            if (answer.status === 403 || answer.status === 404) return done('key');

            answer.json().then(function (json) {
                done(json && json.ok ? 'ok' : 'bad');
            }, function () {
                done('key');        // відповіла звичайна сторінка: адресу вписано без ключа
            });
        });
    }

    function report() {
        var sites = mainSites();
        var states = {};
        var left;

        for (var site in blocked) if (sites.indexOf(site) < 0) sites.push(site);

        left = sites.length + 1;
        Lampa.Noty.show(t('wait'));

        function ready() {
            if (--left) return;

            var items = [{ title: t('proxy'), subtitle: t('proxy_' + states.proxy) }];

            sites.forEach(function (site) {
                items.push({ title: site.replace(/^https?:\/\//, ''), subtitle: t('state_' + states[site]) });
            });

            var back = function () {
                Lampa.Controller.toggle('settings_component');
            };

            Lampa.Select.show({ title: t('title'), items: items, onSelect: back, onBack: back });
        }

        checkProxy(function (state) {
            states.proxy = state;
            ready();
        });

        sites.forEach(function (site) {
            check(site, function (state) {
                states[site] = state;
                ready();
            });
        });
    }

    function addSettings() {
        Lampa.SettingsApi.addComponent({ component: ID, name: t('title'), icon: ICON });

        Lampa.SettingsApi.addParam({
            component: ID,
            param: { name: ID + '_mode', type: 'select', values: { auto: t('mode_auto'), all: t('mode_all'), off: t('mode_off') }, 'default': 'auto' },
            field: { name: t('mode'), description: t('mode_about') }
        });
        Lampa.SettingsApi.addParam({
            component: ID,
            param: { name: ID + '_proxy', type: 'input', values: '', 'default': '', placeholder: 'name.workers.dev/key' },
            field: { name: t('proxy'), description: t('proxy_about') },
            onChange: function () {
                opened = {};
                watchKnown();
            }
        });
        Lampa.SettingsApi.addParam({
            component: ID,
            param: { name: ID + '_sites', type: 'input', values: '', 'default': '', placeholder: 'site.com, site.org' },
            field: { name: t('sites'), description: t('sites_about') }
        });
        Lampa.SettingsApi.addParam({
            component: ID,
            param: { name: ID + '_check', type: 'button' },
            field: { name: t('check'), description: t('check_about') },
            onChange: report
        });
    }

    // ------------------------------------------------------------------ Запуск

    /** Каталог потрібен одразу, тому його сайти перевіряємо самі, а не чекаємо, поки щось не завантажиться */
    function watchKnown() {
        if (setting('mode', 'auto') !== 'auto') return;

        var main = mainSites();
        var sites = main.slice();
        var now = Date.now();

        for (var site in blocked) if (sites.indexOf(site) < 0 && now - blocked[site] > BLOCKED_LIFE) sites.push(site);

        sites.forEach(function (site) {
            var before = blocked[site];

            if (before && now - before < BLOCKED_LIFE) return;

            check(site, function (state) {
                if (main.indexOf(site) < 0) return;

                if (state === 'blocked' && !before) Lampa.Noty.show(site.replace(/^https?:\/\//, '') + ': ' + t('found'));

                // Свого проксі ще немає: для каталогу Lampa має вбудований. Немає інтернету — не чіпаємо
                if (state === 'closed' && /themoviedb|tmdb\.org/.test(site) && !Lampa.Storage.field('proxy_tmdb')) {
                    reach('https://www.gstatic.com/generate_204', { mode: 'no-cors' }, function (online) {
                        if (!online || Lampa.Storage.field('proxy_tmdb')) return;
                        Lampa.Storage.set('proxy_tmdb', true);
                        Lampa.Noty.show(t('tmdb'));
                    });
                }
            });
        });
    }

    function init() {
        addSettings();
        hookPlayer();
        watchKnown();
    }

    addWords();
    hookXhr();
    hookFetch();
    hookSource(window.HTMLImageElement);
    hookSource(window.HTMLMediaElement);

    if (window.appready) init();
    else {
        Lampa.Listener.follow('app', function (event) {
            if (event.type === 'ready') init();
        });
    }
})();
