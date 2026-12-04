# @dragenetlabs/opencode-kilo-gateway

## 0.3.0

### Minor Changes

- c78df8e: Expose Kilo `opencode.variants` as OpenCode model variants so reasoning effort (low…max, none/thinking) can be selected per model

## 0.2.2

### Patch Changes

- 5cb6b31: v2: publish the resolved credential before the profile/models fetches finish. A cold-started server (e.g. `opencode --standalone`) issued its first model request while the catalog was still loading, so the request went out without `X-KiloCode-OrganizationId` and the gateway billed the personal account — failing with "credits required" even though the organization had credits.

## 0.2.1

### Patch Changes

- 72508ac: Make Kilo's out-of-credits failure actionable. A `402` with
  `error_type: usage_limit_exceeded` / `title: "Paid Model - Credits Required"` now carries a
  rewritten `error.message` naming the requested model, the remaining balance and the top-up
  URL, instead of only "Add credits to continue, or switch to a free model". Status code, body
  shape and every other response are left untouched, and nothing is retried or downgraded.
  Implemented in the v2 `http.response` hook; the v1 plugin API has no response hook, so v1
  behaviour is unchanged.

## 0.2.0

### Minor Changes

- 2b51a3d: Add OpenCode v2 support (dual export; v1 unchanged)
