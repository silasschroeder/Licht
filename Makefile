# pipefail so `go test | tee` in `bench` cannot hide a failing benchmark (make 3.81 on macOS has no .SHELLFLAGS).
SHELL := /bin/bash -o pipefail

.PHONY: verify build run kind-up kind-reset kind-scale kind-unscale bench perf-record e2e faults-seed faults-clear ai-eval

# Full gate: go vet + go test -race, tsc, vitest, build, Playwright smoke, perf budgets.
verify:
	scripts/verify.sh

build:
	cd frontend && npm run build
	cd go && go build -o ../bin/licht .

# Run Licht locally against the licht-dev kind cluster (uses the preset KUBECONFIG).
run: build
	FRONTEND_DIR=frontend/out API_PORT=$${API_PORT:-8080} ./bin/licht

kind-up:
	scripts/kind-env.sh up
kind-reset:
	scripts/kind-env.sh reset
kind-scale:
	scripts/kind-env.sh scale
kind-unscale:
	scripts/kind-env.sh unscale

bench:
	cd go && go test -run '^$$' -bench . -benchtime 20x ./... | tee ../perf/go-bench.txt

perf-record: bench
	node scripts/perf-check.mjs --record

e2e:
	cd frontend && npx playwright test

# AI-ops eval: seeded failures in namespace licht-faults on kind-licht-dev (deploy/faults).
faults-seed:
	cd go && go run ./cmd/ops-eval seed
faults-clear:
	cd go && go run ./cmd/ops-eval clear
# Seed, diagnose (mock provider unless EVAL_PROVIDER=real), apply, score, clean up -> perf/ai-eval.json.
ai-eval:
	cd go && go run ./cmd/ops-eval run -provider $${EVAL_PROVIDER:-mock} $(EVAL_ARGS)
