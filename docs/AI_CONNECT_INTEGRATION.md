# Add AI Connect to Dubai Estate

Instructions for a Claude Code session working in this repository. They were written on 30 December 2026 against commit `18d1f2c` and `@tensorpass/aiconnect` 0.1.30. Every code block below was run in a copy of this repository: a browser with a scripted wallet, this repository's real MCP server, and a stand-in for the REST API. It has not been run against the real database or a real AI account. That is the last step.

## The goal

The copilot today runs in `copilot/`, and every answer is paid for by the owner's model key or needs the owner's Ollama. With [AI Connect](https://github.com/tensorpass/aiconnect), each visitor's own ChatGPT, Claude or Gemini account answers instead, through the AI Wallet browser extension or a sign-in on the page. The project then needs no model key.

What changes:

| | Today | After |
|---|---|---|
| Who runs the model | `copilot/` on the server | the visitor's own AI account |
| Where the tool loop runs | `copilot/agent.py` | the browser, in the SDK |
| Data tools | `mcp/`, called by `copilot/` | `mcp/`, called by the browser through nginx |
| `set_view_state` | sent as an SSE event | a function in the page |
| Undo, validation | `applyCopilotPatch` | the same function, unchanged |

`api/`, `elt/` and the MCP tools themselves do not change.

## Rules for this work

- Read `CLAUDE.md` first. Its workflow applies: tests with the change, every suite green, and **no commit unless the owner asks**.
- Check `git status` before you start. Files may have changed since the commit above, so read each file before you apply a diff to it.
- Never put an MCP or API key in `ui/`. Anything in the browser bundle is public. The browser sends the login token it already holds.
- Do not set `DXB_MCP_AUTH_DISABLED=1` to get past a 401.
- **Do not delete `copilot/` or `ui/src/copilot/`.** This work only stops showing the old dock. Ask the owner about removing them once the new assistant has proved itself.
- Do not invent SDK options. Look in `ui/node_modules/@tensorpass/*/dist/*.d.ts`, or add `.md` to a docs address, such as https://tensorpass.app/docs/reference/react.md.

## Ask the owner first

1. **What is the production domain?** The site key is made for a domain. If there is none yet, continue without the key: the wallet and OpenRouter still work on localhost, and the browser console shows a warning.
2. **Should visitors without an AI account get TensorPass's free answers?** The code below says no (`freeAnswers: false`), because the app is behind a login and TensorPass says free answers may be used to train a provider's models. The Land Department records are public, so the owner may decide otherwise.

## Step 1. Let a logged-in browser call the MCP server

`mcp/` accepts only an `X-API-Key`, which a browser must not hold. Let it also accept the visitor's access token, checked by asking the REST API, as `copilot/security.py` already does. The check uses `/meta/metrics`, which needs a login and touches no database.

```diff
diff --git a/mcp/src/dxb_mcp/security.py b/mcp/src/dxb_mcp/security.py
index faffe38..80575b6 100644
--- a/mcp/src/dxb_mcp/security.py
+++ b/mcp/src/dxb_mcp/security.py
@@ -16,7 +16,9 @@ from __future__ import annotations
 import json
 import logging
 
-from dxb_mcp.auth import verify_api_key
+import httpx
+
+from dxb_mcp.auth import Principal, verify_api_key
 from dxb_mcp.config import Settings
 
 log = logging.getLogger(__name__)
@@ -28,9 +30,37 @@ _EXEMPT_PATHS = frozenset({"/health"})
 
 
 class ApiKeyAuthMiddleware:
-    def __init__(self, app, settings: Settings):
+    def __init__(
+        self,
+        app,
+        settings: Settings,
+        verify_transport: httpx.AsyncBaseTransport | None = None,
+    ):
         self._app = app
         self._settings = settings
+        # Injectable so tests need no network, like `client` in create_server.
+        self._verify_transport = verify_transport
+
+    async def _verify_bearer(self, token: str) -> bool:
+        """Ask the REST API whether it accepts this browser's access token.
+
+        The SPA cannot hold an API key: a key in a browser bundle is a published
+        key. Asking the API keeps its signing keys in one place. Fails closed.
+        """
+        if not token:
+            return False
+        try:
+            async with httpx.AsyncClient(
+                timeout=10.0, transport=self._verify_transport
+            ) as http:
+                res = await http.get(
+                    f"{self._settings.api_base_url}/meta/metrics",
+                    headers={"Authorization": f"Bearer {token}"},
+                )
+            return res.status_code == 200
+        except httpx.HTTPError as exc:
+            log.warning("Bearer verification failed: %s", exc)
+            return False
 
     async def __call__(self, scope, receive, send):
         if scope["type"] != "http" or scope["path"] in _EXEMPT_PATHS:
@@ -41,7 +71,13 @@ class ApiKeyAuthMiddleware:
             await self._app(scope, receive, send)
             return
 
-        principal = verify_api_key(self._settings.client_api_keys, _header(scope))
+        principal = verify_api_key(
+            self._settings.client_api_keys, _header(scope, b"x-api-key")
+        )
+        if principal is None:
+            scheme, _, token = _header(scope, b"authorization").partition(" ")
+            if scheme.lower() == "bearer" and await self._verify_bearer(token.strip()):
+                principal = Principal(subject="browser")
         if principal is None:
             await _unauthorized(send)
             return
@@ -53,9 +89,9 @@ class ApiKeyAuthMiddleware:
         await self._app(scope, receive, send)
 
 
-def _header(scope) -> str:
+def _header(scope, wanted: bytes) -> str:
     for name, value in scope.get("headers", ()):
-        if name.lower() == b"x-api-key":
+        if name.lower() == wanted:
             return value.decode("latin-1")
     return ""
 
@@ -64,7 +100,7 @@ async def _unauthorized(send) -> None:
     body = json.dumps(
         {
             "error": "unauthorized",
-            "message": "Missing or invalid X-API-Key.",
+            "message": "Missing or invalid credentials.",
         }
     ).encode()
     await send(
```

Tests. Put this block in `mcp/tests/test_tools.py`, right before the line `# ---…--- contract`:

```python
# ------------------------------------------------- browser -> MCP auth


async def _bearer_status(api_handler, token="good"):
    from dxb_mcp.security import ApiKeyAuthMiddleware

    async def inner(scope, receive, send):
        await send({"type": "http.response.start", "status": 200, "headers": []})
        await send({"type": "http.response.body", "body": b"reached"})

    app = ApiKeyAuthMiddleware(
        inner, _settings(), verify_transport=httpx.MockTransport(api_handler)
    )
    response = await _mcp_request(
        httpx.ASGITransport(app=app), "/mcp", {"Authorization": f"Bearer {token}"}
    )
    return response.status_code


async def test_a_token_the_api_accepts_reaches_mcp():
    seen = []

    def api(request):
        seen.append((request.url.path, request.headers["authorization"]))
        return httpx.Response(200, json={})

    assert await _bearer_status(api) == 200
    assert seen == [("/meta/metrics", "Bearer good")]


async def test_a_token_the_api_refuses_is_rejected():
    assert await _bearer_status(lambda _: httpx.Response(401)) == 401


async def test_an_unreachable_api_fails_closed():
    def down(request):
        raise httpx.ConnectError("down", request=request)

    assert await _bearer_status(down) == 401


async def test_an_empty_token_never_asks_the_api():
    def never(_):
        raise AssertionError("the API was asked")

    assert await _bearer_status(never, token="") == 401
```

Two documents say the key is the only way in: `docs/MCP_DESIGN.md` §4 and the README's Authentication section. Update both.

## Step 2. Allow the page's address

The MCP server checks the `Host` and `Origin` headers. The Vite address is not on its default list, so every question fails with **403** and the MCP log says `Invalid Origin header`. Ask the owner to add this line to `.env`, and add it to `.env.example` yourself:

```bash
DXB_MCP_ALLOWED_ORIGINS=https://localhost,http://localhost,http://localhost:5173
```

In production, the public host must be in `DXB_MCP_ALLOWED_HOSTS` and its `https://` address in `DXB_MCP_ALLOWED_ORIGINS`.

Then recreate the container, because a restart does not read `.env` again:

```bash
docker compose up -d --force-recreate mcp
```

nginx needs no change: `/mcp` is already proxied without buffering.

## Step 3. Install the packages

```bash
cd ui && npm install @tensorpass/aiconnect@^0.1.30 @tensorpass/aiconnect-react@^0.1.30
```

React 19 is required, and the project has it.

## Step 4. Create the prompt and the view tool from the copilot

Generate these two files, so the prompt and the schema stay exactly what the copilot uses today. Run this from `copilot/`:

```bash
mkdir -p ../ui/src/ai && uv run python - <<'EOF'
import json, pathlib
from dxb_copilot.agent import SYSTEM_PROMPT
from dxb_copilot.ui_tools import SET_VIEW_STATE

out = pathlib.Path("../ui/src/ai")
tool = {
    "name": SET_VIEW_STATE.name,
    "description": SET_VIEW_STATE.description,
    "inputSchema": SET_VIEW_STATE.schema,
}
(out / "setViewStateTool.ts").write_text(
    'import type { ToolDefinition } from "@tensorpass/aiconnect";\n\n'
    "export const SET_VIEW_STATE: ToolDefinition = "
    + json.dumps(tool, indent=2, ensure_ascii=False) + ";\n"
)
anchor = "One such call per answer is plenty."
assert anchor in SYSTEM_PROMPT
prompt = SYSTEM_PROMPT.replace(
    anchor,
    anchor
    + "\n- When the request refers to what is on screen, call `get_view_state` first, "
    "and patch that view rather than rebuilding it."
    "\n- You have at most five rounds of tool calls per question. Ask for several things "
    "in one round when you can.",
)
(out / "systemPrompt.ts").write_text(
    "export const SYSTEM_PROMPT = " + json.dumps(prompt, ensure_ascii=False) + ";\n"
)
EOF
```

Two differences from the copilot matter here:

- **The current view is a tool, not part of the prompt.** The SDK saves a conversation under its prompt, so a prompt that changed with every click would lose the chat after a reload.
- **The chat makes at most 6 steps, the last without tools.** The copilot allowed 8, and the ready-made chat has no setting for it.

## Step 5. Add the new files

`ui/src/ai/tools.ts`

```ts
import { McpToolSource, type ToolDefinition, type ToolSource } from "@tensorpass/aiconnect";
import { authorizedFetch } from "../core/client";
import type { DeepPartial } from "../core/reducer";
import { useStore } from "../core/store";
import type { ViewState } from "../core/viewstate";
import { SET_VIEW_STATE } from "./setViewStateTool";

const GET_VIEW_STATE: ToolDefinition = {
  name: "get_view_state",
  description:
    "What the user is looking at now, as JSON. Call it before set_view_state when the request " +
    "refers to the current view, such as 'add Dubai Marina to this chart'.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
  annotations: { readOnlyHint: true },
};

/** `announce: false`: this server needs our login, so no outside connector can use it. */
const data = new McpToolSource("/mcp", "Dubai Estate", { fetch: authorizedFetch, announce: false });

function setViewState(args: Record<string, unknown>): string {
  const { explanation: _explanation, ...patch } = args;
  if (Object.keys(patch).length === 0) throw new Error("Patch is empty: nothing to change");
  const result = useStore.getState().applyCopilotPatch(patch as DeepPartial<ViewState>);
  // Thrown, so the model reads a tool error and can correct itself.
  if (!result.ok) throw new Error(`Patch rejected: ${result.error}`);
  return "The view changed. The user can see it and can undo it.";
}

/** The data tools of the MCP server and the two tools of this page, as one list. */
export const tools: ToolSource = {
  async listTools(options) {
    return [...(await data.listTools(options)), GET_VIEW_STATE, SET_VIEW_STATE];
  },
  async callTool(name, args, options) {
    if (name === GET_VIEW_STATE.name) return JSON.stringify(useStore.getState().state);
    if (name === SET_VIEW_STATE.name) return setViewState(args);
    return data.callTool(name, args, options);
  },
  resume: (name, callId, options) => data.resume(name, callId, options),
};
```

`ui/src/ai/AiAssistant.tsx`

```tsx
import { AiChatPopup, type ChatTurn } from "@tensorpass/aiconnect-react";
import { getSignedInUser } from "../core/auth";
import { useStore } from "../core/store";
import { SYSTEM_PROMPT } from "./systemPrompt";
import { tools } from "./tools";

const SUGGESTIONS = [
  "Which areas grew fastest in the last year?",
  "Compare Dubai Marina and JVC rental yields",
  "Show me the most expensive areas on the map",
];

const TOOL_LABELS = {
  get_metadata: "Checking what the data covers",
  find_entity: "Finding the place",
  get_map_targets: "Finding the places",
  rank_entities: "Ranking",
  get_history: "Reading the history",
  compare: "Comparing",
  get_transactions: "Reading sales",
  get_rental_contracts: "Reading rents",
  get_view_state: "Looking at your view",
  set_view_state: "Changing the view",
};

/** What the assistant changed, with Undo beside it. */
function ViewChange({ turn }: { turn: ChatTurn }) {
  const undo = useStore((s) => s.undo);
  const canUndo = useStore((s) => s.past.length > 0);
  const change = turn.tools.findLast(
    (t) => t.call.name === "set_view_state" && t.result !== null && !t.result.startsWith("Tool error"),
  );
  if (!change) return null;
  const { explanation } = change.call.arguments;
  return (
    <p className="ai-view-change">
      <span>{typeof explanation === "string" ? explanation : "Updated the view."}</span>
      <button type="button" className="btn sm" onClick={undo} disabled={!canUndo}>
        Undo
      </button>
    </p>
  );
}

export function AiAssistant() {
  return (
    <AiChatPopup
      title="Copilot"
      launcherLabel="Ask"
      intro="Ask about the data. Answers come from Dubai Land Department records and run on your own AI account."
      placeholder="Ask about areas, projects, prices…"
      system={SYSTEM_PROMPT}
      tools={tools}
      suggestions={SUGGESTIONS}
      toolLabels={TOOL_LABELS}
      visitor={getSignedInUser()}
      renderToolResults={(turn) => <ViewChange turn={turn} />}
      credit={{}}
    />
  );
}
```

`ui/src/ai/aiConnectTheme.css`

```css
/* The app's own tokens already switch with data-theme, so one block serves both themes. */
:root {
  --aic-font: var(--sans);
  --aic-ink: var(--ink);
  --aic-muted: var(--ink-soft);
  --aic-surface: var(--surface);
  --aic-ground: var(--sunk);
  --aic-border: var(--edge);
  --aic-field-edge: var(--ink-faint);
  --aic-accent: var(--accent);
  --aic-accent-ink: var(--on-accent);
  --aic-focus: var(--focus);
  --aic-danger: var(--bad);
  /* The SDK's cyan marks and focus glow, in the app's accent. */
  --aic-cyan: var(--accent);
  --aic-cyan-soft: color-mix(in srgb, var(--accent) 55%, var(--surface));
  --aic-cyan-faint: color-mix(in srgb, var(--accent) 25%, var(--surface));
  --aic-halo: var(--accent-soft);
}

.ai-view-change {
  display: flex;
  align-items: center;
  gap: 8px;
  margin: 0;
  padding: 6px 8px;
  border-radius: 6px;
  font-size: 12px;
  color: var(--ok);
  background: var(--ok-bg);
}

.ai-view-change span {
  flex: 1;
}
```

`ui/src/ai/callback.ts`

```ts
import { finishSignIn } from "@tensorpass/aiconnect/callback";

void finishSignIn();
```

`ui/aiconnect-callback.html`

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="robots" content="noindex" />
    <title>Signing in</title>
  </head>
  <body>
    <script type="module" src="/src/ai/callback.ts"></script>
  </body>
</html>
```

The callback page matters here: the app rewrites the address bar from its own state, so a sign-in that returned to the app itself could lose its code.

`ui/src/ai/tools.test.ts`

```ts
import { beforeEach, describe, expect, it, vi } from "vitest";
import { setAccessToken, setRefreshToken } from "../core/auth";
import { authorizedFetch } from "../core/client";
import { useStore } from "../core/store";
import { defaultViewState } from "../core/viewstate";
import { tools } from "./tools";

beforeEach(() => {
  useStore.setState({ state: defaultViewState(), past: [], future: [], lastPatchError: null });
  setAccessToken(null);
});

describe("the tools of the page", () => {
  it("reads and changes the view, and the change can be undone", async () => {
    await tools.callTool("set_view_state", { view: "dashboard", explanation: "Shown." });
    expect(JSON.parse(String(await tools.callTool("get_view_state", {}))).view).toBe("dashboard");
    useStore.getState().undo();
    expect(useStore.getState().state).toEqual(defaultViewState());
  });

  it("tells the model why a change was refused, and changes nothing", async () => {
    const before = useStore.getState().state;
    await expect(
      tools.callTool("set_view_state", { dashboard: { metric: "invented" } }),
    ).rejects.toThrow(/dashboard\.metric/);
    await expect(tools.callTool("set_view_state", { explanation: "Nothing" })).rejects.toThrow(/empty/);
    expect(useStore.getState().state).toBe(before);
  });
});

describe("authorizedFetch", () => {
  it("refreshes an expired login once and repeats the request", async () => {
    setAccessToken("old");
    setRefreshToken("refresh");
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(new Response(null, { status: 401 }))
      .mockResolvedValueOnce(Response.json({ access_token: "new" }))
      .mockResolvedValueOnce(new Response("ok"));
    const res = await authorizedFetch("/mcp", { method: "POST", body: "{}" });
    expect(res.status).toBe(200);
    expect(new Headers(fetchMock.mock.calls[2][1]?.headers).get("Authorization")).toBe("Bearer new");
  });
});
```

## Step 6. Change the existing files

```diff
diff --git a/ui/src/App.tsx b/ui/src/App.tsx
index df5bc6b..d1f773b 100644
--- a/ui/src/App.tsx
+++ b/ui/src/App.tsx
@@ -1,5 +1,5 @@
 import { lazy, Suspense, useEffect, useState } from "react";
-import { CopilotDock } from "./copilot/CopilotDock";
+import { AiAssistant } from "./ai/AiAssistant";
 import { login, restoreSession } from "./core/client";
 import { attachHistoryListener, useStore } from "./core/store";
 import { VIEWS, type ViewName } from "./core/viewstate";
@@ -217,7 +217,7 @@ export default function App() {
         </Suspense>
       </main>
 
-      <CopilotDock />
+      <AiAssistant />
     </div>
   );
 }
