/* A tiny local stand-in for https://telegram.org/js/telegram-web-app.js, for testing clientGodot/web/telegram_shell.html in a plain browser.
 * tools/serve_web.py serves it at /__tg_stub/telegram-web-app.js ONLY when the request has ?tgstub=1, and the shell asks for it only when the page URL has ?tgstub=1.
 * Never loaded by default, and never a real Telegram: initData is fake, nothing is signed.
 *
 * Page URL (the launch parameters Telegram puts in the hash decide the platform and version):
 *   http://127.0.0.1:8082/?tgstub=1&server=...&static=...#tgWebAppData=query_id%3DAAtest%26user%3D%257B%2522id%2522%253A1%252C%2522first_name%2522%253A%2522Test%2522%257D&tgWebAppVersion=8.0&tgWebAppPlatform=android
 * Optional query parameters of the stub:
 *   tgstubh=500          viewportStableHeight in CSS px (default: the window's inner height), viewportHeight too
 *   tgstubsafe=t,r,b,l   safeAreaInset (CSS px); tgstubcontent=t,r,b,l   contentSafeAreaInset
 *   tgtoken=<fake bot token>   initData is SIGNED with that token (user 999000111 "Tester", fresh auth_date) so a scratch server started with the same
 *                        token in Telegram__BotToken accepts it (automatic login test). Made-up token only, never the real one.
 *                        Also tgstubuser=<id>, tgstubname=<first name>, tgstubage=<seconds old>, tgstubtamper=1 (see the signing block below).
 * window.Telegram.WebApp.BackButton._fn() simulates the Android back button while the text bar is open.
 * Every method call is recorded in window.__tgStubCalls (name + arguments) for the test to read.
 */
