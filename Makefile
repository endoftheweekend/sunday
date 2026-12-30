VM ?= sunday-vm
REPO_DIR := /srv/sunday/repo
STAGING_DOCS := /srv/sunday/workspace/sunday-staging/docs
SIM_COMPOSE := sim/docker-compose.sim.yml
CLOUD_COMPOSE := docker-compose.yml
SUNDAY_ROOT ?= /srv/sunday
GITHUB_ORG ?=
ORG ?=
SHA ?=
NVM_NODE_BIN := $(HOME)/.nvm/versions/node/v24.15.0/bin
NODE_ENV_PATH := $(if $(wildcard $(NVM_NODE_BIN)/node),$(NVM_NODE_BIN):$$PATH,$$PATH)

include Makefile.auth

.PHONY: help test test-kernel test-sentinel test-deployer \
	vm-up vm-down vm-fresh \
	vm-sync-docs vm-sync-staging-docs vm-sync-kernel vm-sync-sentinel vm-sync-deployer vm-sync-compose \
	vm-deploy-kernel vm-deploy-sentinel vm-deploy-deployer vm-deploy-all \
	vm-set-github-org vm-ps vm-logs \
	cloud-init-dirs cloud-env cloud-up cloud-ps cloud-upgrade cloud-rollback cloud-backup

help: ## Show available targets
	@grep -h -E '^(## |[a-zA-Z0-9_-]+:.*?## )' $(MAKEFILE_LIST) | awk '\
		/^## / { printf "\n%s\n", substr($$0, 4); next } \
		{ split($$0, a, ":.*?## "); printf "  %-20s %s\n", a[1], a[2] }'

## Tests
test: test-kernel test-sentinel test-deployer ## Run all unit tests

test-kernel: ## Build kernel and run kernel unit/integration tests
	PATH="$(NODE_ENV_PATH)" sh -c 'cd kernel && npm run build && node --test dist/features/agent/agent.test.js dist/server.test.js'

test-sentinel: ## Vet and test sentinel
	cd sentinel && go vet ./... && go test ./...

test-deployer: ## Vet and test deployer
	cd deployer && go vet ./... && go test ./...

## Local VM Setup (sunday-vm)
vm-up: ## Build and start sunday-vm (keeps existing volumes)
	docker compose -f $(SIM_COMPOSE) up -d --build

vm-down: ## Stop and remove sunday-vm (keeps existing volumes)
	docker compose -f $(SIM_COMPOSE) down

vm-fresh: ## Wipe sunday-vm volumes and create a totally fresh local VM setup
	docker compose -f $(SIM_COMPOSE) down -v --remove-orphans
	docker compose -f $(SIM_COMPOSE) up -d --build

vm-sync-docs: ## Sync docs/*.md to repo/docs in sunday-vm (without dirtying sunday-staging)
	COPYFILE_DISABLE=1 tar -cf - docs | docker exec -i $(VM) tar --no-same-owner -xf - -C $(REPO_DIR)

vm-sync-staging-docs: ## Sync docs/*.md into sunday-staging/docs with 10001:10001 ownership
	COPYFILE_DISABLE=1 tar -cf - -C docs . | docker exec -i $(VM) tar --no-same-owner -xf - -C $(STAGING_DOCS)
	docker exec $(VM) chown -R 10001:10001 $(STAGING_DOCS)

vm-sync-kernel: ## Sync kernel source (excluding node_modules/dist) to sunday-vm
	COPYFILE_DISABLE=1 tar --exclude=node_modules --exclude=dist -cf - kernel | docker exec -i $(VM) tar --no-same-owner -xf - -C $(REPO_DIR)

vm-sync-sentinel: ## Sync sentinel source to sunday-vm
	COPYFILE_DISABLE=1 tar -cf - sentinel | docker exec -i $(VM) tar --no-same-owner -xf - -C $(REPO_DIR)

vm-sync-deployer: ## Sync deployer source to sunday-vm
	COPYFILE_DISABLE=1 tar -cf - deployer | docker exec -i $(VM) tar --no-same-owner -xf - -C $(REPO_DIR)

vm-set-github-org: ## Sync github_org, control_repo_owner, .env GITHUB_ORG, and staging origin in sunday-vm (ORG=<org>)
	@test -n "$(ORG)" || (echo "Error: set ORG=<your-github-org>" && exit 1)
	docker exec $(VM) sh -c 'sed -i "s/^github_org:.*/github_org: $(ORG)/; s/^control_repo_owner:.*/control_repo_owner: $(ORG)/" $(REPO_DIR)/sentinel/routes.yaml && echo "GITHUB_ORG=$(ORG)" > $(REPO_DIR)/.env && git -c safe.directory=/srv/sunday/workspace/sunday-staging -C /srv/sunday/workspace/sunday-staging remote set-url origin "http://sentinel:8081/v1/github/git/$(ORG)/sunday.git" && cd $(REPO_DIR) && docker compose up -d --no-build kernel && docker restart sunday-sentinel'

