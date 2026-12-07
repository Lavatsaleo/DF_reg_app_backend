#!/bin/sh
# Digital Futures: update one container on this server to the newest image on Docker Hub.
#
# GitHub Actions runs this over SSH after it has pushed a new image. The CI key is locked to this
# script in ~/.ssh/authorized_keys (see DEPLOYMENT.md, "Automatic deployment"), so the key can do
# nothing else on the server. The requested command arrives in SSH_ORIGINAL_COMMAND.
#
#   deploy api     # backend
#   deploy web     # frontend
#
# Run by hand the same way:  ./deploy.sh deploy api
#
# The image tag comes from IMAGE_TAG in .env (test or prod), never from the caller.
set -eu

DEPLOY_DIR="${DEPLOY_DIR:-$(cd "$(dirname "$0")" && pwd)}"
HEALTH_TIMEOUT_SECONDS="${HEALTH_TIMEOUT_SECONDS:-300}"

# Accept only "deploy api" or "deploy web": nothing from the caller reaches a shell.
request="${SSH_ORIGINAL_COMMAND:-$*}"
case "$request" in
  "deploy api") service=api ;;
  "deploy web") service=web ;;
  *)
    echo "Usage: deploy api | deploy web" >&2
    exit 2
    ;;
esac

cd "$DEPLOY_DIR"
[ -f .env ] || { echo "No .env in $DEPLOY_DIR" >&2; exit 1; }

# The backend and frontend pipelines may finish together: deploy one at a time.
exec 9>"$DEPLOY_DIR/.deploy.lock"
if ! flock -w 600 9; then
  echo "Another deployment is still running after 10 minutes." >&2
  exit 1
fi

echo "Pulling the newest $service image..."
docker compose pull --quiet "$service"

# --no-deps: leave the database and storage containers running as they are.
echo "Starting $service..."
docker compose up -d --no-deps "$service"

container="$(docker compose ps -q "$service")"
[ -n "$container" ] || { echo "The $service container did not start." >&2; exit 1; }

# The API applies database migrations as it starts, so give it time to become healthy.
echo "Waiting for $service to report healthy (up to ${HEALTH_TIMEOUT_SECONDS}s)..."
waited=0
while :; do
  status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$container")"
  case "$status" in
    healthy | running) break ;;
    unhealthy | exited | dead)
      echo "$service is $status. Last log lines:" >&2
      docker compose logs --tail 40 "$service" >&2 || true
      exit 1
      ;;
  esac
  if [ "$waited" -ge "$HEALTH_TIMEOUT_SECONDS" ]; then
    echo "$service was not healthy after ${HEALTH_TIMEOUT_SECONDS}s (status: $status). Last log lines:" >&2
    docker compose logs --tail 40 "$service" >&2 || true
    exit 1
  fi
  sleep 5
  waited=$((waited + 5))
done

image="$(docker inspect --format '{{.Config.Image}}' "$container")"
revision="$(docker inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$container" 2>/dev/null || true)"
echo "Deployed $service: $image${revision:+ (commit $revision)}"

# Remove old, unused images so the disk does not fill up.
docker image prune -f >/dev/null 2>&1 || true
