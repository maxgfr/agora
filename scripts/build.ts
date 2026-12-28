/**
 * Production build: Bun.build on the HTML entrypoint, hashed assets, relative
 * paths (the site works under any base), CSP + security metas injected into the
 * page, the signature-checking worker as its own hashed script, and a
 * generated service worker that precaches every hashed asset.
 *
 * The build fails if the resulting page contains an inline script or a
 * reference to an external origin.
 */
import { createHash } from "node:crypto";
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "..");
/** The released version, shown in the app. */
const pkg = JSON.parse(await readFile(join(ROOT, "package.json"), "utf8")) as { version: string };

export const CSP = [
  "default-src 'none'",
  // No eval, no inline script. 'wasm-unsafe-eval' lets pqbox compile its WebAssembly module
  // (it allows WebAssembly compilation only, not eval or new Function).
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self'",
  // wss: for relays and trackers.
  "connect-src 'self' wss:",
  "img-src 'self' blob: data:",
  "worker-src 'self'",
  // localkeep.html, a hidden frame: once the user sets a storage of their own up, it sends the sealed
  // file there, under its own policy. The app's page still cannot.
  "frame-src 'self'",
  "manifest-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "require-trusted-types-for 'script'",
].join("; ");

const HEAD_INJECT = [
  `<meta http-equiv="Content-Security-Policy" content="${CSP}" />`,
  `<meta name="referrer" content="no-referrer" />`,
  `<meta name="color-scheme" content="light dark" />`,
  `<meta name="theme-color" content="#f6f4ee" media="(prefers-color-scheme: light)" />`,
  `<meta name="theme-color" content="#141613" media="(prefers-color-scheme: dark)" />`,
  `<meta name="apple-mobile-web-app-capable" content="yes" />`,
  `<meta name="mobile-web-app-capable" content="yes" />`,
  `<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent" />`,
  `<link rel="manifest" href="./manifest.webmanifest" />`,
  `<link rel="icon" href="./icons/icon.svg" type="image/svg+xml" />`,
  `<link rel="apple-touch-icon" href="./icons/apple-touch-icon.png" />`,
].join("\n    ");

export interface BuildOptions {
  outdir?: string;
  minify?: boolean;
}

export interface BuildResult {
  outdir: string;
  version: string;
  files: string[];
}

function fail(msg: string): never {
  throw new Error(`build: ${msg}`);
}

async function listFiles(dir: string, base = dir): Promise<string[]> {
  const out: string[] = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...(await listFiles(p, base)));
    else out.push(relative(base, p).split("\\").join("/"));
  }
  return out.sort();
}

/** Builds the signature-checking worker under a content-hashed name; returns its URL. */
async function buildWorker(outdir: string, minify: boolean): Promise<string> {
  const res = await Bun.build({
    entrypoints: [join(ROOT, "src/verify-worker.ts")],
    minify,
    target: "browser",
    format: "esm",
  });
  assertOk(res, "worker build");
  const out = res.outputs[0];
  if (!out) fail("worker build produced nothing");
  const data = new Uint8Array(await out.arrayBuffer());
  const hash = createHash("sha256").update(data).digest("hex").slice(0, 8);
  await mkdir(join(outdir, "assets"), { recursive: true });
  const name = `assets/verify-${hash}.js`;
  await writeFile(join(outdir, name), data);
  return `./${name}`;
}

function assertOk(result: Awaited<ReturnType<typeof Bun.build>>, what: string): void {
  if (!result.success) {
    for (const log of result.logs) console.error(log);
    fail(`${what} failed`);
  }
}

/** The page's own address, the only external URL allowed in it. */
const CANONICAL = `<link rel="canonical" href="https://agora.maxgfr.fr/" />`;

/** Pages and files for visitors and search engines: the service worker neither keeps nor answers them. */
const APART = /^(?:move\.html|robots\.txt|sitemap\.xml|og\.png|about\/.+)$/;

