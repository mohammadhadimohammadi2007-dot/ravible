# syntax=docker/dockerfile:1.7
# ---------------------------------------------------------------------------
# Tandem — production image.
#
# Two-stage build:
#   1. `builder`  installs full deps + runs `next build` (creates .next).
#   2. `runner`   is the runtime image. It re-installs deps (prod-friendly
#      layout with prod + `tsx` for the socket server) and copies the built
#      Next output. Runs as a non-root user, exposes 3000 (web) and 3001
#      (socket); the compose file starts one container per role.
# ---------------------------------------------------------------------------

# ---- 1. build ----------------------------------------------------------------
FROM node:20-alpine AS builder

# Native deps for @node-rs/argon2 and other prebuilt-native packages.
RUN apk add --no-cache libc6-compat

WORKDIR /app

# Only copy manifests first so the npm layer caches.
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

# Copy the rest of the source and build.
COPY . .

# The runtime stage COPYs /app/public even when the project has no static
# assets — make sure the directory exists so the build doesn't blow up.
RUN mkdir -p /app/public

# Next.js honours NEXT_TELEMETRY_DISABLED to skip anonymous telemetry.
ENV NEXT_TELEMETRY_DISABLED=1
ENV NODE_ENV=production

# Build-time-only placeholders. Next 15.5's page-data collection eagerly
# imports every route module, which triggers our env.ts Zod parse. The
# real values arrive at runtime via docker compose's env_file — these
# just satisfy validation during `next build` so it can complete.
# SESSION_SECRET needs ≥32 chars; DATABASE_URL needs a real-looking
# postgres URL.
ENV SESSION_SECRET=build_time_placeholder_ignored_at_runtime_32ch
ENV DATABASE_URL=postgres://placeholder:placeholder@placeholder:5432/placeholder

# Client-side feature flag. NEXT_PUBLIC_* is inlined into the browser bundle
# at build time, so it must be present here (env_file at runtime is too late).
# Default false so an ordinary build keeps the safe preview-first playback;
# pass `--build-arg NEXT_PUBLIC_TANDEM_SINGLE_SOURCE=true` to activate the
# seamless single-source path.
ARG NEXT_PUBLIC_TANDEM_SINGLE_SOURCE=false
ENV NEXT_PUBLIC_TANDEM_SINGLE_SOURCE=$NEXT_PUBLIC_TANDEM_SINGLE_SOURCE

RUN echo "[flag] NEXT_PUBLIC_TANDEM_SINGLE_SOURCE=$NEXT_PUBLIC_TANDEM_SINGLE_SOURCE" && npm run build

# Trim to only what runtime needs. We keep node_modules (contains tsx for the
# socket process). If tsx ever moves to `dependencies`, this can switch to
# `npm ci --omit=dev` for a ~30% smaller image.

# ---- 2. runtime --------------------------------------------------------------
FROM node:20-alpine AS runner

# `yt-dlp` + the `bgutil-ytdlp-pot-provider` plugin — installed via pip so
# yt-dlp auto-discovers the plugin in Python's site-packages. Alpine's apk
# yt-dlp is weeks behind upstream; pip gives us the latest with a single
# `docker build`. Rebuild the image whenever YouTube changes its anti-bot
# again and yt-dlp ships a fix.
#
# `--break-system-packages` is required on Alpine 3.20+ (PEP 668). Safe
# here because this is an isolated container image, not a shared system.
# `ffmpeg` is used by the radio broadcaster to transmux YouTube HLS live
# streams into a continuous MP3 the browser <audio> element can eat. One
# ffmpeg process per station, shared across all listeners.
#
# Python packages are PINNED. `pip install yt-dlp` with no version means the
# image you tested and the image you deploy next week can contain different
# code from a third-party registry, with no review step in between — that's a
# supply-chain hole as well as a reproducibility one. Bump these deliberately
# (yt-dlp does need regular bumps when YouTube changes its anti-bot) and
# rebuild, rather than letting `docker build` pick a version at random.
ARG YT_DLP_VERSION=2026.08.19
ARG BGUTIL_POT_VERSION=2.0.0

# `deno` is required by yt-dlp for YouTube extraction: as of the 2026.08.19
# release YouTube ships an anti-bot signature (`n`-parameter cipher) that must
# be run through a real JS runtime, and yt-dlp only enables `deno` by default.
# Without it every YouTube resolve either fails outright or returns a URL that
# 403s at fetch time ("resolved but unreachable").
RUN apk add --no-cache libc6-compat tini python3 py3-pip ca-certificates ffmpeg deno curl \
  && pip3 install --break-system-packages --no-cache-dir \
       "yt-dlp==${YT_DLP_VERSION}" \
       "bgutil-ytdlp-pot-provider==${BGUTIL_POT_VERSION}" \
  && yt-dlp --version \
  && deno --version | head -1 \
  && ffmpeg -version | head -1 \
  && curl --version | head -1 \
  && addgroup -S tandem -g 1001 \
  && adduser  -S tandem -G tandem -u 1001

WORKDIR /app
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV SOCKET_PORT=3001

# Bring in built output + full node_modules (tsx needed by socket process).
COPY --from=builder --chown=tandem:tandem /app/package.json    ./package.json
COPY --from=builder --chown=tandem:tandem /app/package-lock.json ./package-lock.json
COPY --from=builder --chown=tandem:tandem /app/node_modules   ./node_modules
COPY --from=builder --chown=tandem:tandem /app/.next          ./.next
COPY --from=builder --chown=tandem:tandem /app/public         ./public
COPY --from=builder --chown=tandem:tandem /app/next.config.ts ./next.config.ts
COPY --from=builder --chown=tandem:tandem /app/tsconfig.json  ./tsconfig.json
COPY --from=builder --chown=tandem:tandem /app/drizzle        ./drizzle
COPY --from=builder --chown=tandem:tandem /app/drizzle.config.ts ./drizzle.config.ts
COPY --from=builder --chown=tandem:tandem /app/scripts        ./scripts
COPY --from=builder --chown=tandem:tandem /app/lib            ./lib

USER tandem

EXPOSE 3000 3001

# tini reaps zombies and forwards signals so `docker stop` is clean.
ENTRYPOINT ["/sbin/tini", "--"]

# Default command → the Next web app. The socket service overrides this in
# docker-compose to run `npm run start:socket` on the same image.
CMD ["npm", "run", "start"]
