# SQL editor (editor/server.py): standard library only, no packages to install.
FROM python:3.13-alpine
# Alpine security updates.
# Raise this date to install the newest security updates: Docker caches the step below until its text or this value changes.
ARG SECURITY_UPDATES=2026-12-31
RUN echo "security updates of $SECURITY_UPDATES" && apk upgrade --no-cache
# The editor needs no packages: drop pip and the bundled wheels (setuptools, urllib3 …), whose
# vulnerabilities would otherwise be in the image.
RUN python -m pip uninstall -y pip setuptools wheel 2>/dev/null; \
    rm -rf /usr/local/lib/python3*/ensurepip /usr/local/lib/python3*/site-packages/pip* \
           /usr/local/lib/python3*/site-packages/setuptools* /usr/local/lib/python3*/site-packages/wheel* \
           /usr/local/bin/pip*
WORKDIR /app
COPY server.py databases.py apis.py connections.py grants.py reports.py components.py demo.py legal.py status.py usage.py components.json index.html app.js icons.js home.js insight.js charts.js analysis.js reports.js dashboards.json catalog.js settings.js sources.js schedules.js filereader.js upload.js samples.js database.js api.js grants.js search.js tour.js highlight.js completion.js style.css lakehouse-logo.svg lakehouse-logo-stacked.svg lakehouse-icon.svg ./
COPY brand/ ./brand/
COPY samples/ ./samples/
RUN python -B components.py
USER 65534
EXPOSE 8080
CMD ["python", "-u", "/app/server.py"]
