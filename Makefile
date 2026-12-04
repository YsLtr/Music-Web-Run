SHELL := /bin/bash

GO ?= $(if $(wildcard .tools/go/bin/go),$(CURDIR)/.tools/go/bin/go,go)
NPM ?= npm
VERSION ?= 0.3.0
GO_VERSION ?= 1.27.4
BINARY := bin/mwr
GO_LDFLAGS := -s -w -X main.version=$(VERSION)
NODE_STAMP := web/node_modules/.package-lock.json

.PHONY: all build assets deps check test run build-amd64 build-arm64 build-armv7 build-all bootstrap-go clean

all: build

$(NODE_STAMP): web/package.json web/package-lock.json
	cd web && $(NPM) ci

deps: $(NODE_STAMP)

assets: $(NODE_STAMP)
	cd web && $(NPM) run build

build: assets
	mkdir -p bin
	CGO_ENABLED=0 $(GO) build -trimpath -ldflags '$(GO_LDFLAGS)' -o $(BINARY) .
	@echo "built $(BINARY)"

build-arm64: assets
	mkdir -p bin
	CGO_ENABLED=0 GOOS=linux GOARCH=arm64 $(GO) build -trimpath -ldflags '$(GO_LDFLAGS)' -o bin/mwr-linux-arm64 .

build-amd64: assets
	mkdir -p bin
	CGO_ENABLED=0 GOOS=linux GOARCH=amd64 $(GO) build -trimpath -ldflags '$(GO_LDFLAGS)' -o bin/mwr-linux-amd64 .

build-armv7: assets
	mkdir -p bin
	CGO_ENABLED=0 GOOS=linux GOARCH=arm GOARM=7 $(GO) build -trimpath -ldflags '$(GO_LDFLAGS)' -o bin/mwr-linux-armv7 .

build-all: build-amd64 build-arm64 build-armv7

check: assets
	cd web && $(NPM) run typecheck
	$(GO) vet ./...

test: assets
	cd web && $(NPM) test
	$(GO) test ./...

run: build
	$(BINARY)

bootstrap-go:
	@test -x .tools/go/bin/go || { \
		set -euo pipefail; \
		case "$$(uname -m)" in \
			x86_64) goarch=amd64 ;; \
			aarch64) goarch=arm64 ;; \
			armv7l) goarch=armv6l ;; \
			*) echo "unsupported architecture: $$(uname -m)" >&2; exit 1 ;; \
		esac; \
		mkdir -p .tools; \
		curl -fsSL "https://go.dev/dl/go$(GO_VERSION).linux-$${goarch}.tar.gz" -o .tools/go.tar.gz; \
		tar -C .tools -xzf .tools/go.tar.gz; \
		rm .tools/go.tar.gz; \
	}
	@.tools/go/bin/go version

clean:
	rm -rf bin web/dist web/.vite
