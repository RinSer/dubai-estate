# NPM host setup — reference for reproducing `nginx/nginx.conf`

This is deployment prep, not a live cutover (see the comment block above the
`nginx-proxy-manager` service in `docker-compose.yml`). It exists so a later
real deploy can get Let's Encrypt issuance/renewal through
[jc21/nginx-proxy-manager](https://nginxproxymanager.com/)'s UI instead of
the hand-generated self-signed cert `nginx/` uses for local dev.

**`nginx/nginx.conf` is still the source of truth for *what* must be
reproduced.** Read it first. This doc is the *how*, for the parts NPM's UI
must be told by hand — NPM's per-host routing config lives in its own SQLite
DB (`npm_data` volume), not in this repo, and there is no way around that
short of NPM's own API automation, which is out of scope for this phase.

## What's already handled for you, globally, with no per-host step

Two things NPM has **no UI field for at all** are pre-loaded via the
`./nginx-proxy-manager/custom/` mount (NPM's own documented custom-config
convention — see comments in each file):

- `custom/http.conf` — the `limit_req_zone` / `limit_conn_zone` declarations.
  These are http-context-only directives; nothing in NPM's UI writes into the
  http {} block, so this file is the only place they can go.
- `custom/server_proxy.conf` — `proxy_http_version 1.1;` and
  `limit_conn conn_per_ip 32;`, applied to **every** proxy host NPM
  generates. This is the fix for NPM's best-known gotcha: its per-host
  "Websockets Support" checkbox does **not** emit `proxy_http_version 1.1;`,
  so without it nginx defaults to HTTP/1.0 upstream and silently breaks
  persistent/streamed connections. Putting it in `server_proxy.conf` means
  every host gets it automatically — no per-host checkbox to remember.

Because of this, the per-host snippets below only need to carry what
genuinely has no global home: per-location rate limiting, the `/api` and
`/copilot` prefix-stripping rewrites, and the SSE-specific
buffering/timeout directives for `/mcp` and `/copilot`.

## NPM's model: one Proxy Host, four Custom Locations

`nginx/nginx.conf` is **one** server block routing by path prefix
(`/`, `/api/`, `/mcp`, `/copilot/`) to four different upstreams on one
domain. NPM's equivalent of that is **not** four separate "Proxy Hosts"
(a Proxy Host in NPM is keyed by domain name — four of those would mean four
subdomains, which isn't what we have). It's **one Proxy Host** for the
domain, with **three additional Custom Locations** layered on top of its
default `/` location:

1. Create the Proxy Host for the domain, forwarding `/` (the default
   location) to `ui:8080` — this is the UI catch-all.
2. In that host's **Custom Locations** tab, add three more locations:
   `/api`, `/mcp`, `/copilot`, each forwarding to its own upstream
   (`api:8000`, `mcp:8100`, `copilot:8200` respectively — same in-cluster
   service names and ports `nginx/nginx.conf` uses today).
3. Each location (default `/` and the three custom ones) has its own
   "Advanced" / custom-config box (gear icon on Custom Locations; the
   "Advanced" tab for the default host location) — paste the matching
   snippet below into each.

**Verify the exact paste format live, once, before trusting this doc
blindly**: different NPM versions have been documented to expect either bare
directives (spliced *inside* the location NPM generates for you) or a
complete `location { ... }` block in that box (needed for the Custom
Locations gear-icon box in some versions, per NPM's own GitHub discussions).
The snippets below are written as bare directives, matching the more common
"Advanced" tab convention for the default host location — if the Custom
Locations box in the version actually installed rejects bare directives,
wrap the same lines in `location <path> { ... }`. This is exactly the class
of UI-only behavior that cannot be pinned in git, hence the warning instead
of a silent assumption.

---

## Snippet 1 — `/` (default location, forwards to `ui:8080`)

```nginx
limit_req zone=rest_zone burst=20 nodelay;
```

## Snippet 2 — `/api` (Custom Location, forwards to `api:8000`)

```nginx
limit_req zone=rest_zone burst=20 nodelay;

# Strip the /api prefix — the service serves /meta/coverage, not
# /api/meta/coverage. Mirrors nginx/nginx.conf's /api/ location exactly.
rewrite ^/api/(.*)$ /$1 break;

proxy_read_timeout 60s;
```

## Snippet 3 — `/mcp` (Custom Location, forwards to `mcp:8100`)

```nginx
# Generous burst with nodelay: an agent's several-calls-then-quiet pattern is
# normal, not abuse. The sustained rate still bounds it.
limit_req zone=mcp_zone burst=30 nodelay;

# THE deployment bug for this stack (see nginx/nginx.conf). A Streamable
# HTTP response may upgrade to SSE; with buffering on, nginx holds the event
# stream until its buffer fills, so streaming silently stops working while
# every request still returns 200. Nothing errors, responses just arrive
# late or never.
proxy_buffering off;
proxy_cache off;
chunked_transfer_encoding on;

# An SSE stream is idle between events by design; the 60s default read
# timeout would cut a long analytics run off mid-answer.
proxy_read_timeout 3600s;
proxy_send_timeout 3600s;
```

## Snippet 4 — `/copilot` (Custom Location, forwards to `copilot:8200`)

```nginx
# Agent-shaped traffic, same reasoning as /mcp: one question can mean
# several tool round trips in a burst.
limit_req zone=mcp_zone burst=30 nodelay;

rewrite ^/copilot/(.*)$ /$1 break;

# Same SSE requirements as /mcp, for the same reason: /chat streams events,
# and buffering would hold them until the buffer filled.
proxy_buffering off;
proxy_cache off;
chunked_transfer_encoding on;
proxy_read_timeout 3600s;
proxy_send_timeout 3600s;
```

---

## Things NPM gives you that `nginx/nginx.conf` had to hand-roll

- **TLS / Let's Encrypt**: request the cert from the Proxy Host's SSL tab
  (DNS must resolve to this host first, and ports 80/443 must be reachable
  from the internet for the HTTP-01 challenge — irrelevant for local dev,
  required for the real deploy this is prep for). NPM auto-renews; nothing
  to script.
- **The plain-HTTP `/health` exemption and 301-to-HTTPS redirect**: NPM does
  this itself for every host by default (`Force SSL` toggle) — no custom
  config needed to reproduce `nginx/nginx.conf`'s `server { listen 80; ... }`
  block.
- `client_max_body_size 4m;` — NPM exposes this as a plain field
  ("Client Max Body Size") on the Proxy Host's Advanced/Details tab, no
  custom snippet needed.

## What is still NOT captured in git after this setup

The actual existence of the Proxy Host, its domain name, its four locations,
their upstream targets, the Let's Encrypt cert selection, and the pasted
Advanced snippets above all live only in NPM's SQLite DB, inside the
`npm_data` named volume. **Back that volume up** before touching it on a
real deploy — there is no compose-file representation of this configuration
to recreate it from if the volume is lost. This is the accepted tradeoff of
moving routing config into NPM's UI in exchange for its Let's Encrypt
automation; document any real deploy's setup steps (ideally by keeping this
file and the actual clicked-through values in sync) rather than trying to
defeat it.

## Testing this locally

`nginx-proxy-manager` and `nginx` both want host ports 80/443 and cannot run
at once. The service is gated behind the `deploy` Compose profile (see
`docker-compose.yml`) precisely so a bare `docker compose up` — local dev —
never starts it and never conflicts with the running `nginx` service. To
smoke-test NPM itself in isolation:

```bash
# Boots only nginx-proxy-manager (profile-gated, so plain `docker compose up`
# never starts it). Uses the ports/volumes already declared in
# docker-compose.yml — 80/443 will conflict if `nginx` is also running, so
# either stop `nginx` first or temporarily remap ports for the smoke test.
docker compose --profile deploy up -d nginx-proxy-manager
docker compose logs nginx-proxy-manager
docker compose stop nginx-proxy-manager   # when done — do not touch other services
```

Admin UI (first-run login etc.) is reachable at `http://127.0.0.1:81` while
the container is up — loopback-only by design, same instinct already applied
to the `api`/`mcp` direct-access ports elsewhere in `docker-compose.yml`, not
published to the LAN.
