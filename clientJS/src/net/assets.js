// Static assets (tiles, art, sprite sets, quest images, manifests): the ONE place that builds their URLs and fetches them, so the base
// URL rules (trailing slash, an already absolute link, the `?v=` hash a caller appends) behave the same for every kind of asset.
//
//   assetUrl(base, '/art-cache/x.png')  -> 'http://static.host/art-cache/x.png'    (base = config.staticBase; '' = same origin)
//   assetUrl(base, 'https://cdn/x.png') -> unchanged                                 (any scheme: http:, https:, data:, blob:)
//   await fetchJson(url, fetchFn)       -> parsed JSON; throws on a non-OK answer
//   await fetchBitmap(url, fetchFn)     -> ImageBitmap; throws on a non-OK answer

import { decodeBlob } from '../core/decodeImage.js';

const HAS_SCHEME =/^[a-z][a-z0-9+.-]*:/i;

/** The URL of a static asset: `pathOrLink` as is when it is absolute (has a scheme) or there is no base, else joined to `base` with one slash. */
export function assetUrl(base, pathOrLink) {
    const link = String(pathOrLink ?? '');
    if (HAS_SCHEME.test(link) || !base) return link;
    return String(base).replace(/\/+$/, '') + (link.startsWith('/') ? '' : '/') + link;
}

/** fetch with a thrown Error('HTTP <status> for <url>') on a non-OK answer. `init` is passed on only when given (an AbortSignal, ...). */
export async function fetchOk(url, fetchFn = globalThis.fetch, init = undefined) {
    const res = init === undefined ? await fetchFn(url) : await fetchFn(url, init);
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return res;
}

/** GET + parse JSON; throws on a non-OK answer or invalid JSON (callers that can live without it catch). */
export async function fetchJson(url, fetchFn = globalThis.fetch, init = undefined) {
    return (await fetchOk(url, fetchFn, init)).json();
}

/**
 * GET + decode an image: resolves an ImageBitmap, or a canvas when the WebView cannot make a bitmap (core/decodeImage.js; `decode` is
 * injectable for tests).
 */
export async function fetchBitmap(url, fetchFn = globalThis.fetch, init = undefined, decode = decodeBlob) {
    const blob = await (await fetchOk(url, fetchFn, init)).blob();
    return decode(blob);
}
