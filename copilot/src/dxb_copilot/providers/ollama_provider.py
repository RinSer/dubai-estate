"""Ollama provider — a locally-hosted model on the Docker host machine, or a
remote one (Ollama Cloud, or a self-hosted Ollama behind an auth proxy).

Verified against the installed `ollama` package's own `_types.py` rather
than assumed: `Message.ToolCall.Function.arguments` is a `Mapping[str,
Any]` already (unlike OpenAI's, which is a JSON string — no `json.loads`
here). More load-bearing: `Message.ToolCall` has **no id field at all** —
only `function.name`/`function.arguments` — and a tool result is matched
back to its call by **name** (`Message(role="tool", tool_name=...)`), not by
any identifier. `ToolCall.id` is synthesized purely to satisfy the shared
canonical shape (`providers/base.py`) and is never read back out on this
provider's own outgoing translation, which uses `ToolResult.name` instead —
see the fabrication point below for what that means when a model emits two
parallel calls to the same tool name in one turn.

Tool/function-calling support is a property of the specific local model, not
of Ollama itself — sending `tools=[...]` to a non-tool-capable model doesn't
error, it silently ignores them, which here would mean the copilot answers
confidently without ever calling `get_metadata`/`find_entity`. `_ensure_
tool_capable` checks `ollama.show(model).capabilities` once per process (a
locally pulled model's capabilities don't change without a re-pull) and
fails closed with a `ProviderError` rather than let that happen quietly.

**Auth (optional `api_key`).** A bare local daemon has no auth concept at
all — `host` alone is enough. Ollama Cloud (`https://ollama.com`) and a
self-hosted Ollama sitting behind an auth proxy both need a bearer token,
so `api_key`, when set, is passed as `headers={"Authorization": f"Bearer
{api_key}"}` to `AsyncClient`. Verified directly against the installed SDK
(`ollama` 0.6.2)'s `BaseClient.__init__`: it already reads `OLLAMA_API_KEY`
from the environment and fills in the same header itself if the caller
didn't set one —

    api_key = os.getenv('OLLAMA_API_KEY', None)
    if not headers.get('authorization') and api_key:
        headers['authorization'] = f'Bearer {api_key}'

— which is exactly why `headers` is omitted entirely (not passed as `{}`)
when `api_key` is unset here: an empty dict would still satisfy
`headers.get('authorization')`'s falsy check, but omitting the kwarg
altogether is the more obviously-correct way to leave the SDK's own
env-var fallback fully in control. No separate "Ollama Cloud" provider
class exists or is needed — `AsyncClient(host=..., headers=...)` is the
whole mechanism; `config.py` decides whether a key is required based on
whether `host` resolves to `ollama.com`.
"""

from __future__ import annotations

from typing import Any

from ollama import AsyncClient

from .base import (
    CompletionResult,
    Provider,
    ProviderError,
    ToolCall,
    ToolResult,
    ToolSchema,
    Turn,
)

TOOL_CAPABLE_MODELS_HINT = "e.g. llama3.1, qwen2.5, mistral-nemo, firefunction-v2"


def _turn_to_messages(turn: Turn) -> list[dict[str, Any]]:
    if turn.role == "user":
        return [{"role": "user", "content": turn.text or ""}]

    if turn.role == "assistant":
        message: dict[str, Any] = {"role": "assistant", "content": turn.text or ""}
        if turn.tool_calls:
            message["tool_calls"] = [
                {"function": {"name": call.name, "arguments": call.input}}
                for call in turn.tool_calls
            ]
        return [message]

    # role == "tool_results": one message per result, matched back to its
    # call by name (`tool_name`) — Ollama's protocol has no call-id concept.
    return [
        {"role": "tool", "content": r.content, "tool_name": r.name}
        for r in (turn.tool_results or [])
    ]


class OllamaProvider(Provider):
    def __init__(self, *, host: str, model: str, api_key: str = "") -> None:
        self._host = host
        self._model = model
        self._api_key = api_key
        self._capability_checked = False

    async def _ensure_tool_capable(self, client: AsyncClient) -> None:
        # Cached for the process lifetime rather than re-checked per request:
        # a locally pulled model's capabilities are a static property of
        # that model tag, not per-request state.
        if self._capability_checked:
            return
        info = await client.show(self._model)
        capabilities = info.capabilities or []
        if "tools" not in capabilities:
            raise ProviderError(
                f"Model '{self._model}' does not support tool calling "
                f"(capabilities: {capabilities or 'none'}). Pick a tool-capable "
                f"model ({TOOL_CAPABLE_MODELS_HINT}) via DXB_COPILOT_MODEL."
            )
        self._capability_checked = True

    async def complete(
        self, *, system: str, tools: list[ToolSchema], history: list[Turn]
    ) -> CompletionResult:
        ollama_tools = [
            {
                "type": "function",
                "function": {
                    "name": t.name,
                    "description": t.description,
                    "parameters": t.schema,
                },
            }
            for t in tools
        ]
        messages: list[dict[str, Any]] = [{"role": "system", "content": system}]
        for turn in history:
            messages.extend(_turn_to_messages(turn))

        # `headers` is omitted entirely (not `{}`) when no key is set, so the
        # `ollama` SDK's own OLLAMA_API_KEY env-var fallback stays in full
        # control — see this module's docstring.
        if self._api_key:
            client = AsyncClient(
                host=self._host, headers={"Authorization": f"Bearer {self._api_key}"}
            )
        else:
            client = AsyncClient(host=self._host)
        await self._ensure_tool_capable(client)
        response = await client.chat(
            model=self._model, messages=messages, tools=ollama_tools
        )

        message = response.message
        tool_calls = [
            # Synthesized id — see this module's docstring. Nothing on
            # Ollama's own wire protocol carries one; this provider's own
            # outgoing translation above uses ToolResult.name, never this
            # id, specifically so the synthesized value is never mistaken
            # for something Ollama itself can use to disambiguate calls.
            ToolCall(
                id=f"ollama-{i}",
                name=tc.function.name,
                input=dict(tc.function.arguments),
            )
            for i, tc in enumerate(message.tool_calls or [])
        ]
        return CompletionResult(
            text=message.content or "",
            tool_calls=tool_calls,
            stop_reason=response.done_reason or "",
        )
