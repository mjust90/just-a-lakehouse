# Contributing

Issues and pull requests are welcome, in English or German. For anything larger than a fix, please open an issue first.

1. `make core` starts the lakehouse without Superset and demo data, `make up` everything.
2. `make check` runs without a cluster (also in CI), `make test` checks sign-in and permissions on the running stack.
3. Change one thing per pull request and say how you tested it. Look at changes to the interface as `admin` **and** as `user`.

How it is built: [architecture](docs/dev/architecture.md), [workspace](docs/dev/workspace.md), [sources](docs/dev/sources.md).

Never commit credentials, personal data or data without a licence that allows it.

By contributing you agree that your contribution is licensed under the Apache License 2.0.
