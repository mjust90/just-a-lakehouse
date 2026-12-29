"""Registry of the components this lakehouse is made of: components.json.

One entry is one component. The navigation, the settings page and features that need a component (Superset) only use
this list, so exchanging a technology means changing its entry. An entry describes the link and the name; it does not
install anything and does not change which engine runs the queries.

  id        required  lower case, unique; also the name of its icon in icons.js (otherwise a neutral one).
                      Two ids have a function: `superset` switches on its features, `docs` stands last in the navigation
  name      required  name of the product, shown as it is
  purpose   required  what it does here, shown as tooltip and on the settings page
  group     optional  heading on the settings page, one of GROUPS. Without it the component is not listed there
                      (the docs, which stand in the navigation)
  host      optional  first part of the address, put into COMPONENTS_URL. Without it there is no link, the component is
                      only listed on the settings page
  path      optional  path of its start page, default /
  groups    optional  Keycloak groups that get the link, default everybody. All others see the component on the
                      settings page without a link. The component checks the rights itself
  icon      optional  name of another icon in icons.js instead of the one named like the id

Check a file: python components.py (runs when the image is built)
"""

import json
import re
from pathlib import Path

FILE = Path(__file__).resolve().parent / "components.json"
REQUIRED, OPTIONAL = {"id", "name", "purpose"}, {"group", "host", "path", "groups", "icon"}
GROUPS = ("Daten speichern", "Abfragen und auswerten", "Zugriff regeln")   # by task, in the order of the settings page (settings.js)


def load(text, address="", exceptions=None):
    """Checked entries with their `url`. address: e.g. https://{host}.example.org; exceptions: {id: whole address, or null: not installed}"""
    entries = json.loads(text)
    if not isinstance(entries, list):
        raise ValueError("components.json: a list is expected")
    for i, entry in enumerate(entries):
        where = f"components.json, entry {i + 1}"
        if not isinstance(entry, dict) or not REQUIRED <= set(entry) <= REQUIRED | OPTIONAL:
            raise ValueError(f"{where}: needs {sorted(REQUIRED)}, may have {sorted(OPTIONAL)}")
        if not all(isinstance(entry[k], str) and entry[k].strip() for k in REQUIRED) or not re.fullmatch(r"[a-z][a-z0-9-]*", entry["id"]):
            raise ValueError(f"{where}: invalid id, name or purpose")
        if entry.get("group", GROUPS[0]) not in GROUPS:
            raise ValueError(f"{where}: group is one of {GROUPS}")
        if "host" in entry and not (isinstance(entry["host"], str) and re.fullmatch(r"[a-z0-9]([a-z0-9-]*[a-z0-9])?", entry["host"])):
            raise ValueError(f"{where}: host is one name, no address")
        if "path" in entry and not ("host" in entry and isinstance(entry["path"], str) and re.fullmatch(r"/[A-Za-z0-9._~/-]*", entry["path"]) and not entry["path"].startswith("//")):
            raise ValueError(f"{where}: path starts with / and needs a host")
        if not (isinstance(entry.get("icon", "x"), str) and re.fullmatch(r"[a-zA-Z]+", entry.get("icon", "x"))):
            raise ValueError(f"{where}: icon is a name in icons.js")
        groups = entry.get("groups", ["-"])
        if not isinstance(groups, list) or not groups or not all(isinstance(g, str) and g for g in groups):
            raise ValueError(f"{where}: groups is a list of names")
    if len({entry["id"] for entry in entries}) != len(entries):
        raise ValueError("components.json: ids must be unique")
    exceptions = exceptions or {}
    return [{**entry, "url": exceptions.get(entry["id"]) or (address.replace("{host}", entry["host"]) + entry.get("path", "") if address and "host" in entry else None)}
            for entry in entries if exceptions.get(entry["id"], "") is not None]


def shown(entry, open_):
    """One entry for the browser, with a link only for those who can get in."""
    return {**{k: entry[k] for k in ("id", "name", "purpose")}, "group": entry.get("group"), "icon": entry.get("icon", entry["id"]),
            "url": entry["url"] if open_ else None}


def visible(entries, groups):
    return [shown(entry, "groups" not in entry or bool(set(entry["groups"]) & set(groups))) for entry in entries]


if __name__ == "__main__":
    print(f"components.json: {len(load(FILE.read_text()))} components")
