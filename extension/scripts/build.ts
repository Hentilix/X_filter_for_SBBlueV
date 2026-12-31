import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { deflateSync } from "node:zlib";
import { build } from "vite";

const EXT_ROOT = resolve(import.meta.dir, "..");
const DIST_DIR = resolve(EXT_ROOT, "dist");

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, "ascii");
  const body = Buffer.concat([typeBuf, Buffer.from(data)]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function generateShieldPng(size: number): Buffer {
  const raw = Buffer.alloc(size * (size * 4 + 1));
  const cx = (size - 1) / 2;
  const cy = (size - 1) / 2;
  const rOuter = size * 0.44;
  const rInner = size * 0.28;

  for (let y = 0; y < size; y++) {
    const rowStart = y * (size * 4 + 1);
    raw[rowStart] = 0; // filter type 0
    for (let x = 0; x < size; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const dist = Math.hypot(dx, dy);
      const px = rowStart + 1 + x * 4;

      if (dist <= rOuter) {
        // Dark slate circle with blue accent ring & crisp white slash
        const onSlash = Math.abs(dx + dy) <= Math.max(1.1, size * 0.08) && dist <= rInner;
        if (onSlash) {
          raw[px] = 255;
          raw[px + 1] = 255;
          raw[px + 2] = 255;
          raw[px + 3] = 255;
        } else if (dist >= rOuter - Math.max(1.5, size * 0.09)) {
          // X Blue ring
          raw[px] = 29;
          raw[px + 1] = 155;
          raw[px + 2] = 240;
          raw[px + 3] = 255;
        } else {
          // Deep charcoal interior
          raw[px] = 15;
          raw[px + 1] = 20;
          raw[px + 2] = 25;
          raw[px + 3] = 255;
        }
      } else {
        raw[px] = 0;
        raw[px + 1] = 0;
        raw[px + 2] = 0;
        raw[px + 3] = 0;
      }
    }
  }

  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const idat = deflateSync(raw);
  return Buffer.concat([
    sig,
    pngChunk("IHDR", ihdr),
    pngChunk("IDAT", idat),
    pngChunk("IEND", new Uint8Array(0)),
  ]);
}

async function runBuild(): Promise<void> {
  rmSync(DIST_DIR, { recursive: true, force: true });
  mkdirSync(resolve(DIST_DIR, "icons"), { recursive: true });

  // 1. Build popup HTML + assets
  await build({
    root: EXT_ROOT,
    base: "./",
    logLevel: "warn",
    publicDir: false,
    build: {
      outDir: DIST_DIR,
      emptyOutDir: false,
      sourcemap: false,
      rollupOptions: {
        input: {
          popup: resolve(EXT_ROOT, "popup.html"),
        },
        output: {
          entryFileNames: "[name].js",
          chunkFileNames: "chunks/[name]-[hash].js",
          assetFileNames: "assets/[name]-[hash][extname]",
        },
      },
    },
  });

  // 2. Build background service worker (single ESM bundle)
  await build({
    root: EXT_ROOT,
    logLevel: "warn",
    publicDir: false,
    build: {
      outDir: DIST_DIR,
      emptyOutDir: false,
      sourcemap: false,
      lib: {
        entry: resolve(EXT_ROOT, "src/background.ts"),
        formats: ["es"],
        fileName: () => "background.js",
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true,
        },
      },
    },
  });

  // 3. Build content script (self-contained IIFE)
  await build({
    root: EXT_ROOT,
    logLevel: "warn",
    publicDir: false,
    build: {
      outDir: DIST_DIR,
      emptyOutDir: false,
      sourcemap: false,
      lib: {
        entry: resolve(EXT_ROOT, "src/content.ts"),
        name: "XFilterContent",
        formats: ["iife"],
        fileName: () => "content.js",
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true,
        },
      },
    },
  });

  // 4. Build main-world inject script (self-contained IIFE)
  await build({
    root: EXT_ROOT,
    logLevel: "warn",
    publicDir: false,
    build: {
      outDir: DIST_DIR,
      emptyOutDir: false,
      sourcemap: false,
      lib: {
        entry: resolve(EXT_ROOT, "src/inject.ts"),
        name: "XFilterInject",
        formats: ["iife"],
        fileName: () => "inject.js",
      },
      rollupOptions: {
        output: {
          inlineDynamicImports: true,
        },
      },
    },
  });

  // 5. Copy static manifest, CSS, and generate icons
  cpSync(resolve(EXT_ROOT, "public/manifest.json"), resolve(DIST_DIR, "manifest.json"));
  cpSync(resolve(EXT_ROOT, "public/content.css"), resolve(DIST_DIR, "content.css"));
  for (const size of [16, 48, 128]) {
    writeFileSync(resolve(DIST_DIR, `icons/icon${size}.png`), generateShieldPng(size));
  }

  // 6. Verify every file declared in manifest.json exists and is non-empty
  const manifest = JSON.parse(readFileSync(resolve(DIST_DIR, "manifest.json"), "utf8"));
  const declaredFiles = new Set<string>();
  if (manifest.background?.service_worker) declaredFiles.add(manifest.background.service_worker);
  if (manifest.action?.default_popup) declaredFiles.add(manifest.action.default_popup);
  if (manifest.icons) {
    for (const iconPath of Object.values(manifest.icons as Record<string, string>)) {
      declaredFiles.add(iconPath);
    }
  }
  for (const cs of manifest.content_scripts ?? []) {
    for (const f of cs.js ?? []) declaredFiles.add(f);
    for (const f of cs.css ?? []) declaredFiles.add(f);
  }

  for (const rel of declaredFiles) {
    const abs = resolve(DIST_DIR, rel);
    if (!existsSync(abs) || statSync(abs).size === 0) {
      throw new Error(`Manifest artifact missing or empty: ${abs}`);
    }
  }

  console.log(
    `[extension build] Verified ${declaredFiles.size} manifest artifacts in ${DIST_DIR}`,
  );
}

runBuild().catch((err) => {
  console.error(err);
  process.exit(1);
});
