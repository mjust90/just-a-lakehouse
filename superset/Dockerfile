# Superset with the Trino driver, Authlib (Keycloak OIDC) and psycopg2 baked in,
# so pods start without installing packages at runtime.
#
# apache/superset:6.1.0 is the latest release, but its OS and Python packages have
# known HIGH/CRITICAL vulnerabilities with fixes available,
# so the image is patched here: Debian security updates plus minimum versions
# for the affected Python packages. pillow, dnspython and pyarrow stay behind (their fixes need Python 3.11). Re-check when moving to a newer Superset release.
FROM apache/superset:6.1.0
USER root
# Raise this date to install the newest security updates: Docker caches the step below until its text or this value changes.
# Raise the tag SUPERSET_IMAGE in the Makefile with it, otherwise a running cluster keeps the old image.
ARG SECURITY_UPDATES=2026-12-31
RUN echo "security updates of $SECURITY_UPDATES" && apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get -y upgrade \
 && apt-get clean && rm -rf /var/lib/apt/lists/*
RUN uv pip install --python /app/.venv/bin/python --no-cache \
      "trino[sqlalchemy]==0.340.0" "authlib==1.9.11" "psycopg2-binary==2.9.10" \
 && uv pip install --python /app/.venv/bin/python --no-cache --upgrade \
      "mako>=1.3.12" "pyjwt>=2.14.0" "brotli>=1.2.1" "certifi>=2026.10.18" \
      "cryptography>=50.0.0" "msgpack>=1.2.3" "pillow" "dnspython" \
      "pyopenssl>=26.0.0" "pyarrow>=23.0.1" "pyasn1>=0.6.5" "urllib3>=2.8.0" "setuptools" \
 && /usr/local/bin/pip install --no-cache-dir --upgrade "uv>=0.13.4" "setuptools>=80.10" \
 && /usr/local/bin/python3 -m pip uninstall -y pip
USER superset
