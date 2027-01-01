.DEFAULT_GOAL := help

DEPLOY_TARGET ?=
SSH_CMD := ssh ${DEPLOY_TARGET}
PROJECT_DIR := /var/www/viz.biailab.com
SET_PERMS := ${SSH_CMD} 'sudo chown -R caddy:caddy ${PROJECT_DIR}'

.PHONY: help
help: ## Show this help
	@echo "Available targets:"
	@awk 'BEGIN {FS = ":.*?## "} /^[a-zA-Z0-9_.-]+:.*##/ {printf "  %-15s %s\n", $$1, $$2}' $(MAKEFILE_LIST)

.PHONY: dev
dev: no-repo-venv ## Run Hugo dev server with live reload
	HUGO_BUILD_REVISION=$$(git rev-parse HEAD) hugo serve --openBrowser --enableGitInfo --navigateToChanged --disableFastRender

.PHONY: build
build: no-repo-venv ## Build site with minification
	HUGO_BUILD_REVISION=$$(git rev-parse HEAD) hugo --minify --gc --cleanDestinationDir

.PHONY: format
format: ## Format JS and content files
	deno fmt assets/js/ content/

.PHONY: lint
lint: ## Run linter
	deno lint assets/js/

.PHONY: test
test: ## Run tests
	deno test --allow-read tests/

# Kept outside the repository: Hugo refuses to build when the tree holds
# symlinks into the uv Python installation.
PYTHON_ENV ?= $(HOME)/.cache/viz-toolbox/venv

.PHONY: no-repo-venv
no-repo-venv:
	@if [ -e .venv ]; then \
		echo "error: .venv inside the repository stops Hugo, which rejects its symlinks."; \
		echo "Remove it and use 'make python-env', or run uv with UV_PROJECT_ENVIRONMENT=$(PYTHON_ENV)."; \
		exit 1; \
	fi

.PHONY: python-env
python-env: ## Create the Python environment for the companion package and fixtures
	uv venv $(PYTHON_ENV)
	uv pip install -p $(PYTHON_ENV) -e ".[dicom,test]"

.PHONY: test-python
test-python: ## Run the Python companion tests
	$(PYTHON_ENV)/bin/python -m pytest

.PHONY: parity
parity: ## Regenerate the DICOM, browser and Python parity fixtures
	$(PYTHON_ENV)/bin/python tests/generate_dicom_fixtures.py
	$(PYTHON_ENV)/bin/python tests/generate_parity_fixtures.py
	deno run --allow-read --allow-write tests/generate_browser_workspace.js

VALIDATION_PYTHON ?= python3

.PHONY: validate
validate: ## Regenerate the example metric agreement report
	$(VALIDATION_PYTHON) validation/prepare.py validation/examples.json /tmp/viz-toolbox-validation
	deno run --allow-read --allow-write validation/compare.js /tmp/viz-toolbox-validation validation/report.md

.PHONY: check
check: lint test ## Check format, lint, and test
	deno fmt --check assets/js/ content/

.PHONY: test-browser
test-browser: build ## Run Chromium workspace tests
	npx playwright test

.PHONY: ci
ci: check build ## Run all checks then build

.PHONY: require-deploy-target
require-deploy-target:
	@test -n "$(DEPLOY_TARGET)" || { echo "error: set DEPLOY_TARGET=user@host"; exit 1; }

.PHONY: cd_deploy
cd_deploy: require-deploy-target ci ## Run CI then deploy to DEPLOY_TARGET=user@host
	rsync -azP --del public/ ${DEPLOY_TARGET}:${PROJECT_DIR}
	${SET_PERMS}

.PHONY: clean
clean: ## Remove build artifacts
	rm -rf public/ resources/
