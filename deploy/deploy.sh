#!/usr/bin/env bash
# Brings this server to one commit of origin/master. Runs ON the server.
#
#   deploy/deploy.sh <full commit sha>
#
# GitHub Actions calls it over SSH with a key that can run nothing else
# (docs/DEPLOYMENT.md), so the sha arrives in SSH_ORIGINAL_COMMAND. The
# repository is public and so are its Actions logs: never print .env, container
# logs or resolved compose config from here.
set -euo pipefail

SYNC_WAIT_SECONDS=${SYNC_WAIT_SECONDS:-2700}
HEALTH_WAIT_SECONDS=${HEALTH_WAIT_SECONDS:-240}
POLL_SECONDS=${POLL_SECONDS:-10}

die() {
  echo "ERROR: $*" >&2
  exit 1
}

compose() {
  # stdin closed: `exec` and `run` would otherwise swallow the caller's.
  "${DOCKER[@]}" compose -f docker-compose.yml -f docker-compose.prod.yml "$@" </dev/null
}

# A run counts only if it began after the elt container did. An older one still
# marked `running` was killed along with a previous container.
sync_is_running() {
  local container started count
  container=$(compose ps -q elt) || die "could not look up the elt container"
  [ -n "$container" ] || return 1
  started=$("${DOCKER[@]}" inspect -f '{{.State.StartedAt}}' "$container") || die "could not inspect elt"
  # shellcheck disable=SC2016 # expanded inside the db container
  count=$(compose exec -T -e SINCE="$started" db sh -c \
    'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "select count(*) from etl_run where status = '"'running'"' and started_at > '"'\$SINCE'"'"') \
    || die "could not ask the database whether a sync is running"
  [ "$count" != 0 ]
}

wait_for_sync() {
  local waited=0
  while sync_is_running; do
    [ "$waited" -lt "$SYNC_WAIT_SECONDS" ] \
      || die "a data sync is still running and this update would kill it. Nothing was changed; re-run this job later."
    [ "$waited" -gt 0 ] || echo "A data sync is running. Waiting for it to finish."
    sleep "$POLL_SECONDS"
    waited=$((waited + POLL_SECONDS))
  done
}

wait_until_healthy() {
  local service=$1 waited=0 status
  while :; do
    status=$("${DOCKER[@]}" inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' \
      "$(compose ps -q "$service")" 2>/dev/null || echo missing)
    case $status in healthy | running) break ;; esac
    [ "$waited" -lt "$HEALTH_WAIT_SECONDS" ] || die "$service is '$status'. Look at its logs on the server."
    sleep "$POLL_SECONDS"
    waited=$((waited + POLL_SECONDS))
  done
  echo "$service is $status"
}

# A function, so bash has read all of it before git replaces this very file.
main() {
  local target=${SSH_ORIGINAL_COMMAND:-${1:-}} last service
  local services=(api mcp ui)
  [[ $target =~ ^[0-9a-f]{40}$ ]] || die "expected a full commit sha"
  cd "$(dirname "${BASH_SOURCE[0]}")/.."

  DOCKER=(docker)
  if ! docker info >/dev/null 2>&1; then
    DOCKER=(sudo -n docker)
    "${DOCKER[@]}" info >/dev/null 2>&1 || die "this user cannot run docker (docs/DEPLOYMENT.md, step 1)"
  fi

  git fetch --quiet origin master
  git merge-base --is-ancestor "$target" origin/master 2>/dev/null || die "$target is not on origin/master"
  # Re-running an old job must not take the server back in time.
  if git merge-base --is-ancestor "$target" HEAD; then target=$(git rev-parse HEAD); fi

  # Recreating elt kills a sync, so leave it alone unless its code changed.
  # Compared with the last deploy that FINISHED, not with HEAD: a failed one
  # has already moved HEAD.
  last=$(cat .git/deployed-commit 2>/dev/null || true)
  if [ -z "$last" ] || ! git diff --quiet "$last" "$target" -- \
    elt packages/dxb-core docker-compose.yml docker-compose.prod.yml; then
    services+=(elt)
    wait_for_sync
  fi

  # Fast-forward only: stops, rather than discards, if someone edited a file here.
  git merge --quiet --ff-only "$target" || die "the server's checkout has changes of its own; see 'git status' there"
  echo "Deploying $(git log -1 --format='%h %s')"

  # `migrate` has an image of its own, and `up` would run a stale one.
  compose build --quiet migrate "${services[@]}"
  # Before anything is replaced: if this fails, the old version keeps serving.
  compose run --rm -T migrate || die "the database migration failed; the previous version is still running"
  # Never --remove-orphans: it would delete Portainer, which shares this project.
  compose up -d --no-build "${services[@]}"
  for service in "${services[@]}"; do wait_until_healthy "$service"; done

  # Its nginx looks container addresses up once, and they may have just changed.
  if [ -n "$(compose --profile deploy ps -q --status running nginx-proxy-manager)" ]; then
    compose --profile deploy exec -T nginx-proxy-manager nginx -s reload
  fi

  git rev-parse HEAD >.git/deployed-commit
  # Every build leaves the previous image behind without a name. Removes only
  # such nameless, unused images; nothing tagged and no volumes.
  "${DOCKER[@]}" image prune -f >/dev/null
  echo "Done"
}

main "$@"
