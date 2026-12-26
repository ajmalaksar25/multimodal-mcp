import { tmpdir } from "node:os";
import { join } from "node:path";

// Tool handlers log usage to ~/.multimodal-mcp/usage.jsonl. Disable that
// globally so the suite never writes to the developer's real home; the usage
// tests opt back in with a temp MULTIMODAL_MCP_HOME.
process.env.MULTIMODAL_MCP_NO_USAGE_LOG = "1";

// Hermetic, deterministic model discovery: offline mode makes connectors use
// their bundled catalog (no network), and we force a gemini-only config so a
// developer's real .env (a vertex project, a different default backend) can't
// change which providers are "connected" or introduce routing ambiguity.
process.env.MULTIMODAL_MCP_OFFLINE = "1";
process.env.MULTIMODAL_MCP_HOME = join(tmpdir(), "mmcp-no-such-home");
process.env.GEMINI_API_KEY = "test-dummy-key";
process.env.GCP_PROJECT_ID = "";
process.env.OPENAI_API_KEY = "";
process.env.MULTIMODAL_GOOGLE_BACKEND = "gemini";
