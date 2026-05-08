// Local smoke test: verifies the env loader, registry, and Gemini client
// all wire up. Run with: pnpm tsx scripts/smoke.ts
import { handleListModels } from "../src/tools/listModels.js";
import { handleGenerateText } from "../src/tools/generateText.js";

async function main(): Promise<void> {
  console.log("--- list_models (default) ---");
  const list = await handleListModels({});
  const payload = JSON.parse(list.content[0]?.text ?? "{}");
  console.log(`  ${payload.count} models in registry`);
  for (const m of payload.models) {
    console.log(`  - ${m.id} [${m.provider}, ${m.costTier}]`);
  }

  console.log("\n--- generate_text (default model, gemini-2.5-flash) ---");
  const result = await handleGenerateText({
    prompt: "Reply with exactly: pong",
    max_output_tokens: 256,
  });
  console.log(`  text: ${JSON.stringify(result.content[0]?.text)}`);
  console.log(`  model: ${result.structuredContent?.model}`);
  console.log(`  usage: ${JSON.stringify(result.structuredContent?.usage)}`);

  console.log("\n--- generate_text (explicit gemini-2.5-pro override) ---");
  const result2 = await handleGenerateText({
    prompt: "Reply with exactly: pong",
    model: "gemini-2.5-pro",
    max_output_tokens: 256,
  });
  console.log(`  text: ${JSON.stringify(result2.content[0]?.text)}`);
  console.log(`  model: ${result2.structuredContent?.model}`);
  console.log(`  usage: ${JSON.stringify(result2.structuredContent?.usage)}`);
}

main().catch((err) => {
  console.error("smoke failed:", err);
  process.exit(1);
});
