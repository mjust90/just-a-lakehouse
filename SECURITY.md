# Security

**This is a local reference setup, not a hardened installation.** Keycloak runs in development mode over plain HTTP, the CA is
self-signed, there is one node and no backup. Keep it on `localhost`; do not open its ports to a network.

## Report a vulnerability

Please do not open a public issue. Use *Security → Report a vulnerability* in this repository. Describe what is possible, how to
repeat it and which version you used. There is one maintainer and no guaranteed response time.

Only the latest state of `main` gets fixes.

## What is protected how

- Every query runs in Trino as the signed-in person; Open Policy Agent and Lakekeeper decide, not the workspace.
- `scripts/secrets.sh` generates all passwords and keys into `.secrets/` (ignored by Git). The repository contains none.
- Passwords of connected databases and keys of APIs are encrypted in the browser. Only the helper that needs them has the private key.
