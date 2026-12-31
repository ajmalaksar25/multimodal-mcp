import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.MULTIMODAL_MCP_NO_USAGE_LOG = "1";

process.env.MULTIMODAL_MCP_OFFLINE = "1";
process.env.MULTIMODAL_MCP_HOME = join(tmpdir(), "mmcp-no-such-home");
process.env.GEMINI_API_KEY = "test-dummy-key";
process.env.GCP_PROJECT_ID = "";
process.env.OPENAI_API_KEY = "";
process.env.OPENROUTER_API_KEY = "";
process.env.MULTIMODAL_GOOGLE_BACKEND = "gemini";
