#!/usr/bin/env bash
# Throwaway rehearsal, never merged. The site that was already built, once the certificate of its public name exists.
set -euo pipefail
cd "$(dirname "$0")/../../frontend"
until [ -s /tmp/rehearsal/ready ]; do sleep 0.5; done
export NODE_EXTRA_CA_CERTS=/tmp/rehearsal/cert.pem
exec npm run start -- --port 3001 > /tmp/rehearsal/site.log 2>&1
