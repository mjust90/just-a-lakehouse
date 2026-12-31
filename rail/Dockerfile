# Update of the demo data (update.sh, started by scripts/demo_loader.py). Everything is in the image, nothing is installed at runtime.
FROM python:3.13-slim
# Raise this date to install the newest security updates: Docker caches the step below until its text or this value changes.
ARG SECURITY_UPDATES=2026-12-31
RUN echo "security updates of $SECURITY_UPDATES" && apt-get update && DEBIAN_FRONTEND=noninteractive apt-get -y upgrade && apt-get clean && rm -rf /var/lib/apt/lists/*
RUN pip install --no-cache-dir --disable-pip-version-check \
      duckdb==1.5.4 "pyiceberg[pyarrow,pyiceberg-core]==0.12.0" "psycopg[binary]==3.3.10" dbt-core==1.12.8 dbt-trino==1.12.0 \
 && python -m pip uninstall -y pip
COPY update.sh /rail/
COPY dbt/ /rail/dbt/
COPY load/load.py dbt/seeds/bahn_bahnhoefe.csv /rail/load/
ENV PYTHONDONTWRITEBYTECODE=1 HOME=/tmp
USER 1000
CMD ["/rail/update.sh"]
