# multimodal-mcp

**Let Claude Code and other coding agents watch videos, listen to audio, and make images and video.** An MCP server and a CLI on Gemini, Vertex AI, OpenAI and OpenRouter's free models.

Claude reads images, but not video or audio. Give it a screen recording, a meeting or a YouTube link through this server, and a model that takes video looks at it, with its sound, and sends back the answer. There is no `ffmpeg` to install, and your agent's context doesn't fill up with frames.

```text
You:    Something flashes when I press Save. Here's the recording: bug.mp4
Agent:  analyze_video { "video": "/abs/bug.mp4", "fps": 5,
                        "prompt": "Quote any error that appears, with its time." }
        → "Error 1791: disk is full" at 7.6 s
```

## It can look closer

Gemini by default, like many video tools, looks at one frame per second and misses what happens in between. `analyze_video` can look at up to 24 per second, and only at the part that matters:

![A settings page shows a red error for 0.2 seconds. Looking once a second, Gemini answers that no errors appear. Looking 5 times a second, it quotes the error and its time, 7.6 seconds.](https://raw.githubusercontent.com/ajmalaksar25/multimodal-mcp/main/docs/zoom-demo.gif)

| Errors shown for 0.2 seconds | Found |
|---|---|
| Default, 1 frame per second | 1 of 8 |
| `fps: 5` | **8 of 8**, each time right to 0.1 s |

The same result came from all four Gemini models tested, on clean, scripted recordings. At `fps: 5`, a minute of video costs about $0.006 on the default model. See [how it was measured](evals/README.md) and run it yourself.

## Tools

`analyze_video`, `analyze_audio`, `analyze_image`, `generate_image`, `generate_video`, `generate_text`, `list_models`, `get_usage_stats`. Models are listed live, so new ones appear by themselves. A daily spending limit and a confirmation for paid media are built in.

To look before you install, [open it on Glama](https://glama.ai/mcp/servers/ajmalaksar25/multimodal-mcp): you can browse the tools, see its quality score, and test it in the [MCP Inspector](https://glama.ai/mcp/inspector).

**When something else fits better:** if recordings must not leave your computer, use a local tool such as [claude-video](https://github.com/bradautomates/claude-video), which gives Claude still frames and a transcript. If your agent only needs to read screenshots, it can probably do that already. [Where this project is going](docs/direction.md) has more on that.

## Guides

- [Let your coding agent watch a playtest recording](docs/guides/game-bugs.md), for game makers
- [Show Claude Code a screen recording of the bug](docs/guides/screen-recording-bugs.md), for anyone building an app

## Install

You need Node.js 22.2 or later and a [free Gemini key](https://aistudio.google.com/app/apikey).

**In Claude Code**, install the plugin. It asks for the key and adds the tools and a short guide for Claude:

```
/plugin install multimodal --marketplace ajmalaksar25/multimodal-mcp
```

**For other apps and the terminal**, install from npm:

```bash
npm install -g @ajmalaksar/multimodal-mcp   # or: pnpm add -g
multimodal-mcp --help
```

From source:

```bash
git clone https://github.com/ajmalaksar25/multimodal-mcp
cd multimodal-mcp
pnpm install
pnpm run build
node dist/cli.js --help
```

## Credentials

**Easiest — guided `setup`:**

```bash
npx -y @ajmalaksar/multimodal-mcp setup
```

Opens the AI Studio key page in your browser, takes your pasted key, **verifies it works**, stores it encrypted, and prints the line to register the MCP with Claude Code. Run `multimodal-mcp doctor` anytime to see what's configured and re-test connectivity. (Getting a free Gemini key from Google is the one manual step — there's no way to skip it; the Vertex backend avoids the key entirely via `gcloud auth application-default login`.)

Or pick a method manually — environment variables always win over the stored file:

**Option A — `login` (encrypted at rest):**

```bash
multimodal-mcp login        # asks for a provider and its key, stores it encrypted
```

Credentials are written AES-256-GCM encrypted to `~/.multimodal-mcp/credentials.enc`. By default they're sealed with a local key file (`~/.multimodal-mcp/key`, mode `600`) — that prevents accidental leaks (commits, syncs, plaintext config), but the key sits beside the data, so it's leak-prevention rather than protection against someone who can already read your home directory. For **genuine at-rest confidentiality** and a secret you can carry across machines, set a passphrase first — the key is then never written to disk and only the passphrase decrypts:

```bash
export MULTIMODAL_MCP_PASSPHRASE='…'
multimodal-mcp login
```

On Windows the `600` file mode is only weakly enforced, so prefer passphrase mode there — and whenever credentials travel between machines (the local key file doesn't, and shouldn't, travel). Passphrase keys are derived with scrypt (N=2¹⁶); the on-disk format is versioned, so existing stores keep working across upgrades.

**Option B — environment variables / `.env.local`:**

```bash
cp .env.example .env.local   # then fill in the key of one provider, or GCP_PROJECT_ID (vertex)
```

### Which files the tools can reach

An agent can be talked into a tool call by what it reads, so the server checks the paths it is given:

- The analyze tools and `input_images` send a local file only if it is a regular file whose first bytes are those of a supported image, audio or video format. `mime_type` can't turn another file into one of these.
- On Windows, network paths (`\\host\share`) are refused.
- Otherwise any path your user can access is allowed. To limit that, list folders in `MULTIMODAL_MCP_ALLOWED_DIRS`, separated by `;` on Windows and `:` elsewhere:

  ```bash
  export MULTIMODAL_MCP_ALLOWED_DIRS="$HOME/Pictures:$HOME/projects"
  ```

  Local inputs, `input_images` and `output_dir` must then be in one of them, with links followed. The default folders for generated images and videos always work. A network share on this list is allowed.

[SECURITY.md](./SECURITY.md) says what this does and doesn't protect, and how to report a problem.

## Use from an MCP client

These use the credentials saved by `setup` or `login`. To pass a key instead, add `--env GEMINI_API_KEY=...` before the `--`, or an `env` block in JSON. If you used a passphrase, pass `MULTIMODAL_MCP_PASSPHRASE` the same way. Restart the client after changing a saved key.

**Claude Code**, for all your projects, if you didn't install the plugin:

```bash
claude mcp add --scope user multimodal -- npx -y @ajmalaksar/multimodal-mcp serve
```

For one project, use `--scope project`, which writes the project's `.mcp.json`.

**Codex** (saved in `~/.codex/config.toml`):

```bash
codex mcp add multimodal -- npx -y @ajmalaksar/multimodal-mcp serve
```

**Apps that take `mcpServers` JSON**, such as Claude Desktop (`claude_desktop_config.json`) or a project `.mcp.json`:

```json
{
  "mcpServers": {
    "multimodal": {
      "command": "/absolute/path/to/node",
      "args": ["/absolute/path/to/@ajmalaksar/multimodal-mcp/dist/cli.js", "serve"]
    }
  }
}
```

An app started from the Dock or the Start menu may not have your shell's `PATH`, so give it absolute paths. After `npm install -g @ajmalaksar/multimodal-mcp`, `command -v node` (Windows: `where node`) prints the first one, and `npm root -g` prints the folder that holds `@ajmalaksar`. In JSON, write Windows paths with `\\` or `/`. From a source checkout, point at its `dist/cli.js`.

## CLI

```bash
multimodal-mcp setup            # guided first-run (open key page, paste, verify, store)
multimodal-mcp doctor           # show configured creds + test connectivity
multimodal-mcp models [--capability c] [--provider p] [--refresh] [--json]
multimodal-mcp text "explain this error" [--model m] [--provider p]
multimodal-mcp analyze ./screenshot.png [--prompt "what's broken?"] [--provider p]
multimodal-mcp analyze before.png after.png --prompt "what changed?"       # several files
multimodal-mcp analyze "https://youtu.be/VIDEO_ID" --prompt "summarize"
multimodal-mcp generate "a red bicycle, studio lighting" --out ./assets --aspect 16:9
multimodal-mcp generate "make the sky purple" --ref ./photo.png            # image-to-image
multimodal-mcp generate "logo, transparent bg" --model gemini-3-pro-image --confirm-paid
multimodal-mcp video "waves at dusk" --duration 4 --confirm-paid           # takes minutes
multimodal-mcp stats [--since 2026-06-01] [--until 2026-06-30] [--by-day] [--json]
multimodal-mcp dashboard --open                            # live usage web UI on localhost
multimodal-mcp serve            # run the MCP server over stdio
multimodal-mcp login | logout   # manage stored credentials
```

`analyze` picks image/audio/video by the first file's extension (a YouTube link is video). `generate` saves files and prints their absolute paths. Repeat `--ref` to pass multiple reference images. `--provider` takes `gemini`, `vertex`, `openai` or `openrouter`; `--backend` is its older name. `stats` summarizes local usage.

## Tools

| Tool | Purpose |
|---|---|
| `list_models` | Without arguments: which providers are connected and the default model of each tool. With `capability` or `query`: the matching models with prices. Also takes `provider`, `include_paid` and `refresh`. See [Model lists](#model-lists). |
| `generate_text` | Generate text. Defaults to a cheap text-capable model; accepts `model`, `system`, `temperature`, `max_output_tokens`, `provider`. |
| `analyze_audio` | Transcribe or analyze audio (mp3, ogg, opus, wav, flac, aiff, aac, m4a). Files ≤18 MB go inline; larger ones go through the Gemini Files API, which Vertex AI doesn't have, and are deleted from it after the answer. Override the default transcription prompt as needed. |
| `analyze_image` | Describe or analyze images (jpg, png, webp, gif, heic, heif). Default prompt is a thorough description; override for OCR, design critique, screenshot debugging, chart reading, etc. |
| `analyze_video` | Describe or analyze video (mp4, mov, webm, mpeg, avi, wmv, flv, 3gp), with a 15-min processing-poll timeout. Default prompt is a scene-by-scene description with `[MM:SS]` timestamps + summary. |
| `generate_image` | Generate or edit images with Gemini (Nano Banana) or OpenAI (GPT Image). Text-to-image by default; pass `input_images` for image-to-image editing/composition. Gemini takes `aspect_ratio` / `image_size` (best on the Pro models); OpenAI takes `size`, `n`, `quality`, `background` and `output_format`. `preview: true` also returns a small copy of the picture, for agents that can see images. Cheap default `gemini-3.1-flash-lite-image`: it makes 1K images and, on Vertex AI, needs the `global` location. Paid models, and models without a known price, require `confirm_paid: true`. Saves to `~/.multimodal-mcp/images/` (or `output_dir`) and returns absolute paths. |
| `generate_video` | Generate a video from a prompt and optional images, with Gemini Omni (AI Studio) or Veo (Vertex AI). The call lasts until the video is ready (30 seconds to several minutes). Always paid, so it needs `confirm_paid: true`. Saves to `~/.multimodal-mcp/videos/` (or `output_dir`). |
| `get_usage_stats` | Summarize locally-logged usage — call counts, token totals, and estimated cost (paid-tier rates) grouped by model, tool, and backend. Optional `since` / `until` ISO date filters. Reads `~/.multimodal-mcp/usage.jsonl`. |

### Files, URLs and YouTube

`image`, `audio` and `video` take a local path, an http(s) URL or a YouTube link, or an array of them to ask one question about several:

```jsonc
analyze_image { "image": ["/abs/before.png", "https://example.com/after.png"], "prompt": "What changed?" }
analyze_video { "video": "https://www.youtube.com/watch?v=VIDEO_ID" }
```

URLs are passed to the provider, which fetches them; nothing is downloaded on your machine. The type comes from the extension in the URL's path, so pass `mime_type` for a URL without one. It must be an image, audio or video type, and applies to every file in the call. Google's limits, as documented on 2026-12-26 (the API's own error is returned when one is hit):

| | Gemini (AI Studio) | Vertex AI |
|---|---|---|
| http(s) URL | public or signed, up to 15 MB per file ([docs](https://ai.google.dev/gemini-api/docs/file-input-methods)) | public, up to 15 MiB per file ([docs](https://docs.cloud.google.com/vertex-ai/generative-ai/docs/multimodal/video-understanding)) |
| YouTube | public videos only (preview); 10 per request; free tier 8 hours a day ([docs](https://ai.google.dev/gemini-api/docs/video-understanding)) | public or your own; 1 per request |

Local files share the 18 MB inline allowance; the rest go through the Files API (AI Studio only).

### Cost of each call

The generate and analyze tools return `cost_usd` and the token counts in `structuredContent`, plus a second content block such as `cost_usd: 0.000442 (1000 input + 100 output tokens)`; the answer stays in the first block. The CLI prints the answer to stdout and the cost line to stderr. It is computed from the token counts the API returns and the price tables in [`src/providers/google.ts`](./src/providers/google.ts) and [`openai.ts`](./src/providers/openai.ts) (paid Standard tier list prices; on the free tier you pay nothing). When a model or price isn't in the table, `cost_usd` is left out and `cost_note` says the price is unknown.

While a slow call runs, such as a video, the server sends a progress update every 10 seconds to apps that ask for them, so they don't give up on it.

Every model-invoking tool also accepts a `provider` arg (`gemini`, `vertex`, `openai` or `openrouter`; `backend` is its older name), and logs one usage record per call (see [Usage analytics](#usage-analytics)). Overloads and brief server errors (such as `429` and `503`) are retried automatically with exponential backoff, except for Gemini Omni video, where a retry could be billed twice.

## Providers

Each call runs on one provider, chosen with `provider` or with a qualified model id such as `openai:gpt-6-luna`. The default is the Google backend in `MULTIMODAL_GOOGLE_BACKEND`, or another connected provider when that one isn't set up; set `MULTIMODAL_DEFAULT_PROVIDER` to choose it yourself. When two connected providers serve the same model id, the call returns an error that lists the qualified ids:

- **`gemini`** (default) — Google AI Studio, authenticated with `GEMINI_API_KEY`.
- **`vertex`** — Vertex AI on Google Cloud, using `GCP_PROJECT_ID` (+ optional `GCP_LOCATION`, default `global`) and Application Default Credentials (`gcloud auth application-default login`, or `GOOGLE_APPLICATION_CREDENTIALS` pointing at a service-account JSON).
- **`openai`** — text, image analysis and image generation, authenticated with `OPENAI_API_KEY`.
- **`openrouter`** — text and image analysis with [OpenRouter](https://openrouter.ai)'s free models, authenticated with `OPENROUTER_API_KEY`. See [OpenRouter](#openrouter-free-models).

The same Gemini model ids work on `gemini` and `vertex`; choose `vertex` to bill and quota through your Google Cloud project.

### OpenRouter: free models

With a free OpenRouter account and [key](https://openrouter.ai/settings/keys) you can generate text and analyze images without paying. This server calls only OpenRouter's free models: any other model is refused, and every request also tells OpenRouter to charge nothing. Free calls run even when `DAILY_BUDGET_USD` is used up.

- **Default model:** `openrouter/free`, which hands each call to one of the free models. The answer names the one that was used. To always get the same one, pass its id as `model`.
- **Busy models:** free models are often overloaded. A busy one is tried again, up to four times, and the default can then get another model. A call can still fail at busy times; try it again later.
- **Limits**, as documented on 2026-12-31: 20 requests a minute and 50 a day, or 1,000 a day once you have ever bought 10 credits ([docs](https://openrouter.ai/docs/api/reference/limits)).
- **Privacy:** some free models are hosted by companies that may keep your prompts and files or train on them. Your [privacy settings](https://openrouter.ai/settings/privacy) decide which ones may be used, so don't send anything confidential. If they leave no host for a model, the call fails with OpenRouter's message.
- **No audio or video:** OpenRouter takes those only from accounts with a paid balance ($0.50 and $1 on 2026-12-31), even for its free models. No free model makes images or videos either. Those tools use another connected provider.

### Model lists

The server asks each connected provider which models your account can use, so new models appear and retired ones go without an update. When you name no model, it takes the newest cheap one on offer for the job. Each provider's answer is saved in `~/.multimodal-mcp/models/` (about 10 KB) and shared by every session on the computer: a list older than a day is still used at once and renewed in the background, and a new key gets a new list. The file holds model names and a hash that tells keys apart, never the key. To ask right away, use `list_models` with `refresh: true` or `multimodal-mcp models --refresh`.

If a provider can't be reached, the last list is used, or else a small built-in one. If a model is retired between two readings, the call fails with the id of the model to use instead.

## Usage analytics

Every model-invoking call appends one JSON line to `~/.multimodal-mcp/usage.jsonl` — timestamp, tool, model, backend, token counts (thinking tokens count as output), and the cost at paid-tier rates (absent when the price is unknown). No prompt text, file paths, or credentials are ever recorded. View it with `multimodal-mcp stats` (or the `get_usage_stats` tool):

```bash
multimodal-mcp stats                          # totals + per-model / per-tool / per-backend
multimodal-mcp stats --by-day                  # add a per-day breakdown
multimodal-mcp stats --since 2026-06-01 --json
multimodal-mcp dashboard --open                # live web UI (localhost, auto-refreshes)
```

![The usage dashboard, with sample data: calls, tokens and estimated cost by day and by model](https://raw.githubusercontent.com/ajmalaksar25/multimodal-mcp/main/docs/dashboard.png)

`dashboard` serves a single self-contained page (no framework/build/CDN — just `node:http`) on `127.0.0.1` that visualizes the same data over time; it stays up until Ctrl+C. It answers only when opened as `127.0.0.1` or `localhost`.

Set `MULTIMODAL_MCP_NO_USAGE_LOG=1` to turn logging off. The file is append-only and safe to delete at any time to reset stats. Costs are estimates only — see the per-model prices in `src/providers/google.ts` and `openai.ts` (also shown in `multimodal-mcp models`).

**Budget guard:** set `DAILY_BUDGET_USD` and any model-invoking tool/CLI call is refused once today's estimated spend (UTC) reaches it. Unset by default (no limit); a value that isn't a number refuses every call.

- Every process that uses the same `~/.multimodal-mcp` shares one total. A call in progress counts at a high estimate until its cost is known, so near the limit a second call at the same time may be asked to wait. If the server is stopped during a call, or the call fails after the provider took it, that estimate counts until the day ends.
- A model with no known price is refused while a budget is set.
- The total is kept in `~/.multimodal-mcp/spend-<date>.jsonl`, which holds amounts only. It is also kept with usage logging off, and deleting `usage.jsonl` doesn't reset it.
- A call that starts under the budget can end above it, and prices are estimates. Set a limit at the provider too.

## Environment

| Variable | Backend | Notes |
|---|---|---|
| `GEMINI_API_KEY` | gemini | https://aistudio.google.com/app/apikey |
| `GCP_PROJECT_ID` | vertex | Your Google Cloud project id |
| `GCP_LOCATION` | vertex | Region; defaults to `global` |
| `GOOGLE_APPLICATION_CREDENTIALS` | vertex | Service-account JSON path, or use `gcloud auth application-default login` |
| `OPENAI_API_KEY` | openai | https://platform.openai.com/api-keys |
| `OPENROUTER_API_KEY` | openrouter | https://openrouter.ai/settings/keys |
| `OPENAI_BASE_URL` | openai | Another OpenAI-compatible address (optional) |
| `MULTIMODAL_DEFAULT_PROVIDER` | — | Default provider: `gemini`, `vertex`, `openai` or `openrouter` |
| `MULTIMODAL_GOOGLE_BACKEND` | — | Default Google backend: `gemini` (default) or `vertex` |
| `MULTIMODAL_MCP_PASSPHRASE` | — | Passphrase to encrypt/decrypt the stored credentials (optional) |
| `MULTIMODAL_MCP_HOME` | — | Folder for credentials, model lists, the usage log and the daily spend (default `~/.multimodal-mcp`) |
| `MULTIMODAL_MCP_OUTPUT_DIR` | — | Root for generated images and videos (default `~/.multimodal-mcp`) |
| `MULTIMODAL_MCP_ALLOWED_DIRS` | — | Folders the tools may read from and write to (default: any local path). See [Which files the tools can reach](#which-files-the-tools-can-reach) |
| `MULTIMODAL_MCP_NO_USAGE_LOG` | — | Set to `1` to disable local usage logging |
| `MULTIMODAL_MCP_OFFLINE` | — | Set to `1` to use the built-in model lists instead of asking the providers |
| `DAILY_BUDGET_USD` | — | Refuse model calls once today's estimated spend (UTC) reaches this, and models with no known price |

## Roadmap

| M | Scope | Status |
|---|---|---|
| M0 | Scaffold + `list_models` + `generate_text` | ✓ |
| M1a | `analyze_audio` (inline + Files API for large files) | ✓ |
| M1b | `analyze_image` (inline + Files API for large files) | ✓ |
| M1c | `analyze_video` (sync, short clips, Files API for long ones) | ✓ |
| M2 | Progress updates for slow calls | ✓ |
| M2+ | Background jobs, once MCP's own standard for them (tasks) is stable | |
| M3 | `generate_image` (Nano Banana family) + paid-gating | ✓ |
| M3+ | image-to-image / reference (`input_images`), aspect ratio & size | ✓ |
| M3+ | `generate_video` (Gemini Omni, Veo) | ✓ |
| M3+ | budget enforcement (`DAILY_BUDGET_USD`) | ✓ |
| M4 | Vertex AI backend (Gemini models) | ✓ |
| M5 | OpenAI as a provider + live model lists | ✓ |
| M5+ | OpenRouter as a provider (free models) | ✓ |
| M6− | Usage logging + `stats` CLI / `get_usage_stats` tool + budget guard + web `dashboard` | ✓ |
| M6 | Ink TUI (`config`, `models`, `jobs`, `usage`) | |
| M7 | Public release (npm, MCP Registry) | ✓ |

## Development

```bash
pnpm run dev         # run the MCP server via tsx (stdio)
pnpm test            # vitest
pnpm run lint        # Biome
pnpm run typecheck   # tsc --noEmit
pnpm run build       # tsc → dist/
```

To check against the real API with a configured key, run the CLI from source, e.g. `pnpm exec tsx src/cli.ts text "say hi"`.

## License

MIT — see [LICENSE](./LICENSE).
