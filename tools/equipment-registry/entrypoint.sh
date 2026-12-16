#!/bin/sh
# SPDX-License-Identifier: AGPL-3.0-or-later
#
# Equipment registry container entrypoint.
#
# Mirrors docker/api-entrypoint.sh: a bind-mounted host directory arrives owned
# by root, while the service runs as the unprivileged `registry` user. Make the
# database directory writable by that user first, then drop privileges. Without
# this SQLite answers "unable to open database file" and the container restarts
# in a loop.
set -eu

db="${EQUIPMENT_REGISTRY_DB:-/var/lib/equipment-registry/registry.sqlite}"
dir=$(dirname "$db")

mkdir -p "$dir"
if ! su-exec registry sh -c "test -w \"$dir\""; then
  chown -R registry:registry "$dir"
fi

exec /sbin/tini -- su-exec registry "$@"
