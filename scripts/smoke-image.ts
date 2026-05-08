// Live smoke test for generate_image. Run with: pnpm tsx scripts/smoke-image.ts
// Burns API quota (one Nano Banana call ~$0 on free tier).
import { handleGenerateImage } from "../src/tools/generateImage.js";

const result = await handleGenerateImage({
  prompt:
    "A single red apple on a clean wooden table, soft natural light, photorealistic, square crop.",
});

if (result.isError) {
  console.error("FAILED:");
  console.error(result.content[0]?.text);
  process.exit(1);
}

console.log("OK");
console.log(JSON.stringify(result.structuredContent, null, 2));
