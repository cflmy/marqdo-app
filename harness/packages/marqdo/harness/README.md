# @marqdo/mqdh-harness

Marqdo Harness product services as one Cordis plugin (host half) plus the `/mqdh` workbench (web half). This package has **no runtime import of an upstream `@deepseek-ai/*` package**: it consumes Cordis services through injection and uses only Node built-ins. That keeps the application independently testable and prevents a second copy of the upstream agent state machine.

## Surface

The left sidebar’s **Marqdo** entry opens the existing workbench in the main panel on its Ecosystem tab. The standalone `/mqdh` URL remains available. Its embedded view uses the same routes and allows framing by its own origin. The embedded workbench follows the shell’s active color scheme. The standalone page follows the browser’s color scheme. The adjacent **Plugins** entry displays the Host inventory with read-only access.

- `src/index.ts` — `mqdh-harness` plugin: provides `mqdhRuntime`, registers six tools, adds one product prompt section.
- `src/web/index.ts` — `mqdh-web` plugin: `/mqdh` page, CSS/JS and same-origin JSON API over `ctx.webServer`.
- `src/core/` — home layout, atomic files, lock, bounded process, safe tar, Observation 1, ValueWire.
- `src/ecosystem/` — trusted Gitea release discovery, download verification, transactional environment install/rollback/cleanup and CLI Tool changes.
- `src/knowledge/` — private collections, import policy, official `marqdo-knowledge` adapter, disclosed locator fallback, exact reads, export.
- `src/execution/` — Analysis 3 parsing, fixed-argv CLI adapter, evidence store and freshness.
- `src/tools/` — `marqdo_find`, `marqdo_read`, `marqdo_check`, `marqdo_program`, `marqdo_ecosystem`, `knowledge_search`.

## Model Experience

The tool descriptions state the authority boundary: `marqdo_find`/`marqdo_read`/`marqdo_check` and `knowledge_search` are static reads; `marqdo_program` and ecosystem mutations require a one-shot user approval. Results carry run ids, Analysis digests and evidence ids so the model can refer to a run instead of repeating it. Large values are not injected into the prompt. Knowledge snippets are marked low-trust in the product prompt; the model receives bounded hits, not the collection.

## Tests

```sh
node --import tsx/esm --test tests/*.test.ts
```

`tests/execution.test.ts` needs `MARQDO_BIN` pointing at a released CLI. `tests/install.test.ts` is network-gated by `MQDH_TEST_INSTALL=1`.

## Known Limitations and Deferred Work

- The web half registers an anonymous same-origin route; it relies on the loopback bind plus Host/Origin fences and does not read DSH session credentials. Remote binds require an explicit trusted-host configuration and an external access-control layer.
- No session-scoped environment pinning yet: evidence records the environment, but an active task would follow a later `current` switch. Gate E07 is PARTIAL.
- Ext package/lock validation is delegated to the CLI at run time; no independent lock parser is maintained here.
- View export binding, reviewed knowledge candidates, knowledge-sharing, multi-tenant and full DSH host-binding PTC are not implemented.
