# hub-pipe relay. Build from the repository root:
#   docker build -f deploy/Dockerfile -t hubpipe:local .
FROM node:22-alpine

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund && npm cache clean --force
COPY src ./src

# State (PC records, enrolment codes, own certificate in ACME mode) lives in a
# volume; the admin socket in a tmpfs. Both belong to the non-root user.
RUN mkdir -p /var/lib/hubpipe /run/hubpipe /etc/hubpipe \
 && chown node:node /var/lib/hubpipe /run/hubpipe \
 && chmod 0700 /var/lib/hubpipe /run/hubpipe

ENV NODE_ENV=production HUBPIPE_CONFIG=/etc/hubpipe/config.json
USER node

# Ports are settings in config.json; these are the usual ones inside the container.
EXPOSE 8443 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD ["node", "src/healthcheck.js"]

ENTRYPOINT ["node", "src/cli.js"]
CMD ["run"]
