# Standalone UI test image — NOT used by the real `ui` service in
# docker-compose.yml (that one only ever builds ui/Dockerfile, the
# production nginx image). This exists solely for
# tests/test_ui_docker.py to build and run in isolation: a container whose
# only job is to run the UI's full test gate and exit with that gate's
# status code.
FROM node:22-alpine
WORKDIR /app
COPY ui/package.json ui/package-lock.json ./
RUN npm ci
COPY ui/ .
# The exact three-command gate CLAUDE.md's required workflow already
# specifies: behavior (vitest), then types (`npm run typecheck`, i.e.
# `tsc -b` — bare `tsc --noEmit` silently checks nothing against this
# repo's solution-style tsconfig.json), then the production build.
CMD ["sh", "-c", "npm run test && npm run typecheck && npm run build"]
