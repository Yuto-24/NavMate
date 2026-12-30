#!/bin/sh
# Each invocation runs inside its own Firestore emulator and runner.
set -eu

case "${1:-}" in
  chromium|webkit)
    if [ "$1" = webkit ] && [ "$#" = 2 ] && [ "$2" = ci ]; then
      npm --prefix web run test:sync -- --project=webkit --workers=2
      npm --prefix web run test:migration -- --project=ipad-webkit --grep @migration-errors
      npm --prefix web run test:storage-upgrade -- --project=webkit --grep 'schema4-transition[.]spec[.]ts'
    elif [ "$#" = 1 ]; then
      npm --prefix web run test:sync -- --project="$1" --workers=2
    else
      case "$2" in 1/2|2/2|1/3|2/3|3/3|1/5|2/5|3/5|4/5|5/5) ;; *) echo "Invalid sync shard: $2" >&2; exit 2 ;; esac
      # One worker per isolated runner: tests never compete for its emulator or CPU.
      npm --prefix web run test:sync -- --project="$1" --fully-parallel --workers=1 --shard="$2"
    fi
    ;;
  contracts)
    case "$#:${2:-}" in 1:|2:storage|2:ci) ;; *) exit 2 ;; esac
    npm --prefix web run test:firestore
    if [ -n "${FIRESTORE_EMULATOR_HOST:-}" ]; then
      SHARE_TEST_EMULATOR="$FIRESTORE_EMULATOR_HOST" PYTHONPATH=src:. python -m pytest -q tests/unit/test_project_share.py
    fi
    if [ "${2:-}" = ci ]; then
      npm --prefix web run test:storage-upgrade -- --workers=2 --grep-invert '^webkit .*schema4-transition[.]spec[.]ts'
    else
      npm --prefix web run test:storage-upgrade
    fi
    if [ "$#" = 1 ]; then
      npm --prefix web run test:migration
    fi
    ;;
  migration-chromium|migration-ipad-webkit)
    case "$#:${2:-}" in 1:|2:ci) ;; *) exit 2 ;; esac
    if [ "$1" = migration-ipad-webkit ] && [ "${2:-}" = ci ]; then
      npm --prefix web run test:migration -- --project=ipad-webkit --grep-invert @migration-errors
    else
      npm --prefix web run test:migration -- --project="${1#migration-}"
    fi
    ;;
  *)
    echo "Unknown account-sync suite: ${1:-missing}" >&2
    exit 2
    ;;
esac
