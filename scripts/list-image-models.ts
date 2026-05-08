import { GoogleGenAI } from "@google/genai";
import { requireGeminiKey } from "../src/lib/env.js";

const ai = new GoogleGenAI({ apiKey: requireGeminiKey() });
const pager = await ai.models.list();
const out: Array<{ name?: string; actions?: string[] }> = [];
for await (const m of pager) {
  const name = m.name ?? "";
  const actions = m.supportedActions ?? [];
  if (
    name.includes("image") ||
    name.includes("imagen") ||
    name.includes("nano") ||
    actions.includes("generateImages") ||
    actions.includes("predict")
  ) {
    out.push({ name, actions });
  }
}
console.log(JSON.stringify(out, null, 2));
