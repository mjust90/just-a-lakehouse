# Changes

## Unreleased

First version as a project of its own.

- The workspace, its loaders and the guide run locally: `make up` or `make core`, then <http://localhost:8080>.
- `make workspace DEMO=on` opens the demo without a login.
- Keycloak keeps its data in PostgreSQL, also locally.
- Legal notice and privacy notice come from the operator (`LEGAL_FILE`, `LEGAL_CONTACT`), sign-in through another OpenID provider and
  an owner account are configuration (`scripts/keycloak_config.py`).
- Superset no longer loads its tracking pixel, dbt no longer sends usage statistics, OPA no longer asks GitHub for new versions.
- `make check` runs everything that needs no cluster.
- `make up` starts a stopped cluster again and refuses one that belongs to another folder.
- `make up` checks the free disk space inside Docker first.
- `make lean` runs the workspace with the demo data in about 6 GB: no Superset, no image caches. The workspace only shows Superset when it is installed.
- The cluster no longer keeps compressed copies of its images, about 2 GB less.
