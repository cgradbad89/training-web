FROM docker.io/library/node@sha256:987aaf3d2df4ec9686fff519d7a4f88b30843b1eed8576c14a045db49fcced96
WORKDIR /app
ENV NODE_DISABLE_COMPILE_CACHE=1 NODE_ENV=production
COPY . .
RUN test "$(node -p 'process.versions.node')" = 24.24.0 && \
    cd tools/garmin-fit-local/node_modules/@garmin/fitsdk && \
    echo '6cc7ff94b5afc8c3a2b14aeb3e90da97a9fb6c8d40644304da94df5cf56428cf  LICENSE.txt' | sha256sum -c - && \
    node --input-type=module -e 'import { Profile } from "./src/index.js"; import assert from "node:assert/strict"; const { major, minor, patch, type } = Profile.version; assert.deepEqual([major, minor, patch, type], [21, 222, 0, "Release"]);'
USER node
EXPOSE 8080
CMD ["node", "--experimental-transform-types", "--disable-warning=ExperimentalWarning", "--import", "./tools/garmin-hosted/bootstrap.mjs", "./tools/garmin-private-worker/productionEntry.mts"]
