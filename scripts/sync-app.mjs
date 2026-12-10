/* Copies the Android web interface into ./public/app so the Worker serves it.
   Run this after any change under android-app/www, then deploy the Worker:
     npm run app:publish && npx wrangler deploy
   Every installed phone picks the new interface up on its next launch. */
import { cp, rm, writeFile, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";

const root = process.cwd();
const src = path.join(root, "android-app", "www");
const dst = path.join(root, "public", "app");

if (!existsSync(src)) {
  console.error("missing " + src);
  process.exit(1);
}

await rm(dst, { recursive: true, force: true });
await cp(src, dst, { recursive: true });

// a new value on every publish, so phones never run a cached copy of the interface
const stamp = new Date().toISOString().replace(/[^0-9]/g, "").slice(0, 14);
await writeFile(path.join(dst, "version.json"), JSON.stringify({ v: stamp }) + "\n");

// the live copy never needs the local bootstrap: the APK decides what to run
await rm(path.join(dst, "assets", "boot.js"), { force: true });

// the web copy has no APK of its own, so it must never show an update banner
await writeFile(
  path.join(dst, "assets", "build.js"),
  '/* web copy: no installed APK */\nwindow.ZINGO_BUILD = { code: 0, name: "" };\n'
);

const size = (await readFile(path.join(dst, "assets", "app.js"))).length;
console.log("published public/app  v=" + stamp + "  app.js=" + size + " bytes");
