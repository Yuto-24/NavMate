#!/bin/sh
# Each invocation runs inside its own Firestore emulator and runner.
set -eu

case "${1:-}" in
  chromium|webkit)
    if [ "$#" = 1 ]; then
      npm --prefix web run test:sync -- --project="$1" --workers=2
    else
      case "$2" in 1/2|2/2|1/3|2/3|3/3) ;; *) echo "Invalid sync shard: $2" >&2; exit 2 ;; esac
      # One worker per isolated runner: tests never compete for its emulator or CPU.
      npm --prefix web run test:sync -- --project="$1" --fully-parallel --workers=1 --shard="$2"
    fi
    ;;
  contracts)
    [ "$#" = 1 ] || { [ "$#" = 2 ] && [ "$2" = storage ]; } || exit 2
    npm --prefix web run test:firestore
    npm --prefix web run test:storage-upgrade
    if [ "$#" = 1 ]; then
      npm --prefix web run test:migration
    fi
    ;;
  migration-chromium|migration-ipad-webkit)
    npm --prefix web run test:migration -- --project="${1#migration-}"
    ;;
  *)
    echo "Unknown account-sync suite: ${1:-missing}" >&2
    exit 2
    ;;
esac
