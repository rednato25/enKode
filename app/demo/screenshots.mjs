/**
 * Takes the screenshots in docs/images from the demo page (invented films).
 *
 *   npm install --no-save playwright-core
 *   node demo/screenshots.mjs             every picture
 *   node demo/screenshots.mjs tests queue only these
 *
 * Needs Google Chrome.
 */
import { mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const OUT = fileURLToPath(new URL("../../docs/images/", import.meta.url));
const only = process.argv.slice(2);

const film = (page, title) => page.locator(".sidebar, aside").getByRole("button", { name: new RegExp(title) }).first().click();
const tab = (page, name) =>
  page.getByRole("navigation", { name: "Film sections" }).getByRole("button", { name: new RegExp(`^${name}`) }).click();
const open = (title, name) => async (page) => {
  await film(page, title);
  await tab(page, name);
};
const settings = (name) => async (page) => {
  await page.getByRole("button", { name: "Settings", exact: true }).click();
  await page.getByRole("tab", { name }).click();
};

const SHOTS = {
  overview: open("Nosferatu", "Overview"),
  video: open("Nosferatu", "Video"),
  tests: open("Nosferatu", "Tests"),
  "settings-encoder": settings("Encoder defaults"),
  "compare-settings": async (page) => {
    await open("Nosferatu", "Tests")(page);
    await page.getByRole("heading", { name: "Compare settings" }).scrollIntoViewIfNeeded();
    await page.locator(".screen-scroll").evaluate((box) => box.scrollTo(0, box.scrollHeight));
  },
  encode: open("The General", "Encode"),
  audio: open("Nosferatu", "Audio"),
  subtitles: open("Nosferatu", "Subtitles"),
  "subtitles-sync": async (page) => {
    await open("Nosferatu", "Subtitles")(page);
    await page.getByRole("button", { name: "Add / check" }).click();
    await page.getByRole("menuitem", { name: "Check sync" }).click();
  },
  mux: open("His Girl Friday", "Mux"),
  final: open("His Girl Friday", "Final"),
  batch: (page) => page.keyboard.press("Control+b"),
  queue: (page) => page.getByRole("button", { name: /queue/i }).first().click(),
  "create-film": async (page) => {
    await page.keyboard.press("Control+n");
    await page.getByRole("button", { name: "Choose files" }).click();
  },
  storage: async (page) => {
    await settings("Paths & engine")(page);
    await page.getByRole("button", { name: /Show disk space/ }).click();
  },
  "settings-paths": settings("Paths & engine"),
  "settings-audio": settings("Audio defaults"),
};

mkdirSync(OUT, { recursive: true });
const server = await createServer({ configFile: fileURLToPath(new URL("./vite.config.ts", import.meta.url)) });
await server.listen();
const browser = await chromium.launch({ channel: "chrome" });
let failed = 0;
for (const [name, go] of Object.entries(SHOTS)) {
  if (only.length && !only.includes(name)) continue;
  const page = await browser.newPage({ viewport: { width: 1400, height: 882 }, deviceScaleFactor: 1.5 });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  try {
    await page.clock.setFixedTime(new Date("2026-12-23T20:30:00"));
    await page.goto("http://localhost:1430/");
    await page.getByRole("navigation", { name: "Film sections" }).waitFor();
    await page.waitForTimeout(400);
    await go(page);
    await page.mouse.move(700, 878);
    await page.evaluate(() => document.activeElement?.blur());
    await page.waitForTimeout(700);
    await page.screenshot({ path: `${OUT}${name}.png` });
    if (errors.length) throw new Error(errors.join("; "));
    console.log(`ok      ${name}`);
  } catch (error) {
    failed += 1;
    console.error(`FAILED  ${name}: ${error.message}`);
  }
  await page.close();
}
await browser.close();
await server.close();
process.exit(failed ? 1 : 0);
