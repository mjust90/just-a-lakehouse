"""Superset: Keycloak login (OIDC), Postgres metadata, Trino with user impersonation."""
import os

from flask_appbuilder.security.manager import AUTH_OAUTH

SECRET_KEY = os.environ["SUPERSET_SECRET_KEY"]
SQLALCHEMY_DATABASE_URI = (
    f"postgresql+psycopg2://superset:{os.environ['SUPERSET_DB_PASSWORD']}@postgres:5432/superset"
)

# Single pod, no Redis/Celery: simple in-process caches are enough locally.
CACHE_CONFIG = {"CACHE_TYPE": "SimpleCache"}
# No cache for query results: Superset's cache key does not contain the person, so one account could see rows loaded by
# another. A cache per person would still show old rows after access is revoked. Trino answers every time instead.
DATA_CACHE_CONFIG = {"CACHE_TYPE": "NullCache"}
FILTER_STATE_CACHE_CONFIG = {"CACHE_TYPE": "SimpleCache"}
EXPLORE_FORM_DATA_CACHE_CONFIG = {"CACHE_TYPE": "SimpleCache"}
RATELIMIT_STORAGE_URI = "memory://"
WTF_CSRF_ENABLED = True
TALISMAN_ENABLED = False
# Images only from Superset itself: its pages contain a tracking pixel (scarf.sh), which must not report who uses this installation.
OVERRIDE_HTTP_HEADERS = {"Content-Security-Policy": "img-src 'self' data: blob:"}
# No upload of data files, also not for a preview: files are imported in the workspace. Keeps files of users away from pyarrow, whose fix for
# CVE-2026-111497 needs Python 3.11 (this Superset image has 3.10).
ALLOWED_EXTENSIONS = set()
ENABLE_PROXY_FIX = True
# Public URLs: defaults are the local k3d ones, environment variables override them.
SUPERSET_PUBLIC_URL = os.environ.get("SUPERSET_PUBLIC_URL", "http://superset.localhost:8080")
KEYCLOAK_PUBLIC_URL = os.environ.get("KEYCLOAK_PUBLIC_URL", "http://keycloak.localhost:8080")
PREFERRED_URL_SCHEME = SUPERSET_PUBLIC_URL.split("://")[0]

# --- Login via Keycloak -------------------------------------------------------
# Browser goes to the public issuer; server-to-server calls use the in-cluster URL.
KC_PUBLIC = f"{KEYCLOAK_PUBLIC_URL}/realms/lakehouse/protocol/openid-connect"
KC_INTERNAL_BASE = "http://keycloak:8080/realms/lakehouse/protocol/"  # FAB appends openid-connect/userinfo
KC_INTERNAL = KC_INTERNAL_BASE + "openid-connect"

AUTH_TYPE = AUTH_OAUTH
OAUTH_PROVIDERS = [{
    "name": "keycloak",
    "icon": "fa-key",
    "token_key": "access_token",
    "remote_app": {
        "client_id": "superset",
        "client_secret": os.environ["SUPERSET_CLIENT_SECRET"],
        "api_base_url": KC_INTERNAL_BASE,
        "authorize_url": f"{KC_PUBLIC}/auth",
        "access_token_url": f"{KC_INTERNAL}/token",
        "jwks_uri": f"{KC_INTERNAL}/certs",
        "client_kwargs": {"scope": "openid profile email", "code_challenge_method": "S256"},
    },
}]
AUTH_USER_REGISTRATION = True
AUTH_USER_REGISTRATION_ROLE = "Gamma"
AUTH_ROLES_SYNC_AT_LOGIN = True
# Superset roles only control the UI. Data access is decided by Trino/Lakekeeper
# for the impersonated user; users build charts, dashboards and SQL Lab queries (Alpha + SQL Lab).
AUTH_ROLES_MAPPING = {
    "lakehouse-admins": ["Admin"],
    "lakehouse-users": ["Alpha", "sql_lab"],
}
LOGOUT_REDIRECT_URL = f"{KC_PUBLIC}/logout?client_id=superset&post_logout_redirect_uri={SUPERSET_PUBLIC_URL}/"

FEATURE_FLAGS = {"DASHBOARD_RBAC": True}
SQLLAB_CTAS_NO_LIMIT = True
