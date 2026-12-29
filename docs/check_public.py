#!/usr/bin/env python3
"""The guide (content/) is open to everybody, also to visitors of the demo. Everything about building and running the
platform belongs into dev/, which stays in the repository. Fails if something internal shows up in the guide."""
import pathlib
import re
import sys

INTERNAL = {
    "commands of operators": r"\b(kubectl|helm|ssh|k3[sd]|argo ?cd|docker)\b|\bmake [a-z]",
    "addresses": r"localhost|\b\d{1,3}(\.\d{1,3}){3}\b",
    "repository and files": r"\b(editor|scripts|deploy|superset|keycloak|rail|dev)/|sources\.json|\.ya?ml\b|\.py\b|\bGitHub Actions\b",
    "credentials": r"\b[Ss]ecrets?\b|_PASSWORD\b|_TOKEN\b",
    "parts of the platform": r"\b(Keycloak|OpenFGA|OPA|Traefik|Kubernetes|Lakekeeper|Namespace)\b",
}

root = pathlib.Path(__file__).parent
found = []
for path in sorted((root / "content").rglob("*")):
    if path.suffix in {".md", ".html"} and "brand" not in path.parts:
        for number, line in enumerate(path.read_text().splitlines(), 1):
            text = re.sub(r"https?://github\.com/piebro/\S+", "", line)
            found += [f"{path.relative_to(root)}:{number}: {what}: {m.group(0)}" for what, pattern in INTERNAL.items() for m in re.finditer(pattern, text)]
if found:
    sys.exit("Internal details in the public guide, move them to docs/dev/:\n" + "\n".join(found))
print("public guide: nothing internal")
