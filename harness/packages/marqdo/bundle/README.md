# @marqdo/mqdh-bundle

The single Marqdo Harness product composition. It declares `dsh.bundle.patch` and has no runtime behavior of its own.

## Layers

`cordis.patch.yml` applies after `@deepseek-ai/dsh-base` and `@deepseek-ai/dsh-web-app` and:

- disables the default DSH Node PTC preset;
- keeps the DSH Plugins page and `plugin-manager` service with `allowPackageInstall: false`, so users can enable, disable and configure shipped bundles but cannot install or remove arbitrary packages; the model tool `tool-plugin-manager` stays disabled;
- disables DeepSeek session-log contribution, OTel session telemetry and message-feedback upload;
- disables default web search/fetch providers;
- sets the Marqdo Harness product persona;
- inserts `mqdh-harness` and `mqdh-web`.

The `mqdh` profile is materialised by `scripts/mqdh.mjs` with the ordered bundle list `dsh-base`, `dsh-web-app`, `dsh-cflmy-wiki`, `@marqdo/mqdh-bundle`. The CFLMY Wiki plugin is the official knowledge entry; its content stays outside this repository.

## Model Experience

The bundle contributes one system-prompt prefix and no tool schemas of its own. Tools come from `@marqdo/mqdh-harness`; the disabled Node PTC preset removes the default `run_code` model entry so document execution has a single entry.

## Known Limitations and Deferred Work

- Recommendation rows remain disabled until their catalog and update flow are part of the product; the package manager is unavailable for install/remove by policy.
- The bundle is not a public npm package and is resolved from the product profile; do not install it as a general-purpose DSH plugin.
- Product-specific UI is a webserver route, not a client plugin; it does not participate in the DSH SPA navigation.
