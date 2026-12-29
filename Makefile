SHELL := /bin/bash
.DEFAULT_GOAL := help
.NOTPARALLEL:
export KUBECONFIG := $(CURDIR)/.kube/config
NS := lakehouse
K := kubectl -n $(NS)
HELM := helm --namespace $(NS)

LAKEKEEPER_CHART := 0.15.0
TRINO_CHART := 1.45.0
SUPERSET_IMAGE := localhost:5050/lakehouse-superset:6.1.0-2
SUPERSET_IMAGE_IN_CLUSTER := k3d-lakehouse-registry:5000/lakehouse-superset:6.1.0-2
REGISTRY := localhost:5050
REGISTRY_IN_CLUSTER := k3d-lakehouse-registry:5000
TRINO_UI := "trino": "https://localhost:8443/ui/"
export TRINO_UI
export LEAN   # on: no image caches (scripts/cluster.sh), set by `make lean`
export DEMO   # DEMO=on opens http://localhost:8080/demo without a login

.PHONY: help prerequisites up lean cluster secrets sources platform core bi superset-image workspace check rail test duckdb-compare info token sync down clean
help: ## Show targets
	@grep -E '^[a-z-]+:.*## ' Makefile | awk -F':.*## ' '{printf "  make %-14s %s\n", $$1, $$2}'

prerequisites: ## Check local tools and Docker resources
	@missing=0; for t in docker k3d kubectl helm openssl python3 uv zip; do \
	  command -v $$t >/dev/null || { echo "✗ $$t missing" >&2; missing=1; }; done; \
	mem=$$(docker info --format '{{.MemTotal}}'); \
	[ "$$mem" -ge 6000000000 ] || echo "⚠ Docker VM has $$((mem / 1048576)) MiB RAM; 6-8 GiB recommended for make up (4 GiB is enough for make core)." >&2; \
	[ $$missing = 0 ] && ./scripts/disk.sh

up: prerequisites cluster secrets platform workspace bi rail test info ## Everything: cluster, platform, workspace, Superset, demo data, tests

core: prerequisites cluster secrets platform workspace test info ## Core with workspace and sign-in, without Superset and demo data

lean: LEAN := on
lean: prerequisites cluster secrets platform workspace rail test info ## For little disk space: workspace and demo data, without Superset and image caches

cluster: ## k3d cluster + registry caches
	./scripts/cluster.sh

secrets: ## Generate local credentials/TLS (once) and sync Kubernetes Secrets
	./scripts/secrets.sh

sources: ## Connected sources: sources.json -> Trino catalogs and access rules
	./scripts/sources.py

platform: sources ## Postgres, object store, Keycloak, OpenFGA, Lakekeeper (+OPA), Trino
	$(K) kustomize --load-restrictor LoadRestrictionsNone deploy/base | $(K) apply -f -   # theme uses editor/brand
	$(K) rollout status statefulset/postgres --timeout=300s
	$(K) rollout status statefulset/objectstore --timeout=300s
	$(K) wait --for=condition=complete job/objectstore-bucket --timeout=300s
	$(K) delete job demo-sources --ignore-not-found
	$(K) apply -f deploy/extra/demo-sources.yaml
	$(K) wait --for=condition=complete job/demo-sources --timeout=300s || { $(K) logs job/demo-sources; exit 1; }
	$(K) rollout status deployment/openfga --timeout=300s
	$(K) rollout status deployment/keycloak --timeout=600s
	$(HELM) upgrade --install lakekeeper lakekeeper --repo https://lakekeeper.github.io/lakekeeper-charts/ \
	  --version $(LAKEKEEPER_CHART) -f deploy/values/lakekeeper.yaml \
	  -f deploy/values/sources-lakekeeper.yaml --wait --timeout 10m
	$(K) create configmap lakekeeper-bootstrap --from-file=scripts/lakekeeper_bootstrap.py \
	  --from-file=scripts/lakekeeper_role_sync.py --from-file=sources.json \
	  --dry-run=client -o yaml | $(K) apply -f -
	$(K) delete job lakekeeper-bootstrap --ignore-not-found
	$(K) apply -f deploy/extra/lakekeeper-bootstrap.yaml
	$(K) wait --for=condition=complete job/lakekeeper-bootstrap --timeout=300s || { $(K) logs job/lakekeeper-bootstrap; exit 1; }
	$(K) logs job/lakekeeper-bootstrap | tail -3
	$(K) apply -f deploy/extra/lakekeeper-role-sync.yaml
	$(K) create configmap source-agent --from-file=scripts/source_agent.py --from-file=scripts/helper.py --from-file=editor/connections.py \
	  --dry-run=client -o yaml | $(K) apply -f -
	$(HELM) upgrade --install trino trino --repo https://trinodb.github.io/charts \
	  --version $(TRINO_CHART) -f deploy/values/trino.yaml \
	  -f deploy/values/sources-trino.yaml --wait --timeout 10m
	$(K) apply -f deploy/extra/trino-external.yaml

