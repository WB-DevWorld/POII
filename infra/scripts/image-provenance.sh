#!/usr/bin/env bash
# image-provenance.sh API_REF WEB_REF
# Checks, before a deploy, that both images come from publish.yml and carry their parts list:
#   1. signed build provenance: GitHub holds a signature over the image's digest, made by publish.yml of this
#      repository running on main, on a GitHub-hosted runner (`gh attestation verify`);
#   2. a parts list (SBOM): the image index names one with at least one package. The index lists it by digest, so
#      the signature over the index digest covers it.
# Used by deploy-staging.yml and deploy-production.yml. Runbook: docs/runbooks/security-checks.md, section 7.
#
# Report-only unless REQUIRE is `true`: a missing or failed check is a warning and the script ends with 0.
#
# Environment:
#   GH_TOKEN             required; the workflow token (packages: read, attestations: read)
#   ACTOR                required; the user name for the GHCR login
#   GITHUB_REPOSITORY    required, owner/name (set by GitHub)
#   REQUIRE              optional; the repository variable POII_REQUIRE_IMAGE_PROVENANCE
#   PROVENANCE_NO_SLEEP  optional; `1` skips the waits (tests)
# Needs bash, timeout, docker with buildx, jq and gh. Prints image references and results only.
set -euo pipefail

summary="${GITHUB_STEP_SUMMARY:-/dev/null}"
level=warning
[ "${REQUIRE:-}" = true ] && level=error
failed=0
problem() { echo "::$level::$1"; echo "- **Not verified:** $1" >> "$summary"; failed=1; }
passed() { echo "$1"; echo "- $1" >> "$summary"; }

# try COMMAND...: three attempts of at most 60 seconds, ten seconds apart. Leaves the answer in $out.
out=""
try() {
  local attempt
  for attempt in 1 2 3; do
    if out="$(timeout 60 "$@" 2>&1)"; then return 0; fi
    [ "$attempt" = 3 ] || [ "${PROVENANCE_NO_SLEEP:-}" = 1 ] || sleep 10
  done
  return 1
}

check() {
  local name="$1" ref="$2" count
  if ! [[ "$ref" =~ ^ghcr\.io/wb-devworld/poii-$name@sha256:[0-9a-f]{64}$ ]]; then
    problem "$name image: the reference is missing or malformed."
    return
  fi
  if try gh attestation verify "oci://$ref" --repo "$GITHUB_REPOSITORY" --deny-self-hosted-runners \
    --cert-identity "https://github.com/$GITHUB_REPOSITORY/.github/workflows/publish.yml@refs/heads/main"; then
    passed "$name image: signed build provenance from publish.yml on main."
  else
    printf '%s\n' "$out" | tail -n 5
    problem "$name image: no valid signed build provenance was found for \`${ref#*@}\`."
  fi
  if try docker buildx imagetools inspect "$ref" --format '{{json .SBOM}}' \
    && count="$(jq -e '[.. | objects | .SPDX? | objects | .packages | length] | add // 0' <<<"$out" 2>/dev/null)" \
    && [ "$count" -gt 0 ]; then
    passed "$name image: parts list with $count packages."
  else
    problem "$name image: no parts list was found for \`${ref#*@}\`."
  fi
}

{ echo "### Image provenance"; echo; } >> "$summary"
if docker login ghcr.io -u "${ACTOR:-}" --password-stdin <<<"${GH_TOKEN:-}" >/dev/null 2>&1; then
  trap 'docker logout ghcr.io >/dev/null 2>&1 || true' EXIT
  check api "${1:-}"
  check web "${2:-}"
else
  problem "The sign-in to GHCR failed, so neither image was checked."
fi

if [ "$failed" = 0 ]; then exit 0; fi
if [ "$level" = error ]; then
  echo "- \`POII_REQUIRE_IMAGE_PROVENANCE\` is \`true\`: the deploy stops here. Dokploy was not touched." >> "$summary"
  exit 1
fi
echo "- Report only: the deploy goes on (\`POII_REQUIRE_IMAGE_PROVENANCE\` is not \`true\`)." >> "$summary"
