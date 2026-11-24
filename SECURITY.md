# Security Policy

## Reporting a Vulnerability

If you discover a security issue (such as CSP bypass, XSS, or secret exposure in workflow/worker configurations), please open a private security advisory on GitHub at `https://github.com/gisrad/ocean-dynamic/security/advisories/new` instead of posting exploit details in a public issue.

## Operational Security Model

- No API keys or Cloudflare credentials belong in this repository.
- Automated Worker ingest notifications require a secret Bearer token (`OCEAN_INGEST_TOKEN`) configured via `wrangler secret put`.
- All Edge HTML responses enforce a strict origin Content Security Policy.
