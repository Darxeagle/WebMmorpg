#!/usr/bin/env bash
# Self-signed TLS certificate for the LAN web build (clientGodot/docs/web-build.md): dev.crt / dev.key for tools/serve_web.py,
# dev.pfx for the game server's Kestrel (password webrpg-dev). Output: clientGodot/build/certs/ (git-ignored, never commit keys).
# usage: bash tools/make_dev_cert.sh [LAN_IP]      (default: the first 192.168.x address of ipconfig)
set -euo pipefail
OPENSSL="${OPENSSL:-/c/Program Files/Git/usr/bin/openssl.exe}"
[ -x "$OPENSSL" ] || OPENSSL=openssl
IP="${1:-$(ipconfig | tr -d '\r' | grep -oE 'IPv4[^:]*: *192\.168\.[0-9.]+' | head -n1 | grep -oE '192\.168\.[0-9.]+')}"
[ -n "$IP" ] || { echo "no LAN address found, pass it as the first argument" >&2; exit 1; }
OUT="$(cd "$(dirname "$0")/.." && pwd)/clientGodot/build/certs"
mkdir -p "$OUT"
cat > "$OUT/openssl.cnf" <<CNF
[req]
distinguished_name=dn
x509_extensions=v3
prompt=no
[dn]
CN=webmmorpg-dev-lan
[v3]
subjectAltName=@san
basicConstraints=critical,CA:FALSE
keyUsage=critical,digitalSignature,keyEncipherment
extendedKeyUsage=serverAuth
[san]
IP.1=$IP
IP.2=127.0.0.1
DNS.1=localhost
CNF
export MSYS_NO_PATHCONV=1
"$OPENSSL" req -x509 -newkey rsa:2048 -nodes -keyout "$OUT/dev.key" -out "$OUT/dev.crt" -days 825 -config "$OUT/openssl.cnf"
"$OPENSSL" pkcs12 -export -out "$OUT/dev.pfx" -inkey "$OUT/dev.key" -in "$OUT/dev.crt" -passout pass:webrpg-dev
echo "certificate for $IP, 127.0.0.1, localhost written to $OUT"
