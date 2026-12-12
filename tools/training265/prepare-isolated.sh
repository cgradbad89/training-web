#!/bin/sh
set -eu

commit=$(git rev-parse --verify "${1:-HEAD}^{commit}")
staging=$(mktemp -d)
git archive "$commit" package.json package-lock.json tsconfig.json \
  src/lib src/utils src/types src/services tools/training265/isolated-route.ts |
  tar -xf - -C "$staging"
route="$staging/src/app/api/training-265/[endpoint]"
mkdir -p "$route"
mv "$staging/tools/training265/isolated-route.ts" "$route/route.ts"
cat > "$staging/next.config.ts" <<'TS'
import type { NextConfig } from "next";

const config: NextConfig = {
  poweredByHeader: false,
  typescript: { tsconfigPath: "tsconfig.build.json" },
};
export default config;
TS
cat > "$staging/tsconfig.build.json" <<'JSON'
{
  "extends": "./tsconfig.json",
  "include": ["next-env.d.ts", "src/app/**/*.ts", ".next/types/**/*.ts"],
  "exclude": ["node_modules"]
}
JSON
printf '{"framework":"nextjs","regions":["iad1"]}\n' > "$staging/vercel.json"
printf '%s\n' "$staging"