workspace: secrets ## Workspace on http://localhost:8080 with its loaders and the guide (DEMO=on: public demo)
	docker build -t $(REGISTRY)/lakehouse-editor:local editor
	docker push $(REGISTRY)/lakehouse-editor:local
	docker build -t $(REGISTRY)/lakehouse-docs:local docs
	docker push $(REGISTRY)/lakehouse-docs:local
	$(K) create configmap keycloak-config --from-file=scripts/keycloak_config.py --dry-run=client -o yaml | $(K) apply -f -
	$(K) delete job keycloak-config --ignore-not-found
	$(K) apply -f deploy/workspace/keycloak-config.yaml
	$(K) wait --for=condition=complete job/keycloak-config --timeout=180s || { $(K) logs job/keycloak-config; exit 1; }
	# nothing loads the demo data on a schedule here (deploy/optional/demo-data.yaml), so the workspace does not offer one
	python3 -c 'import json; print(json.dumps([{k: v for k, v in s.items() if k != "schedule"} for s in json.load(open("sources.json"))]))' \
	  | $(K) create configmap sources --from-file=sources.json=/dev/stdin --dry-run=client -o yaml | $(K) apply -f -
	for name in api table; do \
	  $(K) create configmap $$name-loader --from-file=scripts/$${name}_loader.py --from-file=scripts/helper.py --from-file=editor/connections.py \
	    --dry-run=client -o yaml | $(K) apply -f - || exit 1; done
	# Superset is optional: the workspace only names it when it is there (`make bi` adds it)
	superset='"superset": null, '; ! $(K) get deployment superset >/dev/null 2>&1 || superset=; \
	sed -e 's#EDITOR_IMAGE#$(REGISTRY_IN_CLUSTER)/lakehouse-editor:local#' -e "s#'COMPONENT_URLS'#'{$$superset$$TRINO_UI}'#" deploy/workspace/editor.yaml | $(K) apply -f -
	sed -e 's#DOCS_IMAGE#$(REGISTRY_IN_CLUSTER)/lakehouse-docs:local#' deploy/workspace/docs.yaml | $(K) apply -f -
	$(K) apply -f deploy/workspace/api-loader.yaml -f deploy/workspace/table-loader.yaml
	$(K) rollout restart deployment/sql-editor deployment/docs deployment/api-loader deployment/table-loader
	for name in sql-editor docs api-loader table-loader; do $(K) rollout status deployment/$$name --timeout=300s || exit 1; done

superset-image: ## Build Superset image (Trino + OIDC drivers) into the local registry
	docker build -t $(SUPERSET_IMAGE) superset
	docker push $(SUPERSET_IMAGE)

bi: superset-image ## Superset with Keycloak login and Trino (user impersonation)
	$(K) create configmap superset-config --from-file=superset/superset_config.py \
	  --from-file=superset/trino_connection.py --from-file=superset/import_dashboard.py --from-file=rail/superset/databases/Lakehouse_Trino.yaml \
	  --dry-run=client -o yaml | $(K) apply -f -
	$(K) create configmap superset-dashboard --from-file=rail/superset/charts --from-file=rail/superset/dashboards \
	  --from-file=rail/superset/datasets/Lakehouse_Trino --dry-run=client -o yaml | $(K) apply -f -
	sed 's#SUPERSET_IMAGE#$(SUPERSET_IMAGE_IN_CLUSTER)#' superset/superset.yaml | $(K) apply -f -
	$(K) rollout restart deployment/superset
	$(K) rollout status deployment/superset --timeout=600s
	$(K) set env deployment/sql-editor 'COMPONENT_URLS={$(TRINO_UI)}'
	$(K) rollout status deployment/sql-editor --timeout=300s

rail: ## Demo with open data: load rail and weather (4 GB) + dbt (rohdaten/auswertung)
	./rail/run.sh

check: ## Checks without a cluster (also in CI)
	./scripts/check.sh

test: check ## Smoke tests incl. authorization checks
	./scripts/smoke-test.sh

duckdb-compare: ## Compare DuckDB and Trino on local Iceberg snapshots
	bash benchmark/run.sh

info: ## URLs and demo logins
	@./scripts/info.sh

sync: ## Sync Keycloak groups -> Lakekeeper roles now (otherwise every 2 min)
	$(K) delete job lakekeeper-role-sync-manual --ignore-not-found >/dev/null
	$(K) create job lakekeeper-role-sync-manual --from=cronjob/lakekeeper-role-sync >/dev/null
	$(K) wait --for=condition=complete job/lakekeeper-role-sync-manual --timeout=120s || { $(K) logs job/lakekeeper-role-sync-manual; exit 1; }
	@$(K) logs job/lakekeeper-role-sync-manual

token: ## Print a Keycloak access token: make token USER_NAME=user
	@./scripts/token.sh $(or $(USER_NAME),admin)

down: ## Delete the cluster (data is lost; registry caches and .secrets are kept)
	k3d cluster delete lakehouse

clean: down ## Also delete registry caches and local secrets
	# one by one: with `make lean` there are no caches, and k3d deletes nothing if one of several names is missing
	-for name in registry cache-dockerio cache-quay; do \
	  k3d registry delete k3d-lakehouse-$$name; docker volume rm k3d-lakehouse-$$name; done 2>/dev/null
	rm -rf .secrets .kube rail/dbt/target rail/dbt/logs
