import { readFile, mkdir, writeFile, copyFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";

const html = (await readFile("index.html", "utf8")).replace(
  "en tu servidor local",
  "en el servidor de AudioFlow",
);
const source = await readFile("sites/worker.ts", "utf8");
if (!source.includes('"__AUDIOFLOW_PAGE__"'))
  throw new Error("Missing page marker");
const worker = stripTypeScriptTypes(
  source.replace('"__AUDIOFLOW_PAGE__"', JSON.stringify(html)),
);
const hosting = JSON.parse(await readFile(".openai/hosting.json", "utf8"));
if (!hosting.project_id || hosting.static)
  throw new Error("Expected a registered Worker Site");
await mkdir("dist/server", { recursive: true });
await mkdir("dist/.openai", { recursive: true });
await writeFile("dist/server/index.js", worker);
await copyFile(".openai/hosting.json", "dist/.openai/hosting.json");
console.log("Built Sites Worker and embedded AudioFlow interface.");
