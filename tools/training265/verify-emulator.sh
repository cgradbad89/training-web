#!/bin/bash
set -euo pipefail

if [[ $# != 1 || ! -f "$1" ]]; then
  echo "Usage: bash tools/training265/verify-emulator.sh /absolute/path/to/cached-firestore-emulator.jar" >&2
  exit 2
fi
jar="$(cd -- "$(dirname -- "$1")" && pwd -P)/$(basename -- "$1")"
root="$(cd -- "$(dirname -- "$0")/../.." && pwd -P)"
runtime="$(mktemp -d /private/tmp/training265-emulator.XXXXXX)"
java="$(command -v java)"

# Seatbelt is inherited by the emulator, Node, Vitest and maintenance children.
# Do not inherit project, credential, proxy, cache, or emulator env settings.
exec /usr/bin/sandbox-exec -p '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))' \
  /usr/bin/env -i PATH="$PATH" TMPDIR="$runtime" TZ=America/New_York CI=1 \
  FIRESTORE_EMULATOR_HOST=127.0.0.1:8574 TW265_EMULATOR_TESTS=true \
  NEXT_PUBLIC_FIREBASE_PROJECT_ID=demo-training-265 \
  /bin/bash -s -- "$jar" "$root" "$java" <<'RUN'
set -euo pipefail
jar="$1"
root="$2"
java="$3"
pid=""
cleanup() {
  if [[ -n "$pid" ]]; then
    kill "$pid" 2>/dev/null || true
    wait "$pid" 2>/dev/null || true
  fi
  if [[ -f "$TMPDIR/firestore.log" && "$1" == "0" ]]; then rm "$TMPDIR/firestore.log"; fi
  rmdir "$TMPDIR" 2>/dev/null || true
}
trap 'cleanup "$?"' EXIT
if curl --silent --max-time 1 --output /dev/null "http://$FIRESTORE_EMULATOR_HOST/"; then
  echo "Emulator test port 8574 is already occupied" >&2
  exit 1
fi
cd "$root"
"$java" -Djava.net.preferIPv4Stack=true -jar "$jar" --host 127.0.0.1 --port 8574 \
  --project_id demo-training-265 --single_project_mode true --rules firestore.training265.rules \
  > "$TMPDIR/firestore.log" 2>&1 &
pid=$!
for i in {1..80}; do
  kill -0 "$pid" 2>/dev/null || break
  if curl --silent --max-time 1 --output /dev/null "http://$FIRESTORE_EMULATOR_HOST/"; then
    npm test -- src/lib/training265/__tests__/firestore.emulator.test.ts
    exit
  fi
  sleep .25
done
cat "$TMPDIR/firestore.log" >&2
exit 1
RUN
