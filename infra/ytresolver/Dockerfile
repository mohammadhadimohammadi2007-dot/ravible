# ---------------------------------------------------------------------------
# YouTube resolver sidecar.
#
# Wraps lavalink's youtube-source and returns the direct CDN URL over HTTP so
# `/api/tracks/stream` can proxy the bytes. Exists because yt-dlp is refused
# ("Sign in to confirm you're not a bot") from this host's Iranian IP while
# youtube-source's client rotation still gets through.
#
# Build:  docker compose -f docker-compose.prod.yml build ytresolver
# ---------------------------------------------------------------------------
FROM gradle:8.10-jdk17 AS build
WORKDIR /src
COPY settings.gradle.kts build.gradle.kts ./
COPY src ./src
# `--no-daemon` keeps the build from leaving a Gradle daemon behind in the
# layer; the fat jar lands in build/libs/ytresolver.jar.
RUN gradle --no-daemon jar \
 && cp build/libs/*.jar /ytresolver.jar

FROM eclipse-temurin:17-jre-alpine
RUN addgroup -S app && adduser -S -G app app
COPY --from=build /ytresolver.jar /app/ytresolver.jar
USER app
ENV PORT=4417
EXPOSE 4417
HEALTHCHECK --interval=30s --timeout=4s --start-period=20s --retries=3 \
  CMD wget -qO- http://127.0.0.1:4417/healthz || exit 1
ENTRYPOINT ["java", "-Xmx256m", "-jar", "/app/ytresolver.jar"]
