# syntax=docker/dockerfile:1.7

FROM python:3.12-slim-bookworm AS release-tools

RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*
WORKDIR /work
CMD ["python", "scripts/validate_release.py"]

FROM python:3.12-slim-bookworm AS test-wheels

COPY ci/python-constraints.txt /pins.txt
RUN python -m pip download --disable-pip-version-check --no-cache-dir --no-deps \
    --only-binary=:all: --dest /wheels -r /pins.txt

FROM node:22-bookworm-slim AS frontend

WORKDIR /build
COPY web/package.json web/package-lock.json ./web/
RUN npm --prefix web ci
COPY VERSION CHANGELOG.md KNOWN_ISSUES.md ./
COPY web ./web
COPY src/autonavlog/nav/data/vor_stations.json ./src/autonavlog/nav/data/vor_stations.json
COPY data/reference/vrep.json ./data/reference/vrep.json
COPY data/reference/rjfm/rjfm-reference.json ./data/reference/rjfm/rjfm-reference.json
RUN npm --prefix web run build


FROM python:3.12-slim-bookworm AS python-base

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PIP_NO_CACHE_DIR=1

WORKDIR /opt/autonavlog

RUN groupadd --system --gid 10001 autonavlog \
    && useradd --system --uid 10001 --gid 10001 \
        --home-dir /var/lib/autonavlog --shell /usr/sbin/nologin autonavlog \
    && mkdir -p /var/lib/autonavlog \
    && chown autonavlog:autonavlog /var/lib/autonavlog

COPY pyproject.toml VERSION README.md ./
COPY src ./src
COPY data ./data
COPY vendor ./vendor
COPY --from=frontend /build/web/dist ./src/autonavlog/web/static

FROM python-base AS test

RUN apt-get update && apt-get install -y --no-install-recommends git \
    && rm -rf /var/lib/apt/lists/*

COPY tests ./tests
COPY firebase/migration-evidence.rules firebase/migration-evidence.indexes.json ./firebase/
COPY firebase.migration-evidence.json ./
COPY docs/evidence/airport-vor-departure.json ./docs/evidence/airport-vor-departure.json
COPY docs/reference/vrep-169-confirmed-source.md ./docs/reference/vrep-169-confirmed-source.md
COPY scripts ./scripts
COPY VERSION CHANGELOG.md KNOWN_ISSUES.md Dockerfile .dockerignore ./
COPY web/package.json web/package-lock.json ./web/
COPY web/public ./web/public
COPY assets/branding ./assets/branding
COPY .github/workflows/test.yml ./.github/workflows/test.yml
COPY .github/workflows/static-production.yml ./.github/workflows/static-production.yml
COPY .github/workflows/release-preflight.yml .github/workflows/publish-github-release.yml ./.github/workflows/

COPY ci ./ci
# python -m build installs its isolated requirements via a separate pip install.
ENV PIP_BUILD_CONSTRAINT=/opt/autonavlog/ci/python-constraints.txt \
    PIP_CONSTRAINT=/opt/autonavlog/ci/python-constraints.txt
RUN --mount=type=bind,from=test-wheels,source=/wheels,target=/wheels \
    chmod 755 scripts/run_ci_checks.sh \
    && PIP_NO_INDEX=1 PIP_FIND_LINKS=/wheels sh ci/install-python.sh test \
    && rm -rf build dist src/autonavlog.egg-info

CMD ["/opt/autonavlog/scripts/run_ci_checks.sh"]


# Batch-only producer for static Weather files; no application endpoint or Project input.
FROM python-base AS weather-feed
RUN python -m pip install vendor/jma_gpv_weather-0.8.0-py3-none-any.whl .
COPY scripts/prepare_msm_feed.py scripts/prepare_wx_feed.py ./scripts/
ENTRYPOINT ["python", "/opt/autonavlog/scripts/prepare_msm_feed.py"]
CMD ["--help"]

FROM python-base AS runtime

RUN chmod -R a=rX /opt/autonavlog
RUN --mount=type=bind,source=ci,target=/opt/autonavlog/ci \
    sh ci/install-python.sh runtime \
    && rm -rf build dist src/autonavlog.egg-info

USER autonavlog

EXPOSE 8000
VOLUME ["/var/lib/autonavlog"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD ["python", "-c", "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/healthz', timeout=3).read()"]

ENTRYPOINT ["autonavlog-web"]
CMD ["--host", "0.0.0.0", "--port", "8000", "--data-root", "/opt/autonavlog/data", "--storage-root", "/var/lib/autonavlog", "--weather", "msm", "--maximum-sessions", "256"]