/** Throws if the HTML has an inline script, inline handler or external URL. */
export function auditHtml(source: string): void {
  // Structured data is never executed, and the canonical address is never fetched.
  const html = source
    .replace(/<script type="application\/ld\+json">[^<]*<\/script>/, "")
    .replace(CANONICAL, "");
  for (const m of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    const attrs = m[1] ?? "";
    const body = (m[2] ?? "").trim();
    if (!/\bsrc\s*=/.test(attrs) || body.length > 0) fail("inline <script> found in index.html");
  }
  if (/\son[a-z]+\s*=/i.test(html)) fail("inline event handler found in index.html");
  if (/<style\b/i.test(html)) fail("inline <style> found in index.html");
  for (const m of html.matchAll(/\b(?:src|href)\s*=\s*"([^"]*)"/gi)) {
    const url = m[1] ?? "";
    if (/^(?:[a-z]+:)?\/\//i.test(url)) fail(`external URL in index.html: ${url}`);
    if (url.startsWith("/"))
      fail(`absolute path in index.html (breaks a base other than /): ${url}`);
  }
}

export async function build(opts: BuildOptions = {}): Promise<BuildResult> {
  const outdir = resolve(ROOT, opts.outdir ?? "dist");
  const minify = opts.minify ?? true;
  await rm(outdir, { recursive: true, force: true });
  await mkdir(outdir, { recursive: true });

  const naming = {
    entry: "[name].[ext]",
    chunk: "assets/[name]-[hash].[ext]",
    asset: "assets/[name]-[hash].[ext]",
  };

  // 1. The verification worker, as a hashed asset whose URL is injected into the app.
  const verifyUrl = await buildWorker(outdir, minify);

  // 2. The app, from its HTML entrypoint.
  const app = await Bun.build({
    entrypoints: [join(ROOT, "index.html")],
    outdir,
    minify,
    splitting: true,
    target: "browser",
    format: "esm",
    naming,
    define: {
      __VERIFY_URL__: JSON.stringify(verifyUrl),
      __APP_VERSION__: JSON.stringify(pkg.version),
      "process.env.NODE_ENV": JSON.stringify(minify ? "production" : "development"),
    },
  });
  assertOk(app, "app build");

  // 3. Static files (manifest, icons).
  await cp(join(ROOT, "public"), outdir, { recursive: true });
  for (const f of ["localkeep.html", "localkeep-courier.js"])
    await cp(join(ROOT, "node_modules/localkeep/dist", f), join(outdir, f));

  // 4. Harden the page.
  const htmlPath = join(outdir, "index.html");
  let html = await readFile(htmlPath, "utf8");
  if (!/<meta charset="utf-8"\s*\/?>/i.test(html))
    fail("index.html must start with <meta charset>");
  html = html.replace(/(<meta charset="utf-8"\s*\/?>)/i, `$1\n    ${HEAD_INJECT}`);
  auditHtml(html);
  await writeFile(htmlPath, html);

  // 5. Service worker, versioned by the content hash of everything it caches.
  const all = (await listFiles(outdir)).filter((f) => f !== "sw.js");
  const files = all.filter((f) => !APART.test(f));
  const hash = createHash("sha256");
  for (const f of files) {
    hash.update(f);
    hash.update(await readFile(join(outdir, f)));
  }
  const version = hash.digest("hex").slice(0, 16);
  // What the worker checks before serving a cached file ("./" is the shell, index.html).
  const integrity: Record<string, string> = {};
  for (const f of files) {
    const digest = createHash("sha256")
      .update(await readFile(join(outdir, f)))
      .digest("base64");
    integrity[`./${f}`] = digest;
    if (f === "index.html") integrity["./"] = digest;
  }
  const sw = await Bun.build({
    entrypoints: [join(ROOT, "src/sw.ts")],
    outdir,
    minify,
    target: "browser",
    format: "esm",
    naming: { entry: "sw.js" },
    define: {
      __SW_VERSION__: JSON.stringify(version),
      __PRECACHE__: JSON.stringify(["./", ...files.map((f) => `./${f}`)]),
      __INTEGRITY__: JSON.stringify(integrity),
    },
  });
  assertOk(sw, "service worker build");

  return {
    outdir,
    version,
    files: [...all, "sw.js"],
  };
}

if (import.meta.main) {
  const started = performance.now();
  const dev = process.argv.includes("--dev");
  const res = await build({ minify: !dev });
  let bytes = 0;
  for (const f of res.files) bytes += (await stat(join(res.outdir, f))).size;
  console.log(
    `built ${res.files.length} files (${(bytes / 1024).toFixed(1)} KiB) v${res.version} in ${Math.round(performance.now() - started)} ms`,
  );
}
