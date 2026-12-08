#!/bin/sh
# A fresh data folder from a bind mount belongs to root. It is handed to
set -e
if [ "$(id -u)" = 0 ]; then
  [ "$(stat -c %u /data)" = "$(id -u node)" ] || chown node:node /data
  exec su-exec node "$@"
fi
exec "$@"