diff --git a/ui/src/core/auth.ts b/ui/src/core/auth.ts
index 2d96871..50810a9 100644
--- a/ui/src/core/auth.ts
+++ b/ui/src/core/auth.ts
@@ -62,3 +62,19 @@ export function clearTokens(): void {
 export function isAuthenticated(): boolean {
   return accessToken !== null;
 }
+
+/**
+ * Who is signed in, read from the access token's `sub`. Only used to keep one
+ * person's chat from the next one on the same computer; the server never
+ * trusts it.
+ */
+export function getSignedInUser(): string | null {
+  const payload = accessToken?.split(".")[1];
+  if (!payload) return null;
+  try {
+    const { sub } = JSON.parse(atob(payload.replace(/-/g, "+").replace(/_/g, "/"))) as { sub?: unknown };
+    return typeof sub === "string" ? sub : null;
+  } catch {
+    return null;
+  }
+}
diff --git a/ui/src/core/client.ts b/ui/src/core/client.ts
index b73b9d1..f5adbd8 100644
--- a/ui/src/core/client.ts
+++ b/ui/src/core/client.ts
@@ -162,6 +162,22 @@ export async function apiFetch<T>(path: string, init: RequestInit = {}): Promise
   return body as T;
 }
 
+/**
+ * `fetch` for the MCP server: the same login and the same single refresh as
+ * `apiFetch`, but the raw Response, because the MCP client reads the stream.
+ */
+export async function authorizedFetch(url: string | URL, init: RequestInit = {}): Promise<Response> {
+  const attempt = () => {
+    const headers = new Headers(init.headers);
+    const token = getAccessToken();
+    if (token) headers.set("Authorization", `Bearer ${token}`);
+    return fetch(url, { ...init, headers });
+  };
+  const res = await attempt();
+  if (res.status === 401 && getRefreshToken() && (await refreshAccessToken())) return attempt();
+  return res;
+}
+
 export function apiGet<T>(path: string, params: Record<string, QueryValue> = {}): Promise<T> {
   return apiFetch<T>(`${path}${toQueryString(params)}`);
 }
