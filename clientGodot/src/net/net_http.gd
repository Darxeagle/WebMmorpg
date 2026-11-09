class_name NetHttp
extends RefCounted
## The one place the client makes an HTTPRequest. In a WEB build the browser's fetch() has already decoded a gzip / br body by the time Godot sees it, but the response still carries
## `Content-Encoding: gzip`, and an HTTPRequest with accept_gzip on would run StreamPeerGzip over the plain bytes: result 8 (RESULT_BODY_DECOMPRESS_FAILED) with http 200, i.e. no data at all
## (a Cloudflare / nginx compressed map JSON gave a black world). So a web request never decodes by itself; a desktop request keeps Godot's default (it asks for gzip and decodes it).


## Whether an HTTPRequest should decode gzip bodies itself: yes on desktop, never in a web build (the browser did it). `web` is injectable for tests.
static func decodes_gzip(web: bool = OS.has_feature("web")) -> bool:
	return not web


## A new HTTPRequest configured for this platform (the caller adds it to the tree and frees it).
static func new_request(web: bool = OS.has_feature("web")) -> HTTPRequest:
	var req := HTTPRequest.new()
	req.accept_gzip = decodes_gzip(web)
	return req


## "https://h/maps/x.json result=8 http=200": one failed request as the overlay and the log print it.
static func failure_text(url: String, result: int, http: int) -> String:
	return "%s result=%d http=%d" % [url, result, http]
