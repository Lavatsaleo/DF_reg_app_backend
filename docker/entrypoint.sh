#!/bin/sh
# Applies any pending database migrations, then starts the API.
# Set RUN_MIGRATIONS=false when running more than one API replica, and run migrations once instead:
#   docker run --rm --env-file .env <image> npx prisma migrate deploy
set -e

if [ "${RUN_MIGRATIONS:-true}" = "true" ]; then
  echo "[entrypoint] Applying database migrations (prisma migrate deploy)"
  npx --no-install prisma migrate deploy
fi

# Loads the Basic IT skills test questions. Safe to run on every start (it updates in place), and
# without it the test cannot be opened. Set SEED_QUESTION_BANK=false to skip.
if [ "${SEED_QUESTION_BANK:-true}" = "true" ]; then
  echo "[entrypoint] Loading the Basic IT skills question bank"
  node src/scripts/seedBasicSkillsQuestionBank.js || echo "[entrypoint] WARNING: the question bank could not be loaded; the skills test will not open until it is"
fi

exec "$@"
