ARG NODE24_IMAGE
FROM ${NODE24_IMAGE}
WORKDIR /app

COPY tools/garmin-hosted/worker-package.json ./package.json
COPY tools/garmin-hosted/worker-package-lock.json ./package-lock.json
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY src/lib ./src/lib
COPY src/utils ./src/utils
COPY src/types ./src/types
COPY tools/garmin-hosted/listener.mts tools/garmin-hosted/identity.mts tools/garmin-hosted/worker.mts tools/garmin-hosted/composition.mts tools/garmin-hosted/synthetic.mts tools/garmin-hosted/syntheticTransport.mts tools/garmin-hosted/bootstrap.mjs ./tools/garmin-hosted/

ENV NODE_ENV=production
USER node
EXPOSE 8080
CMD ["node", "--experimental-transform-types", "--disable-warning=ExperimentalWarning", "--import", "./tools/garmin-hosted/bootstrap.mjs", "./tools/garmin-hosted/worker.mts"]