(function () {
	'use strict';
	var query = new URLSearchParams(location.search);
	var hash = new URLSearchParams((location.hash || '').replace(/^#/, ''));
	var calls = window.__tgStubCalls = [];
	var handlers = {};

	function insets(text) {
		var p = String(text || '0,0,0,0').split(',').map(function (v) { return Number(v) || 0; });
		return { top: p[0] || 0, right: p[1] || 0, bottom: p[2] || 0, left: p[3] || 0 };
	}

	function version(v) { return String(v).split('.').map(Number); }
	function atLeast(have, want) {
		var a = version(have), b = version(want);
		for (var i = 0; i < Math.max(a.length, b.length); i++) {
			if ((a[i] || 0) !== (b[i] || 0)) { return (a[i] || 0) > (b[i] || 0); }
		}
		return true;
	}

	function record(name) {
		return function () { calls.push([name].concat(Array.prototype.slice.call(arguments))); };
	}

	/* ---- optional SIGNED initData for a TEST bot token (?tgtoken=<fake token>) ---------------------------------------
	 * Telegram's scheme (https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app): secret = HMAC_SHA256(key "WebAppData", token),
	 * hash = hex(HMAC_SHA256(key secret, "k=v\n..." of every field except hash, sorted by key)). Plain synchronous SHA-256 (not SubtleCrypto: the shell reads
	 * initData right after this script loads, and SubtleCrypto is async and needs a secure context, which a LAN http page is not).
	 * The token is whatever the page URL says: use a made-up one and start a scratch server with the same value in Telegram__BotToken, NEVER the real bot token.
	 * ?tgstubuser=<id> (default 999000111) and ?tgstubname=<first name> (default Tester) choose the fake user; ?tgstubage=<seconds> makes auth_date that old
	 * (a negative number is the future), for the "expired" tests; ?tgstubtamper=1 flips one hex digit of the hash. */
	var K = [
		0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
		0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
		0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
		0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
		0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
		0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2];

	function utf8(text) { return Array.prototype.slice.call(new TextEncoder().encode(text)); }

	function sha256(bytes) {
		var h = [0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19];
		var msg = bytes.slice();
		var bitLen = bytes.length * 8;
		msg.push(0x80);
		while (msg.length % 64 !== 56) { msg.push(0); }
		for (var s = 56; s >= 0; s -= 8) { msg.push(s >= 32 ? 0 : (bitLen >>> s) & 0xff); }
		function rotr(x, n) { return (x >>> n) | (x << (32 - n)); }
		for (var off = 0; off < msg.length; off += 64) {
			var w = new Array(64);
			for (var i = 0; i < 16; i++) {
				w[i] = (msg[off + 4 * i] << 24) | (msg[off + 4 * i + 1] << 16) | (msg[off + 4 * i + 2] << 8) | msg[off + 4 * i + 3];
			}
			for (i = 16; i < 64; i++) {
				var s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
				var s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
				w[i] = (w[i - 16] + s0 + w[i - 7] + s1) | 0;
			}
			var a = h[0], b = h[1], c = h[2], d = h[3], e = h[4], f = h[5], g = h[6], hh = h[7];
			for (i = 0; i < 64; i++) {
				var t1 = (hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
				var t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
				hh = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
			}
			h[0] = (h[0] + a) | 0; h[1] = (h[1] + b) | 0; h[2] = (h[2] + c) | 0; h[3] = (h[3] + d) | 0;
			h[4] = (h[4] + e) | 0; h[5] = (h[5] + f) | 0; h[6] = (h[6] + g) | 0; h[7] = (h[7] + hh) | 0;
		}
		var out = [];
		h.forEach(function (v) { out.push((v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255); });
		return out;
	}

	function hmacSha256(key, message) {
		if (key.length > 64) { key = sha256(key); }
		while (key.length < 64) { key.push(0); }
		var inner = key.map(function (b) { return b ^ 0x36; }).concat(message);
		var outer = key.map(function (b) { return b ^ 0x5c; }).concat(sha256(inner));
		return sha256(outer);
	}

	function hex(bytes) { return bytes.map(function (b) { return ('0' + b.toString(16)).slice(-2); }).join(''); }

	/* The signed initData string for `token`, or '' when the page asks for none. */
	function signedInitData(token) {
		if (!token) { return ''; }
		var user = { id: Number(query.get('tgstubuser')) || 999000111, first_name: query.get('tgstubname') || 'Tester', username: 'tester_stub', language_code: 'en' };
		var age = Number(query.get('tgstubage')) || 0;
		var fields = { query_id: 'AAStubQuery', user: JSON.stringify(user), auth_date: String(Math.floor(Date.now() / 1000) - age) };
		var check = Object.keys(fields).sort().map(function (k) { return k + '=' + fields[k]; }).join('\n');
		var secret = hmacSha256(utf8('WebAppData'), utf8(token));
		var hash = hex(hmacSha256(secret, utf8(check)));
		if (query.get('tgstubtamper') === '1') { hash = hash.slice(0, 63) + (hash.slice(63) === '0' ? '1' : '0'); }
		fields.hash = hash;
		return Object.keys(fields).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(fields[k]); }).join('&');
	}

	var initData = signedInitData(query.get('tgtoken')) || hash.get('tgWebAppData') || '';
	var unsafe = {};
	try { new URLSearchParams(initData).forEach(function (v, k) { unsafe[k] = v; }); } catch (e) { /* fake data, ignore */ }
	try { if (unsafe.user) { unsafe.user = JSON.parse(unsafe.user); } } catch (e) { /* keep the string */ }

	var WebApp = {
		initData: initData,
		initDataUnsafe: unsafe,
		version: hash.get('tgWebAppVersion') || '6.0',
		platform: hash.get('tgWebAppPlatform') || 'unknown',
		colorScheme: 'light',
		isExpanded: false,
		isFullscreen: false,
		viewportHeight: Number(query.get('tgstubh')) || window.innerHeight,
		viewportStableHeight: Number(query.get('tgstubh')) || window.innerHeight,
		safeAreaInset: insets(query.get('tgstubsafe')),
		contentSafeAreaInset: insets(query.get('tgstubcontent')),
		BackButton: {
			isVisible: false,
			_fn: null,
			show: function () { this.isVisible = true; calls.push(['BackButton.show']); },
			hide: function () { this.isVisible = false; calls.push(['BackButton.hide']); },
			onClick: function (fn) { this._fn = fn; calls.push(['BackButton.onClick']); },
			offClick: function () { this._fn = null; calls.push(['BackButton.offClick']); },
		},
		isVersionAtLeast: function (v) { return atLeast(WebApp.version, v); },
		onEvent: function (name, fn) { (handlers[name] = handlers[name] || []).push(fn); calls.push(['onEvent', name]); },
		offEvent: function (name, fn) { handlers[name] = (handlers[name] || []).filter(function (f) { return f !== fn; }); },
		ready: record('ready'),
		expand: function () { WebApp.isExpanded = true; calls.push(['expand']); },
		close: record('close'),
		disableVerticalSwipes: record('disableVerticalSwipes'),
		enableVerticalSwipes: record('enableVerticalSwipes'),
		setHeaderColor: record('setHeaderColor'),
		setBackgroundColor: record('setBackgroundColor'),
		setBottomBarColor: record('setBottomBarColor'),
		requestFullscreen: function () { WebApp.isFullscreen = true; calls.push(['requestFullscreen']); },
		exitFullscreen: function () { WebApp.isFullscreen = false; calls.push(['exitFullscreen']); },
	};
	/* Test hook: window.__tgStubEmit('viewportChanged', {height: 400}) sets the stable height and fires the event. */
	window.__tgStubEmit = function (name, patch) {
		Object.keys(patch || {}).forEach(function (k) { WebApp[k] = patch[k]; });
		(handlers[name] || []).forEach(function (fn) { fn.call(WebApp, { isStateStable: true }); });
	};
	window.Telegram = { WebApp: WebApp };
}());
