import { cp, mkdir, rm, access } from "node:fs/promises";
import { resolve } from "node:path";

const root = process.cwd();
const output = resolve(root, "www");
const required = ["index.html", "styles.css", "app.js", "config.js"];
for (const file of required) {
  try {
    await access(resolve(root, file));
  } catch {
    throw new Error(`Required LekhaNova web file is missing: ${file}`);
  }
}

await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });

for (const file of [
  "index.html",
  "styles.css",
  "app.js",
  "config.js",
  "pwa.js",
  "service-worker.js",
  "manifest.webmanifest"
]) {
  try {
    await cp(resolve(root, file), resolve(output, file));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

await cp(resolve(root, "icons"), resolve(output, "icons"), { recursive: true });
console.log("LekhaNova web assets prepared for the Android app.");
