# Node commands run in a container (no Node needed on the host). Native
# builds (Gradle, Xcode) run on the host.

DOCKER_UID   = $(shell id -u)
COMPOSE      = DOCKER_UID=$(DOCKER_UID) docker compose
NODE         = $(COMPOSE) run --rm --build node

default: help

## -- Setup

bootstrap: install ## Prepare the project for development
.PHONY: bootstrap

install: ## Install dependencies from the lockfile
	@$(NODE) npm ci
.PHONY: install

update-deps: ## Resolve dependencies again (respects the 7 day cooldown in .npmrc)
	@$(NODE) npm install
	@$(NODE) npm audit
.PHONY: update-deps

## -- Development

dev: ## Start the web app with hot reload on http://localhost:8919
	@$(COMPOSE) up --build dev
.PHONY: dev

build: ## Build the web bundle into dist/
	@$(NODE) npm run build
.PHONY: build

web: ## Build and run the production image (Caddy) on http://localhost:8952
	@$(COMPOSE) up --build web
.PHONY: web

web-image: ## Build the production image, tagged lst-auth-web
	@docker build --target production -t lst-auth-web .
.PHONY: web-image

## -- Quality

test: ## Run the unit tests
	@$(NODE) npm test
.PHONY: test

coverage: ## Run the unit tests, failing below 100% coverage of src/core
	@$(NODE) npm run test:coverage
.PHONY: coverage

e2e: ## End-to-end tests in headless Chrome (host: needs Node and Chrome or Chromium)
	@node scripts/e2e.mjs
.PHONY: e2e

lint: ## Run ESLint
	@$(NODE) npm run lint
.PHONY: lint

typecheck: ## Run the TypeScript compiler
	@$(NODE) npm run ts:check
.PHONY: typecheck

audit: ## Check dependencies for known vulnerabilities
	@$(NODE) npm audit
.PHONY: audit

check: lint typecheck coverage audit ## Run the checks CI runs in the container (see also make e2e)
.PHONY: check

## -- Mobile

mobile-build: ## Build the web bundle and sync it into android/ and ios/
	@$(NODE) npm run mobile:build
.PHONY: mobile-build

release-check: ## Fail if the synced apps carry development settings
	@$(NODE) npm run release:check
.PHONY: release-check

mobile-android: mobile-build ## Open the Android project in Android Studio (host)
	@if command -v studio.sh >/dev/null 2>&1; then studio.sh android; \
	elif [ "$$(uname)" = "Darwin" ]; then open -a "Android Studio" android; \
	else echo "Open the android/ folder in Android Studio."; fi
.PHONY: mobile-android

mobile-android-debug: mobile-build ## Build a debug APK (host Gradle)
	@cd android && ./gradlew assembleDebug
.PHONY: mobile-android-debug

mobile-android-release: android-keystore-check mobile-build release-check ## Build a signed release bundle for Google Play (host Gradle, needs android/keystore.properties)
	@cd android && ./gradlew bundleRelease
	@echo "Signed bundle: android/app/build/outputs/bundle/release/app-release.aab"
.PHONY: mobile-android-release

android-keystore-check:
	@test -f android/keystore.properties || { echo "android/keystore.properties is missing: see docs/mobile.md, Android signing."; exit 1; }
.PHONY: android-keystore-check

android-verification-metadata: mobile-build ## Record the checksums of new Gradle dependencies, after an update (host Gradle)
	@cd android && ./gradlew --refresh-dependencies --write-verification-metadata sha256 \
		help assembleDebug assembleRelease bundleRelease testDebugUnitTest assembleAndroidTest lintDebug lintRelease
	@echo "Review the diff of android/gradle/verification-metadata.xml before committing it."
.PHONY: android-verification-metadata

mobile-icons: ## Regenerate launcher icons and splash screens from src/assets/logo.svg (host: rsvg-convert, python3-pil)
	@sh scripts/generate-icons.sh
.PHONY: mobile-icons

mobile-ios: mobile-build ## Open the Xcode project (host, macOS)
	@open ios/App/App.xcodeproj
.PHONY: mobile-ios

## -- Desktop (host: needs Node; macOS: Xcode command line tools; Windows: Visual Studio C++ tools)

desktop-run: build ## Build and start the desktop app with the development Electron
	@node scripts/desktop.mjs native
	@node scripts/desktop.mjs run
.PHONY: desktop-run

desktop-package: build ## Package the desktop app for this OS into build/desktop/out (signing: docs/desktop.md)
	@node scripts/desktop.mjs native
	@node scripts/desktop.mjs package
.PHONY: desktop-package

desktop-e2e: build ## End-to-end tests of the desktop app (Linux server: xvfb-run make desktop-e2e)
	@node scripts/desktop-e2e.mjs
.PHONY: desktop-e2e

## -- Screenshots (host: needs Node and Chrome or Chromium, CHROME_PATH to override)

screenshots: ## Regenerate the README screenshots (docs/screenshots, FR and EN)
	@node scripts/screenshots.mjs
.PHONY: screenshots

screenshots-store: ## Generate App Store and Play screenshots in screenshots/ (FR and EN)
	@node scripts/screenshots.mjs --store
.PHONY: screenshots-store

## -- Tools

decrypt-backup: ## Decrypt a backup file: make decrypt-backup FILE=path/to/backup.json
	@test -n "$(FILE)" || { echo "Usage: make decrypt-backup FILE=<backup file>"; exit 1; }
	@node tools/decrypt-backup.mjs "$(FILE)"
.PHONY: decrypt-backup

help:
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "\033[36m%-24s\033[0m %s\n", $$1, $$2}'
.PHONY: help
