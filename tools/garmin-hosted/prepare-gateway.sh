#!/bin/sh
set -eu
commit=$(git rev-parse --verify "${1:-HEAD}^{commit}")
staging=$(mktemp -d)
git archive "$commit" package.json package-lock.json tsconfig.json next.config.ts src/lib src/utils src/types src/services tools/garmin-hosted/gateway-route.ts tools/garmin-hosted/vercel.json |
  tar -xf - -C "$staging"
mkdir -p "$staging/src/app/api/garmin/workouts"
cp "$staging/tools/garmin-hosted/gateway-route.ts" "$staging/src/app/api/garmin/workouts/route.ts"
cp "$staging/tools/garmin-hosted/vercel.json" "$staging/vercel.json"
cat > "$staging/tsconfig.build.json" <<'JSON'
{
  "extends": "./tsconfig.json",
  "include": ["next-env.d.ts", "src/app/api/garmin/workouts/route.ts", ".next/types/**/*.ts"],
  "exclude": ["node_modules"]
}
JSON
printf '%s\n' "$staging"
