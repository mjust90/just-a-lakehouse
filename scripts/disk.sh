#!/usr/bin/env bash
# Is there enough free disk space inside Docker? When it runs out, Kubernetes evicts every pod (DiskPressure), long after the start.
# On a Mac or Windows Docker has a virtual disk with a limit of its own, so the free space of the computer says nothing.
set -euo pipefail
need=15                                                     # GB for a new cluster: images, caches, demo data
[[ "${LEAN:-}" == on ]] && need=8
k3d cluster list lakehouse >/dev/null 2>&1 && need=4        # images are there already
free=$(docker run --rm --entrypoint df registry:2 -Pk / | awk 'NR == 2 {print int($4 / 1000000)}')   # an image the registries need anyway
if [[ "$free" -lt "$need" ]]; then
  echo "✗ Docker has $free GB of free disk space, $need GB are needed. Raise the disk limit of Docker, use \`make lean\`, or continue with SKIP_DISK_CHECK=1." >&2
  [[ -n "${SKIP_DISK_CHECK:-}" ]]
fi
