import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import type { Plugin, ViteDevServer } from "vite";
import { loadSiteTiles } from "./src/core/sites/buildSiteTiles";
import type { SiteTiles } from "./src/core/sites/buildSiteTiles";

const MODULE_ID = "virtual:site-tiles";
const RESOLVED_ID = `\0${MODULE_ID}`;
const DEV_PREFIX = "/@site-tiles";

/** Every `.json` file in `dir`, by name in name order, with its text. */
function readSiteFiles(dir: string): { name: string; text: string }[] {
  return readdirSync(dir)
    .filter((name) => name.endsWith(".json"))
    .sort()
    .map((name) => ({ name, text: readFileSync(join(dir, name), "utf8") }));
}

/** The source of a module whose default export is a manifest with these values (JS expressions). */
function manifestModule(index: string, cells: [string, string][]): string {
  const entries = cells.map(([cell, url]) => `${JSON.stringify(cell)}: ${url}`).join(", ");
  return `export default { index: ${index}, cells: { ${entries} } };\n`;
}

/**
 * Builds the site tiles from `sites/*.json` and exports where they are as `virtual:site-tiles`, a
 * TileManifest. `vite build` emits each tile and the index as a hashed asset and the manifest
 * holds their URLs. `vite` (and Vitest) serves them from memory under `/@site-tiles/`, rebuilt
 * when a file under `sites/` changes. Bad site data fails the build, and answers 500 in dev.
 */
export function siteTiles(): Plugin {
  let sitesDir = "sites";
  let command: "build" | "serve" = "serve";
  // Serve mode: the one result the virtual module and the middleware share, until a file changes.
  let cached: { tiles: SiteTiles } | { error: unknown } | undefined;
  // Build mode: the emitted files' reference ids.
  let emitted: { index: string; cells: [string, string][] } | undefined;

  function current(): { tiles: SiteTiles } | { error: unknown } {
    if (cached === undefined) {
      try {
        cached = { tiles: loadSiteTiles(readSiteFiles(sitesDir)) };
      } catch (error) {
        cached = { error };
      }
    }
    return cached;
  }

  function serve(server: ViteDevServer): void {
    server.watcher.on("all", (_event, file) => {
      const path = relative(sitesDir, file);
      if (path.startsWith("..") || path.includes(sep) || !path.endsWith(".json")) return;
      cached = undefined;
      for (const environment of Object.values(server.environments)) {
        const mod = environment.moduleGraph.getModuleById(RESOLVED_ID);
        if (mod !== undefined) environment.moduleGraph.invalidateModule(mod);
      }
      server.ws.send({ type: "full-reload" });
    });

    server.middlewares.use(DEV_PREFIX, (req, res) => {
      const result = current();
      if ("error" in result) {
        res.statusCode = 500;
        res.setHeader("Content-Type", "text/plain; charset=utf-8");
        res.end(result.error instanceof Error ? result.error.message : String(result.error));
        return;
      }
      const name = /^\/([^/?]+)\.json(?:\?|$)/.exec(req.url ?? "")?.[1];
      const { tiles, index } = result.tiles;
      const body = name === "index" ? index : name !== undefined && Object.hasOwn(tiles, name) ? tiles[name] : undefined;
      if (body === undefined) {
        res.statusCode = 404;
        res.end();
        return;
      }
      res.setHeader("Content-Type", "application/json");
      res.setHeader("Cache-Control", "no-cache");
      res.end(JSON.stringify(body));
    });
  }

  return {
    name: "site-tiles",
    configResolved(config) {
      sitesDir = resolve(config.root, "sites");
      command = config.command;
    },
    buildStart() {
      if (command !== "build") return;
      const files = readSiteFiles(sitesDir);
      for (const { name } of files) this.addWatchFile(join(sitesDir, name));
      const { tiles, index } = loadSiteTiles(files);
      const emit = (name: string, json: unknown): string =>
        this.emitFile({ type: "asset", name, source: JSON.stringify(json) });
      emitted = {
        index: emit("site-index.json", index),
        cells: Object.entries(tiles).map(([cell, tile]): [string, string] => [cell, emit(`sites-${cell}.json`, tile)]),
      };
    },
    configureServer: serve,
    resolveId(id) {
      return id === MODULE_ID ? RESOLVED_ID : undefined;
    },
    load(id) {
      if (id !== RESOLVED_ID) return undefined;
      if (command === "build") {
        if (emitted === undefined) throw new Error("site tiles were not emitted");
        // Vite's asset plugin turns each reference into the file's URL, resolved against `base`.
        const url = (ref: string): string => `import.meta.ROLLDOWN_FILE_URL_${ref}`;
        return manifestModule(
          url(emitted.index),
          emitted.cells.map(([cell, ref]) => [cell, url(ref)]),
        );
      }
      const result = current();
      if ("error" in result) throw result.error;
      const path = (name: string): string => JSON.stringify(`${DEV_PREFIX}/${name}.json`);
      return manifestModule(
        path("index"),
        Object.keys(result.tiles.tiles).map((cell) => [cell, path(cell)]),
      );
    },
  };
}
