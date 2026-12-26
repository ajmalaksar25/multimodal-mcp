# multimodal-mcp — project guide

MCP server **and** CLI exposing Google Gemini/Vertex (and soon **OpenRouter** + GPT-image) multimodal models — analyze image/audio/video and generate/edit images — for Claude Code and other agents. **Published as `@ajmalaksar/multimodal-mcp` on npm.** It is a build-in-public brand asset; the goal is adoption + more providers.

## Engineering principles (don't violate)

- **Long-term over short-term. No temporary/throwaway solutions — design to scale.** This overrides convenience. When in doubt, build the durable version.
- **Don't hardcode the model list or which model to use.** Models are discovered **live** per provider; the calling LLM chooses from real model cards. Providers are pluggable. (Direction: `docs/0.2.0-dynamic-providers.md`.)
- **Native-first / lightweight.** Node stdlib over dependencies; the bar is **zero new *runtime* deps** (Biome is dev-only). Must build/run on modest hardware.
- **YAGNI + minimal comments** (explain intent/why, never narrate the code).

## Map

- **Next-milestone plan:** `docs/0.2.0-dynamic-providers.md` — dynamic provider registry, routing, cycle budget. **Read it before touching `src/models/registry.ts` or adding a provider.**
- **Resume context:** `HANDOFF.md`.
- Tools `src/tools/*` (thin) → resolve via registry `selectModel` → a `Provider` (`src/providers/types.ts`). Connectors: `GoogleProvider` (`src/providers/google.ts`, registered as `gemini`+`vertex`) over the SDK adapter `src/providers/gemini.ts` → `@google/genai`; `OpenAIProvider` (`src/providers/openai.ts`, native `fetch`, id `openai`). Add a provider = implement `Provider` + `registerProviderFactory` in `src/models/registry.ts` (provider registry + dynamic `listModels` + Q1 routing + retired-model handling; saved lists in `src/models/modelLists.ts`). Provider-neutral data types + cost helpers in `src/models/model.ts`. Shared tool helpers `src/tools/shared.ts`. CLI `src/cli.ts`. Analytics `src/lib/usage.ts` + web dashboard `src/lib/dashboard.ts`. Encrypted creds `src/lib/credentials.ts`. (0.2.0 Phases 1/2a/2b/4 done — dynamic registry + hardening + direct OpenAI + Veo video via `generate_video`/`pollUntil`; Phase 3 budget next. `MULTIMODAL_MCP_OFFLINE=1` forces static catalogs.)

## Workflow

- `pnpm run build` (tsc) · `pnpm test` (vitest) · `pnpm run lint` (Biome). All must pass before commit; CI runs them.
- Release: owner has **passkey-only npm 2FA** (no TOTP) → publish with the `NPM_TOKEN` in the gitignored `.env`: `npm publish "--//registry.npmjs.org/:_authToken=$NPM_TOKEN"`. Version via `npm version patch`. Bump/commit/push/publish **only when asked**.
- Confirm before any commit, push, or publish.
