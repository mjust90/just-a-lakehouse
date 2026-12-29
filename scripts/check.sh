#!/usr/bin/env bash
# Everything that can be checked without a cluster. Runs in `make test` and in CI.
set -euo pipefail
cd "$(dirname "$0")/.."
export PYTHONDONTWRITEBYTECODE=1
python3 docs/check_public.py
./scripts/sources.py --check
./rail/samples.py --check
python3 editor/components.py
python3 - <<'PY'
import ast, pathlib
files = [p for d in ("editor", "scripts", "rail", "superset", "benchmark", "docs") for p in pathlib.Path(d).rglob("*.py")]
for p in files:
    ast.parse(p.read_text(), str(p))
print(f"python: {len(files)} files parse")
# A file of the workspace has to be in the server's list and in the image, otherwise it is missing at runtime.
server, image = pathlib.Path("editor/server.py").read_text(), pathlib.Path("editor/Dockerfile").read_text()
for p in sorted(pathlib.Path("editor").iterdir()):
    if p.suffix in {".js", ".css", ".py", ".html"}:
        assert p.name in image.split() , f"{p} is not in editor/Dockerfile"
        assert p.suffix == ".py" or f'("{p.name}"' in server, f"{p} is not in FILES of editor/server.py"
print("workspace: every file is in the image and served")
PY
for f in editor/brand/*; do cmp "$f" "docs/content/brand/$(basename "$f")"; done
echo "design: editor/brand and docs/content/brand are the same"
if command -v node >/dev/null; then
  for f in editor/*.js keycloak/theme/*.js; do node --check "$f"; done
  echo "javascript: syntax fine"
fi