vm-sync-compose: ## Sync docker-compose.yml and sim/entrypoint.sh to sunday-vm
	docker cp docker-compose.yml $(VM):$(REPO_DIR)/docker-compose.yml
	docker cp sim/entrypoint.sh $(VM):$(REPO_DIR)/sim/entrypoint.sh

vm-deploy-kernel: vm-sync-kernel vm-sync-docs ## Sync and rebuild/restart sunday-kernel in sunday-vm
	docker exec $(VM) sh -c 'cd $(REPO_DIR) && docker compose up -d --build kernel'

vm-deploy-sentinel: vm-sync-sentinel ## Sync and rebuild/restart sunday-sentinel in sunday-vm
	docker exec $(VM) sh -c 'cd $(REPO_DIR) && docker compose up -d --build sentinel'

vm-deploy-deployer: vm-sync-deployer ## Sync and rebuild/restart sunday-deployer in sunday-vm
	docker exec $(VM) sh -c 'cd $(REPO_DIR) && docker compose up -d --build deployer'

vm-deploy-all: vm-sync-compose vm-sync-docs vm-sync-kernel vm-sync-sentinel vm-sync-deployer ## Sync and rebuild/restart kernel, sentinel, and deployer in sunday-vm
	docker exec $(VM) sh -c 'cd $(REPO_DIR) && docker compose up -d --build kernel sentinel deployer'

vm-ps: ## Show container status inside sunday-vm
	docker exec $(VM) docker compose -f $(REPO_DIR)/docker-compose.yml ps

vm-logs: ## Tail recent logs for kernel, sentinel, and deployer in sunday-vm
	docker exec $(VM) sh -c 'docker logs --tail 40 sunday-kernel 2>&1; echo "=== SENTINEL ==="; docker logs --tail 40 sunday-sentinel 2>&1; echo "=== DEPLOYER ==="; docker logs --tail 40 sunday-deployer 2>&1'

## Cloud Setup & Ops (run on OCI host)
cloud-init-dirs: ## Create host directories and ownership under $(SUNDAY_ROOT) and /etc/sunday/secrets
	mkdir -p $(SUNDAY_ROOT)/repo $(SUNDAY_ROOT)/apps \
		$(SUNDAY_ROOT)/data/db $(SUNDAY_ROOT)/data/uploads $(SUNDAY_ROOT)/data/apps \
		$(SUNDAY_ROOT)/data/sentinel-logs $(SUNDAY_ROOT)/data/ops \
		$(SUNDAY_ROOT)/workspace/apps $(SUNDAY_ROOT)/workspace/sunday-staging $(SUNDAY_ROOT)/workspace/templates \
		/etc/sunday/secrets/kernel /etc/sunday/secrets/sentinel /etc/sunday/secrets/deployer
	chown -R 10001:10001 $(SUNDAY_ROOT)/apps $(SUNDAY_ROOT)/data/db $(SUNDAY_ROOT)/data/uploads $(SUNDAY_ROOT)/workspace/apps $(SUNDAY_ROOT)/workspace/sunday-staging
	chown -R 65532:65532 $(SUNDAY_ROOT)/data/sentinel-logs

cloud-env: ## Ensure GITHUB_ORG is set in .env (usage: make cloud-env GITHUB_ORG=<org>)
	@if [ -n "$(GITHUB_ORG)" ]; then \
		touch .env; \
		(grep -v '^GITHUB_ORG=' .env > .env.tmp || true); \
		printf 'GITHUB_ORG=%s\n' "$(GITHUB_ORG)" >> .env.tmp; \
		mv .env.tmp .env; \
		echo "Updated .env with GITHUB_ORG=$(GITHUB_ORG)"; \
	elif [ -f .env ] && grep -q '^GITHUB_ORG=..*' .env; then \
		echo "GITHUB_ORG already set in .env"; \
	else \
		echo "Error: GITHUB_ORG is missing in .env (run with GITHUB_ORG=<your-github-org>)" && exit 1; \
	fi

cloud-up: cloud-init-dirs cloud-env ## Init dirs, ensure GITHUB_ORG in .env, then build and start the production stack
	docker compose -f $(CLOUD_COMPOSE) up -d --build

cloud-ps: ## Show production container status on the cloud host
	docker compose -f $(CLOUD_COMPOSE) ps

cloud-upgrade: ## Upgrade kernel to a pinned git SHA (usage: make cloud-upgrade SHA=<git-sha>)
	@test -n "$(SHA)" || (echo "Error: set SHA=<git-sha>" && exit 1)
	./scripts/sunday-ctl upgrade-kernel $(SHA)

cloud-rollback: ## Roll back kernel to the previous retained image
	./scripts/sunday-ctl rollback-kernel

cloud-backup: ## Run an immediate hot SQLite snapshot
	./scripts/sunday-ctl backup-now
