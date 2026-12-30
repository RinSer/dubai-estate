# dxb-api — read-only analytics API

FastAPI service over the star schema built by `elt/`. Design and the reasoning
behind it: [../docs/API_DESIGN.md](../docs/API_DESIGN.md).

Interactive docs once the stack is up: <http://localhost:8000/docs>

## Run

```bash
docker compose up -d api
```

## Develop

```bash
uv sync
uv run pytest -q
uv run ruff check .
```

All code here is **async** and must never import from `elt/` — see the
sync/async rules in [../CLAUDE.md](../CLAUDE.md).

## Access

Public and read-only: no login and no keys. Why, and what limits abuse instead:
[../docs/API_DESIGN.md](../docs/API_DESIGN.md) §5.
