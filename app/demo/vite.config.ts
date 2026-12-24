import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

/**
 * The real interface on invented films: no engine, no Tauri, nothing on disk.
 * Used for the screenshots in docs/images. Start it with
 * `npx vite --config demo/vite.config.ts`.
 */
const here = (path: string) => fileURLToPath(new URL(path, import.meta.url)).replace(/\\/g, "/");
const BRIDGE = here("../src/lib/bridge.ts");
const DEMO_BRIDGE = here("./bridge.ts");

/** Replaces the functions of lib/bridge that demo/bridge.ts has; the rest stay real. */
function demoBridge(): Plugin {
  const names = [
    ...new Set(
      [here("../src/test/fakeBridge.ts"), DEMO_BRIDGE].flatMap((file) => {
        const text = readFileSync(file, "utf8");
        const start = Math.max(0, text.search(/Partial<typeof Bridge> = \{/));
        return [...text.slice(start).matchAll(/^ {2}(\w+):/gm)].map((match) => match[1]);
      }),
    ),
  ];
  return {
    name: "demo-bridge",
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (!/\/bridge$/.test(source) || !importer || importer.startsWith("\0")) return null;
      const found = await this.resolve(source, importer, { ...options, skipSelf: true });
      return found?.id === BRIDGE ? "\0demo-bridge" : found;
    },
    load(id) {
      if (id !== "\0demo-bridge") return null;
      return [
        `export * from ${JSON.stringify(`${BRIDGE}?real`)};`,
        `import { demoBridge } from ${JSON.stringify(DEMO_BRIDGE)};`,
        ...names.map((name) => `export const ${name} = demoBridge.${name};`),
      ].join("\n");
    },
  };
}

const tauri = here("./tauri.ts");

export default defineConfig({
  root: here("."),
  publicDir: here("../public"),
  plugins: [demoBridge(), react()],
  resolve: {
    alias: {
      "@tauri-apps/api/event": tauri,
      "@tauri-apps/api/app": tauri,
      "@tauri-apps/api/webviewWindow": tauri,
      "@tauri-apps/plugin-dialog": tauri,
      "@tauri-apps/plugin-opener": tauri,
    },
  },
  server: { port: 1430, strictPort: true, fs: { allow: [here("..")] } },
});
