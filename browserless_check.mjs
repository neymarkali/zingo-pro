// Visual check of the deployed Mini App in a Browserless managed browser.
// The browser runs at Browserless, so nothing is downloaded or launched here:
// `puppeteer-core` only speaks CDP to the remote endpoint.
// Token: BROWSERLESS_TOKEN from the environment (empty in .env.example, and
// loaded from the git-ignored .env.local when that file exists).
import puppeteer from "puppeteer-core";
import fs from "node:fs";
import path from "node:path";

try {
  process.loadEnvFile(".env.local");
} catch {
  // no .env.local: the token is expected from the real environment
}

const TOKEN = process.env.BROWSERLESS_TOKEN;
if (!TOKEN) {
  console.error("BROWSERLESS_TOKEN is not set (see .env.example).");
  process.exit(1);
}

// US West endpoint from the Browserless quickstart; EU is production-ams.
const ENDPOINT = "wss://production-sfo.browserless.io";
const URL = process.argv[2] || "https://patient-frost-753bzingo-pro.leithhasan1999.workers.dev";
const OUT = path.join("artifacts", "browserless-check.png");

// Errors from the CDP handshake quote the endpoint URL, token included, so only
// a scrubbed message ever reaches the terminal.
const scrub = (message) => String(message).replace(TOKEN, "***");

try {
  // Same viewport as the phone captures in artifacts/app-*.png.
  const browser = await puppeteer.connect({
    browserWSEndpoint: `${ENDPOINT}?token=${encodeURIComponent(TOKEN)}`,
    defaultViewport: { width: 390, height: 844, deviceScaleFactor: 2 },
  });
  try {
    const page = await browser.newPage();
    const response = await page.goto(URL, { waitUntil: "networkidle2", timeout: 60000 });
    const status = response ? response.status() : 0;
    const title = await page.title();
    // The design renders immediately; show the opening text so a blank page is obvious.
    const body = await page.$eval("body", (el) => el.innerText.trim().slice(0, 120));
    fs.mkdirSync(path.dirname(OUT), { recursive: true });
    await page.screenshot({ path: OUT });
    console.log(`${URL} → HTTP ${status} · title "${title}"`);
    console.log(`body: ${body.replace(/\s+/g, " ")}`);
    console.log(`screenshot: ${OUT}`);
    if (!status || status >= 400) process.exitCode = 1;
  } finally {
    await browser.close();
  }
} catch (e) {
  console.error(`Browserless check failed: ${scrub(e && e.message ? e.message : e)}`);
  process.exitCode = 1;
}
