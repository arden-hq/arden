#!/usr/bin/bash
set -eu
cd /home/agent
unset SHELL
export TZ=UTC
exec /usr/local/bin/arden-node /opt/arden/benchmarks/adapters/gaia2.mjs >> /tmp/entrypoint.log 2>&1
