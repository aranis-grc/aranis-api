#!/usr/bin/env bash
#
# The checks of aranis-api, run by aranis-api-pipeline (aranis-infra
# verify-pipelines/, SCRUM-957) on every push to main. There is no deploy: the
# contract is read by developers.aranis.ai at its build. A failure goes to
# aranis-ops-alerts. It replaces validate.yml and secret-scan.yml: build and test
# live in AWS, the GitHub repository is only a repository (SCRUM-697).
#
# Every step runs even after one fails, so one red run shows every problem, and
# the script exits non-zero if any did.

set -uo pipefail
cd "$(dirname "$0")/.."

failed=()
step() {
  local name="$1"; shift
  echo
  echo "=== ${name}"
  if "$@"; then echo "--- ok: ${name}"; else echo "--- FAILED: ${name}"; failed+=("$name"); fi
}

# The SDK types are generated from the spec; a stale src/generated.ts is a
# client that does not match the contract it ships with.
sdk() {
  (
    cd sdk/typescript &&
      npm ci --no-audit --no-fund &&
      npm run generate &&
      { git diff --exit-code src/generated.ts || { echo "src/generated.ts is stale: run 'npm run generate' and commit"; exit 1; }; } &&
      npm run typecheck &&
      npm run build
  )
}

# The dependency gate (SCRUM-1056) runs on the SDK lockfile: @aranis-ai/api is
# the one package this repository ships. The root package.json is private and
# holds tooling only (changesets, redocly), none of it in a runtime tree.
# npm audit reads the lockfile of the directory it runs in, hence the cd; the
# gate finds ci/audit-exceptions.json from its own path, so exceptions still
# live there.
sdk_audit() {
  (cd sdk/typescript && node ../../ci/audit-gate.mjs)
}

# The SDK is distributed as source and as an npm package, so its third-party
# notices are committed (SCRUM-1059): THIRD-PARTY-NOTICES.md at the repository
# root and in sdk/typescript, which ships in the package ("files"). Both are
# regenerated from the SDK runtime tree; a diff means a dependency changed
# without its notice. Needs the node_modules that the SDK step installs. The
# generator's own unit test runs first.
notices() {
  (
    node --test ci/third-party-notices.test.mjs &&
      cd sdk/typescript &&
      node ../../ci/third-party-notices.mjs --out THIRD-PARTY-NOTICES.md &&
      node ../../ci/third-party-notices.mjs --out ../../THIRD-PARTY-NOTICES.md &&
      { git diff --exit-code -- THIRD-PARTY-NOTICES.md ../../THIRD-PARTY-NOTICES.md ||
        { echo "THIRD-PARTY-NOTICES.md is stale: in sdk/typescript run node ../../ci/third-party-notices.mjs --out THIRD-PARTY-NOTICES.md and again with --out ../../THIRD-PARTY-NOTICES.md, then commit"; exit 1; }; }
  )
}

step "OpenAPI lint"                               npx redocly lint openapi.yaml
step "Postman collection covers every operation"  node scripts/check-postman-coverage.mjs
step "TypeScript SDK"                             sdk
step "Dependency gate (self-test)"                node --test ci/audit-gate.test.mjs
step "Dependency audit (SDK runtime, high)"      sdk_audit
step "Third-party notices are current"            notices
step "Secrets (Gitleaks)"                         gitleaks detect --no-banner --redact --source .

echo
if [ ${#failed[@]} -gt 0 ]; then
  printf 'GATE FAILED (%d):\n' "${#failed[@]}"; printf '  - %s\n' "${failed[@]}"
  exit 1
fi
echo "GATE PASSED"
