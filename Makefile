VM ?= sunday-vm
REPO_DIR := /srv/sunday/repo
STAGING_DOCS := /srv/sunday/workspace/sunday-staging/docs
NVM_NODE_BIN := $(HOME)/.nvm/versions/node/v24.15.0/bin
NODE_ENV_PATH := $(if $(wildcard $(NVM_NODE_BIN)/node),$(NVM_NODE_BIN):$$PATH,$$PATH)

.PHONY: help test test-kernel test-sentinel test-deployer \
	vm-sync-docs vm-sync-kernel vm-sync-sentinel vm-sync-deployer vm-sync-compose \
	vm-deploy-kernel vm-deploy-sentinel vm-deploy-deployer vm-deploy-all \
	vm-ps vm-logs

help: ## Show available targets
	@grep -E '^[a-zA-Z0-9_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  %-20s %s\n", $$1, $$2}'

test: test-kernel test-sentinel test-deployer ## Run all unit tests

test-kernel: ## Build kernel and run kernel unit/integration tests
	PATH="$(NODE_ENV_PATH)" sh -c 'cd kernel && npm run build && node --test dist/features/agent/agent.test.js dist/server.test.js'

test-sentinel: ## Vet and test sentinel
	cd sentinel && go vet ./... && go test ./...

test-deployer: ## Vet and test deployer
	cd deployer && go vet ./... && go test ./...

vm-sync-docs: ## Sync docs/*.md to repo/docs and sunday-staging/docs in sunday-vm
	COPYFILE_DISABLE=1 tar -cf - docs | docker exec -i $(VM) tar -xf - -C $(REPO_DIR)
	COPYFILE_DISABLE=1 tar -cf - -C docs . | docker exec -i $(VM) tar -xf - -C $(STAGING_DOCS)

vm-sync-kernel: ## Sync kernel source (excluding node_modules/dist) to sunday-vm
	COPYFILE_DISABLE=1 tar --exclude=node_modules --exclude=dist -cf - kernel | docker exec -i $(VM) tar -xf - -C $(REPO_DIR)

vm-sync-sentinel: ## Sync sentinel source to sunday-vm
	COPYFILE_DISABLE=1 tar -cf - sentinel | docker exec -i $(VM) tar -xf - -C $(REPO_DIR)

vm-sync-deployer: ## Sync deployer source to sunday-vm
	COPYFILE_DISABLE=1 tar -cf - deployer | docker exec -i $(VM) tar -xf - -C $(REPO_DIR)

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
