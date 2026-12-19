#!/usr/bin/env bash
# Puts dani's web address into the shared Caddy: deploy/web.caddy with the platform's domain instead of the local names.
# usage: install-web.sh [--print]      reads DOMAIN and SITE_SCHEME from platform/infra/.env (INFRA_ENV overrides the file)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"; INFRA="$(cd "$HERE/../../platform/infra" && pwd)"
ENV_FILE="${INFRA_ENV:-$INFRA/.env}"
[ -f "$ENV_FILE" ] || { echo "$ENV_FILE not found: run make init in platform/infra first" >&2; exit 1; }
setting(){ sed -n "s/^$1=//p" "$ENV_FILE" | tail -1; }
DOMAIN="$(setting DOMAIN)"; SCHEME="$(setting SITE_SCHEME)"
[[ "$DOMAIN" =~ ^[a-z0-9.-]+$ ]] || { echo "DOMAIN is missing or not a host name in $ENV_FILE" >&2; exit 1; }

render(){ sed -e "s#http://dani\.localhost#${SCHEME}dani.${DOMAIN}#g" -e "s#auth-api\.localhost#auth-api.${DOMAIN}#g" -e "s#dani-api\.localhost#dani-api.${DOMAIN}#g" "$HERE/web.caddy"; }
if [ "${1:-}" = "--print" ]; then render; exit 0; fi

render > "$INFRA/conf.d/dani-web.caddy"
(cd "$INFRA" && docker compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile)
echo "web address installed: ${SCHEME:-https://}dani.${DOMAIN}"
