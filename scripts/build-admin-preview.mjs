/** Development only: fresh temporary artifact, no git provenance or deployment claim. */
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { sealBuild } from "./build-workbench.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const output = await mkdtemp(join(tmpdir(), "workbench-admin-web-"));
await build({ root, base: "/", define: {
  "import.meta.env.VITE_WORKBENCH_MODE": JSON.stringify("enabled"),
  "import.meta.env.VITE_ADMIN_PREVIEW": JSON.stringify("false"),
  "import.meta.env.VITE_CHAT_API_URL": JSON.stringify(""),
}, build: {outDir: output}, logLevel: "warn" });
await sealBuild(output, "0".repeat(40));
console.log(JSON.stringify({directory:output, previewOnly:true, syntheticDataOnly:true,
  next:"python server/scripts/preview-admin.py --web-dir <directory> --ready-out <absolute-ready-file>"},null,2));
