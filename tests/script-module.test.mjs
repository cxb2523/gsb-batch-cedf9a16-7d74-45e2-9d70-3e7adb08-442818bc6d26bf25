// A <script type="module"> runs as a browser runs one (src/element.js): the runtime's module loader evaluates it, with
// its own imports, relative to the package root -- where, in the engine, the entry the adapter is bundled into is.
// `load` fires once it ran, whether or not it threw, and what it threw is reported; a module that is not there is an
// `error`. Vite builds load their game this way, and before this a module ran as a classic script: a SyntaxError on its
// first `import`. Here the importing module is src/element.js, so the fixtures are made beside it and removed after.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const src = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
const dir = fs.mkdtempSync(path.join(src, ".module-test-"));
const name = path.basename(dir);
try {
  fs.writeFileSync(path.join(dir, "main.js"), `import { answer } from "./chunk.js";\nglobalThis.moduleRan = answer + (import.meta.url ? 1 : 0);\n`);
  fs.writeFileSync(path.join(dir, "chunk.js"), "export const answer = 41;\n");
  fs.writeFileSync(path.join(dir, "throws.js"), "globalThis.beforeThrow = true;\nthrow new RangeError('from the module');\n");

  const reported = [];
  globalThis.reportError = (error) => reported.push(error);
  globalThis.migo = {
    getFileSystemManager: () => ({
      readFileSync(file) {
        const full = path.join(src, file);
        if (!fs.existsSync(full)) throw new Error("readFileSync:fail no such file or directory " + file);
        return fs.readFileSync(full, "utf8");
      },
    }),
  };
  const { default: document } = await import("../src/document.js");
  const settle = () => new Promise((resolve) => setTimeout(resolve, 50));
  const script = (srcPath, how, handlers = {}) => {
    const node = document.createElement("script");
    if (how === "attribute") node.setAttribute("type", "module");
    else if (how === "property") node.type = "module";
    Object.assign(node, handlers);
    node.src = srcPath;
    document.body.appendChild(node);
    return node;
  };

  // A module with an import: evaluated as a module (its import resolved, import.meta there), then load.
  {
    const seen = [];
    script(`./${name}/main.js`, "attribute", { onload: () => seen.push("load"), onerror: () => seen.push("error") });
    await settle();
    assert.equal(globalThis.moduleRan, 42, "the module and its import ran");
    assert.deepEqual(seen, ["load"]);
  }

  // A module that throws: reported, and load still fires.
  {
    reported.length = 0;
    const seen = [];
    script(`${name}/throws.js`, "property", { onload: () => seen.push("load"), onerror: () => seen.push("error") });
    await settle();
    assert.equal(globalThis.beforeThrow, true);
    assert.deepEqual(seen, ["load"]);
    assert.equal(reported.length, 1);
    assert.ok(reported[0] instanceof RangeError && reported[0].message === "from the module");
  }

  // A module that is not there: error, nothing reported.
  {
    reported.length = 0;
    const seen = [];
    script(`${name}/missing.js`, "attribute", { onload: () => seen.push("load"), onerror: () => seen.push("error") });
    await settle();
    assert.deepEqual(seen, ["error"]);
    assert.equal(reported.length, 0);
  }

  // Without type="module" the same file is a classic script: its import is a SyntaxError, reported.
  {
    reported.length = 0;
    script(`${name}/chunk.js`, "none", {});
    await settle();
    assert.equal(reported.length, 1);
    assert.ok(reported[0] instanceof SyntaxError, String(reported[0]));
  }
  // The bundle hands the import to the runtime: esbuild, given a specifier it can read, turned it into a lookup in the
  // files it bundled ("Module not found in bundle: ./assets/index-<hash>.js" for Kuzushi's Vite entry).
  const bundle = path.join(src, "..", "dist", "migo-web-adapter.bundle.js");
  if (fs.existsSync(bundle)) {
    assert.ok(!fs.readFileSync(bundle, "utf8").includes("Module not found in bundle"), "the bundle resolves no import itself");
  }
  console.log("script-module: ok");
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
