// Tool handlers now log usage to ~/.multimodal-mcp/usage.jsonl. Disable that
// globally so the suite never writes to the developer's real home; the usage
// tests opt back in with a temp MULTIMODAL_MCP_HOME.
process.env.MULTIMODAL_MCP_NO_USAGE_LOG = "1";
