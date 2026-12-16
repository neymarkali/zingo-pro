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

// the web copy has no APK and no second copy to fall back to, so it runs the
// interface from this folder directly (the APK keeps its own bootstrap)
await writeFile(
  path.join(dst, "assets", "boot.js"),
  '/* web copy: run the interface from this folder */\n' +
    '(function () {\n' +
    '  var s = document.createElement("script");\n' +
    '  s.type = "module";\n' +
    '  s.src = "./assets/app.js?v=" + Date.now();\n' +
    '  document.body.appendChild(s);\n' +
    '})();\n'
);

// the web copy has no APK of its own, so it must never show an update banner
await writeFile(
  path.join(dst, "assets", "build.js"),
  '/* web copy: no installed APK */\nwindow.ZINGO_BUILD = { code: 0, name: "" };\n'
);

// the boot file changes with every publish, so give it the stamp: a cached old
// copy can never keep a visitor on an old interface
const htmlPath = path.join(dst, "index.html");
const html = await readFile(htmlPath, "utf8");
let stamped = html.replace(/assets\/boot\.js(\?v=[^"]*)?"/, 'assets/boot.js?v=' + stamp + '"');
stamped = stamped.replace(/assets\/style\.css(\?v=[^"]*)?"/, 'assets/style.css?v=' + stamp + '"');
await writeFile(htmlPath, stamped);

const size = (await readFile(path.join(dst, "assets", "app.js"))).length;
console.log("published public/app  v=" + stamp + "  app.js=" + size + " bytes");
