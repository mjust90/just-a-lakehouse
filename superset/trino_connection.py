"""Creates or updates Superset's connection to Trino. Runs in the init container on every start.

The definition is the one of the demo bundle (rail/superset/databases/Lakehouse_Trino.yaml, same uuid), so datasets
and dashboards imported later use this connection. The password comes from the environment and is stored encrypted.
Changes made to this connection in Superset are overwritten; further connections stay as they are. Trino does not
have to run yet: nothing is queried here.
"""
import json
import os
from pathlib import Path

import yaml
from sqlalchemy.engine import make_url
from superset.app import create_app

FILE = Path(os.environ.get("TRINO_CONNECTION", Path(__file__).resolve().parent / "Lakehouse_Trino.yaml"))
FIELDS = ("database_name", "cache_timeout", "expose_in_sqllab", "allow_run_async", "allow_ctas", "allow_cvas",
          "allow_dml", "allow_file_upload", "impersonate_user")

with create_app().app_context():
    from superset import db
    from superset.models.core import Database

    config = yaml.safe_load(FILE.read_text())
    find = db.session.query(Database).filter_by
    database = find(uuid=config["uuid"]).one_or_none() or find(database_name=config["database_name"]).one_or_none()
    created = database is None
    if created:
        database = Database()
    database.uuid = config["uuid"]
    for field in FIELDS:
        setattr(database, field, config[field])
    database.extra = json.dumps(config["extra"])
    database.set_sqlalchemy_uri(
        make_url(config["sqlalchemy_uri"]).set(password=os.environ["TRINO_SUPERSET_PASSWORD"])
        .render_as_string(hide_password=False))
    if created:
        db.session.add(database)
    db.session.commit()
    print(f"Connection {database.database_name}: {'created' if created else 'updated'}, {database.sqlalchemy_uri}")
