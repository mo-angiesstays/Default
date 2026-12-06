#!/bin/sh
# Start command for the STAGING copy only (see render.staging.yaml).
#
# Staging runs on Render's free tier, which has no shell to run the seed from,
# so the first boot has to create its own logins. Production never uses this
# file: it starts from the Dockerfile's CMD, which migrates and serves and
# nothing else.
set -e

# The demo accounts' password. Staging is reachable from the internet and will
# hold real guest names once Hostaway is connected, so it must not come up with
# the password printed in the README.
if [ -z "$SEED_PASSWORD" ]; then
  echo "SEED_PASSWORD is not set. Refusing to start staging with the published demo password."
  exit 1
fi

node node_modules/prisma/build/index.js migrate deploy

# Only ever fills an empty database; on every later boot this is a no-op.
SEED_ONLY_IF_EMPTY=true node prisma/seed.cjs

exec node server.js
