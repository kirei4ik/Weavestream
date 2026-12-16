# Portable equipment registry (task 03) — own image for Coolify/compose.
# Node 24 carries `node:sqlite` without flags; the service has no npm
# dependencies, so nothing is installed here — the source is copied as-is.
FROM node:24.22.1-alpine3.24@sha256:06d7adf3e0ef61a13f1d28682726366f97a15aa1888c934d3ecec86c33918b53

ENV NODE_ENV=production \
    EQUIPMENT_REGISTRY_HOST=0.0.0.0 \
    EQUIPMENT_REGISTRY_PORT=30310 \
    EQUIPMENT_REGISTRY_DB=/var/lib/equipment-registry/registry.sqlite

# tini reaps zombies, su-exec drops to the unprivileged user after the
# entrypoint has fixed ownership of the (host bind-mounted) data directory.
RUN apk add --no-cache su-exec tini

WORKDIR /app
COPY tools/equipment-registry/ /app/
COPY tools/equipment-registry/entrypoint.sh /usr/local/bin/registry-entrypoint.sh

RUN chmod +x /usr/local/bin/registry-entrypoint.sh \
    && mkdir -p /var/lib/equipment-registry \
    && addgroup -S registry && adduser -S registry -G registry \
    && chown -R registry:registry /var/lib/equipment-registry

EXPOSE 30310

# The registry refuses to start without EQUIPMENT_REGISTRY_TOKEN — fail fast.
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
    CMD wget -qO- "http://127.0.0.1:${EQUIPMENT_REGISTRY_PORT}/healthz" >/dev/null 2>&1 || exit 1

ENTRYPOINT ["/usr/local/bin/registry-entrypoint.sh"]
CMD ["node", "--experimental-sqlite", "--no-warnings", "src/cli.mjs", "serve"]