diff --git a/ui/src/main.tsx b/ui/src/main.tsx
index 5dfee4f..fa2c7b0 100644
--- a/ui/src/main.tsx
+++ b/ui/src/main.tsx
@@ -1,9 +1,13 @@
 import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
+import { AiConnect } from "@tensorpass/aiconnect";
+import { AiConnectProvider } from "@tensorpass/aiconnect-react";
 import { StrictMode } from "react";
 import { createRoot } from "react-dom/client";
 import App from "./App";
 import { ApiError } from "./core/client";
+import "@tensorpass/aiconnect-react/styles.css";
 import "./ui/theme.css";
+import "./ai/aiConnectTheme.css";
 
 const queryClient = new QueryClient({
   defaultOptions: {
@@ -22,10 +26,20 @@ const queryClient = new QueryClient({
   },
 });
 
+// The answers run on the visitor's own AI account. No free answers: the app is
+// behind a login, and free answers may be used to train a provider's models.
+const aiClient = new AiConnect({
+  siteKey: import.meta.env.VITE_TENSORPASS_SITE_KEY,
+  freeAnswers: false,
+  signInCallback: "/aiconnect-callback.html",
+});
+
 createRoot(document.getElementById("root")!).render(
   <StrictMode>
     <QueryClientProvider client={queryClient}>
-      <App />
+      <AiConnectProvider client={aiClient} locale="en">
+        <App />
+      </AiConnectProvider>
     </QueryClientProvider>
   </StrictMode>,
 );
diff --git a/ui/vite.config.ts b/ui/vite.config.ts
index e7f3f3c..bd33261 100644
--- a/ui/vite.config.ts
+++ b/ui/vite.config.ts
@@ -60,6 +60,15 @@ export default defineConfig({
       "@": fileURLToPath(new URL("./src", import.meta.url)),
     },
   },
+  build: {
+    rolldownOptions: {
+      input: {
+        main: fileURLToPath(new URL("./index.html", import.meta.url)),
+        // The sign-in popup returns here, so it never loads the whole app.
+        callback: fileURLToPath(new URL("./aiconnect-callback.html", import.meta.url)),
+      },
+    },
+  },
   server: {
     port: 5173,
     proxy: {
@@ -68,6 +77,12 @@ export default defineConfig({
         changeOrigin: true,
         rewrite: (path) => path.replace(/^\/api/, ""),
       },
+      // `localhost`, not 127.0.0.1: the MCP server checks the Host header, and
+      // `localhost:8100` is on its default list while `127.0.0.1:8100` is not.
+      "/mcp": {
+        target: process.env.DXB_MCP_URL ?? "http://localhost:8100",
+        changeOrigin: true,
+      },
       // The copilot streams SSE, so buffering must stay off through the proxy
       // or the answer arrives all at once at the end instead of as it is written.
       "/copilot": {
```

## Step 7. The site key

The owner must do the sign-in. Give them this command with their real domain:

```bash
npx @tensorpass/aiconnect site-key your-domain.example
```

The key starts with `tpk_`. It is public and may be committed. Write it in two files:

- `ui/.env.local`, for development. Git ignores it.
- `ui/.env.production`, for the build. Commit it. The Docker build copies it, so `docker-compose.yml` needs no change.

```bash
VITE_TENSORPASS_SITE_KEY=tpk_...
```

Do not use the root `.env`: neither the Docker build nor Vite reads it.

The key adds "Continue with TensorPass" to the sign-in window. Listing the site in TensorPass's Explore also needs the file `ui/public/.well-known/tensorpass-site.txt` with the line `tensorpass-key=tpk_...`. That is optional, so ask the owner.

## Check it

Run these at the same time, from the folders named:

```bash
cd mcp && uv run ruff format --check . && uv run ruff check . && uv run pytest -q
```

```bash
cd ui && npm run typecheck && npm run lint && npx vitest run && npm run build
```

- Expected on the commit above: 34 tests in `mcp/` and 256 in `ui/`.
- **On Node 26, all the `ui/` tests fail, with or without this change**, because Node's own `localStorage` hides the one in jsdom. Run them with `NODE_OPTIONS=--no-experimental-webstorage npx vitest run`.
- Lint shows one old warning in `components.tsx`.

`CLAUDE.md` also asks for the other suites and for a rebuild of the changed containers (`mcp`, `ui`).

Then try it for real. The owner signs in to the app and to their AI account; never ask for a password or a key.

1. Start the stack and `npm run dev` in `ui/`, then open http://localhost:5173 in Chrome with [AI Wallet](https://chromewebstore.google.com/detail/ai-wallet/gkmgamdkmlidbjfmheeghkcjdofdafge). The built-in browser of Claude has no wallet.
2. Click **Ask**, connect, and ask "Which areas grew fastest in the last year?". The answer must give sample sizes and call the yields gross where it reports them.
3. Ask "Show Dubai Marina and JVC on the map". The map changes, and **Undo** brings the old view back.
4. Ask "Add Business Bay to this chart" on the dashboard. The old areas must stay.
5. Leave the page open until the access token expires, then ask again. It must answer without a new login.
6. Look at the chat in the light and the dark theme, and on a narrow window.

## When something fails

| What you see | Cause |
|---|---|
| 401 from `/mcp` | The token was refused, or `mcp` cannot reach `api`. The MCP log says `Bearer verification failed` in the second case. |
| 403 from `/mcp` | The page's address is not in `DXB_MCP_ALLOWED_ORIGINS` (step 2). |
| 421 from `/mcp` | The `Host` is not in `DXB_MCP_ALLOWED_HOSTS`. In development, the proxy must point to `localhost:8100`, not `127.0.0.1:8100`. |
| 429 from `/mcp` | The nginx limit: 5 requests a second with a burst of 30, shared by everyone behind one address. |
| The chat never offers to answer | No wallet and no signed-in account. This is not a bug. |
| "no TensorPass site key" in the console | Step 7 is not done. |

## Before the app is public

- `ui/src/core/auth.ts` says the refresh token must move from `localStorage` to an `HttpOnly` cookie before the app is reachable from outside. This matters more now: a visitor who signs in with OpenRouter or TensorPass on the page also has that credential in `localStorage`, where any injected script could read it. Visitors with AI Wallet are not affected.
- If a Content-Security-Policy is added, its `connect-src` needs `'self'`, `https://openrouter.ai`, `https://plan.tensorpass.app` and the line that `npx @tensorpass/aiconnect local-sources` prints, as well as the map's own addresses.
- Every tool only reads, so the chat needs no approval cards. If a tool that writes is ever added, read https://tensorpass.app/docs first and turn on `approval`.
- TensorPass publishes skills for coding agents in https://github.com/tensorpass/aiconnect under `integrations/claude-code/skills`. `aiconnect-hardening` has a pen test worth running before launch.
