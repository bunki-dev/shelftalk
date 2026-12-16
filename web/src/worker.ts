// Runs ShelfTalk's Python (planner, guarded SQLite warehouse, LLM agent) in a Web Worker with Pyodide.

// Try several CDNs: a single mirror being unreachable from a visitor's
// browser used to kill the whole demo. npm layout has no /full/ prefix.
const PYODIDE_URLS = [
  "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/",
  "https://cdn.jsdelivr.net/npm/pyodide@314.0.8/",
  "https://unpkg.com/pyodide@314.0.8/",
];
const BUNDLE_URL = `${import.meta.env.BASE_URL}data/shelftalk.zip?v=${import.meta.env.VITE_BUNDLE_VERSION ?? "dev"}`;
const APP_DIR = "/home/pyodide/app";

interface Pyodide {
  loadPackage(names: string[]): Promise<void>;
  unpackArchive(buffer: ArrayBuffer, format: string, options: { extractDir: string }): void;
  runPython(code: string): unknown;
  runPythonAsync(code: string): Promise<unknown>;
  globals: { set(name: string, value: unknown): void };
}

type Request = { id: number; method: "ready" | "ask"; args: unknown[] };

const ctx = self as unknown as {
  postMessage(message: unknown): void;
  onmessage: ((event: MessageEvent<Request>) => void) | null;
};
const progress = (text: string) => ctx.postMessage({ type: "progress", text });

async function boot(): Promise<{ py: Pyodide; info: unknown }> {
  progress("Loading the Python runtime (first visit only)…");
  let py: Pyodide | null = null;
  let lastError: unknown = null;
  for (const url of PYODIDE_URLS) {
    try {
      const { loadPyodide } = await import(/* @vite-ignore */ `${url}pyodide.mjs`);
      py = await loadPyodide({ indexURL: url });
      break;
    } catch (e) {
      lastError = e;
      progress("That mirror didn't answer; trying another…");
    }
  }
  if (!py) throw lastError instanceof Error ? lastError : new Error("Couldn't load the Python runtime.");
  progress("Loading SQLite and YAML…");
  await py.loadPackage(["pyyaml"]);
  // SQLite is part of the standard library in current Pyodide; older releases ship it separately.
  try {
    py.runPython("import sqlite3");
  } catch {
    await py.loadPackage(["sqlite3"]);
  }
  progress("Stocking the shelves: 220,000 rows of sales…");
  const res = await fetch(BUNDLE_URL);
  if (!res.ok) throw new Error(`Couldn't download the warehouse (${res.status}).`);
  py.unpackArchive(await res.arrayBuffer(), "zip", { extractDir: APP_DIR });
  const info = py.runPython(
    `import sys; sys.path.insert(0, "${APP_DIR}"); import shelftalk.browser as st; st.init("${APP_DIR}/shelftalk.db")`,
  );
  return { py, info: JSON.parse(String(info)) };
}

const booted = boot();

ctx.onmessage = async (event: MessageEvent<Request>) => {
  const { id, method, args } = event.data;
  try {
    const { py, info } = await booted;
    if (method === "ready") {
      ctx.postMessage({ type: "result", id, result: info });
      return;
    }
    py.globals.set("_q", args[0]);
    py.globals.set("_settings", JSON.stringify(args[1] ?? {}));
    const out = await py.runPythonAsync("await st.ask(_q, _settings)");
    ctx.postMessage({ type: "result", id, result: JSON.parse(String(out)) });
  } catch (e) {
    ctx.postMessage({ type: "result", id, error: (e as Error).message ?? String(e) });
  }
};
