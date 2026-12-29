"""Imports the dashboard "Bahn und Wetter" (rail/superset). Runs in the init container on every start, after trino_connection.py.

The files win: dashboard, charts and dataset are overwritten, other ones in Superset stay as they are. `superset import-dashboards`
would leave existing charts unchanged. The connection to Trino is not part of it, and Trino does not have to run yet.
"""
import os
from pathlib import Path

import yaml
from superset.app import create_app

FOLDER = Path(os.environ.get("DASHBOARD_FILES", "/app/dashboard"))   # flat: a ConfigMap has no folders
KINDS = {"slice_name": "charts", "table_name": "datasets", "dashboard_title": "dashboards"}

with create_app().app_context():
    from superset import security_manager
    from superset.commands.importers.v1.assets import ImportAssetsCommand
    from superset.utils.core import override_user

    contents = {"metadata.yaml": 'version: 1.0.0\ntype: assets\ntimestamp: "2026-01-01T00:00:00+00:00"\n'}
    for file in sorted(FOLDER.glob("*.yaml")):
        text = file.read_text()
        contents[f"{next(kind for key, kind in KINDS.items() if key in yaml.safe_load(text))}/{file.name}"] = text
    with override_user(security_manager.find_user("superset-importer")):
        ImportAssetsCommand(contents, sparse=True).run()   # sparse: the connection exists already
    print(f"Dashboard: {len(contents) - 1} files imported")
