#!/bin/sh
set -eu

export PORT="${PORT:-8080}"
RAW_UPSTREAM="${EAS_API_UPSTREAM:-http://127.0.0.1:8000}"
# Strip trailing slash so proxy_pass preserves original request URI.
export EAS_API_UPSTREAM="${RAW_UPSTREAM%/}"

if [ -z "${EAS_API_HOST:-}" ]; then
  stripped="${EAS_API_UPSTREAM#http://}"
  stripped="${stripped#https://}"
  export EAS_API_HOST="${stripped%%/*}"
fi

envsubst '${PORT} ${EAS_API_UPSTREAM} ${EAS_API_HOST}' \
  < /etc/nginx/templates/default.conf.template \
  > /etc/nginx/conf.d/default.conf

exec nginx -g 'daemon off;'
