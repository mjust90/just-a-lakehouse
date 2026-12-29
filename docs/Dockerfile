# Guide for users as a static site (content/ only, not dev/): mkdocs builds (--strict: broken links fail the build), nginx serves.
FROM python:3.13-slim AS build
WORKDIR /docs
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY . .
RUN python3 check_public.py   # the site is open to everybody
RUN mkdocs build --strict --site-dir /site

FROM nginxinc/nginx-unprivileged:1.29-alpine
# Alpine security updates on every build, then back to non-root (101 = nginx, numeric for runAsNonRoot).
USER root
RUN apk upgrade --no-cache
USER 101
COPY --from=build /site /usr/share/nginx/html
EXPOSE 8080
