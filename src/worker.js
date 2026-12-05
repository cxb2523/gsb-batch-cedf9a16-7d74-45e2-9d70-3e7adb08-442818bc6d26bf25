// Worker — a Web Worker made from a script this adapter can read: a `blob:` URL (URL.createObjectURL of the script's
// source, as PixiJS v8, three.js's DRACO and KTX2 decoders and Babylon.js build theirs), a `data:` URL, or a script in
// the game package. The runtime starts a worker only from a file in the game's declared workers directory
// (`migo.createWorker`), and a worker built from source has no such file, so this one runs its script on the game's
// thread, in a scope of its own: `self`, `postMessage`, `onmessage`, `addEventListener`, `importScripts` and `close`
// are the worker's, everything else is the game's globals -- which is what a worker's code reads (fetch,
// createImageBitmap, setTimeout).
//
// What a script sees is a dedicated worker's contract, with one difference that it cannot observe: it does not run in
// parallel. Messages in either direction arrive in a later task, never during the call that sent them; an exception in
// the script reaches the worker's `error` event, not the caller; `terminate()` stops delivery both ways. A message is a
// structured clone of what was posted, with what `transfer` names moved into it (cloneMessage). It used to be the object
// sent: three.js's DRACOLoader posts one decoderConfig to each of its four workers, Emscripten's module writes its heap
// views onto the object it is given, and each decoder read another instance's memory -- "Decoding failed", followed by
// bytes of someone else's heap, and no Draco mesh drawn.
//
// PixiJS v8 loads every texture through a worker by default: with no Worker it threw a ReferenceError inside its
// loader and a game's first asset bundle never loaded.

import { resolveBlobURL } from "./blob-url.js";
import { decodeDataUrl, packagePath } from "./resource.js";
import { withinPackage } from "./origin.js";
import EventTarget from "./event-target.js";
import { cloneMessage } from "./message-channel.js";

function decodeUtf8(bytes) {
  if (typeof TextDecoder === "function") return new TextDecoder().decode(bytes);
  let text = "";
  for (let i = 0; i < bytes.length; i++) text += String.fromCharCode(bytes[i]);
  return decodeURIComponent(escape(text));
}

/// The source of the script `url` names, or a thrown Error saying why there is none.
export function readScript(url) {
  const text = withinPackage(String(url));
  if (/^blob:/i.test(text)) {
    const blob = resolveBlobURL(text);
    if (!blob) throw new Error(`the blob URL ${text} was revoked or is not known`);
    return decodeUtf8(blob._bytes);
  }
  if (/^data:/i.test(text)) {
    const parsed = decodeDataUrl(text);
    if (!parsed) throw new Error("the data URL is malformed");
    return decodeUtf8(parsed.bytes);
  }
  if (/^([a-z][a-z0-9+.\-]*:)?\/\//i.test(text)) throw new Error(`a worker script from the network (${text}) is not loaded`);
  const fs = typeof migo !== "undefined" && typeof migo.getFileSystemManager === "function" ? migo.getFileSystemManager() : null;
  if (!fs || typeof fs.readFileSync !== "function") throw new Error("no file system manager to read the worker script");
  return fs.readFileSync(packagePath(text), "utf8");
}

const later = (fn) => setTimeout(fn, 0);

// The names a worker reads from the game's global object: the platform's -- the runtime's and this adapter's, what the
// global has once the adapter is installed (index.js settles them then) -- not what the game defines after. A worker's
// global scope in a browser has the platform's names and none of the page's. PlayCanvas loads its Draco decoder on the
// page and then sets `window.DracoDecoderModule = undefined`; its worker declares its own and read the game's.
let platformNames = null;
function namesOf(object) {
  const names = new Set();
  for (let o = object; o; o = Object.getPrototypeOf(o)) {
    for (const key of Object.getOwnPropertyNames(o)) names.add(key);
  }
  return names;
}
export function settlePlatformNames() {
  platformNames = namesOf(globalThis);
}
// Before the adapter has settled them (a Worker made by code that runs before it is installed), what the global has.
const isPlatformName = (key) => typeof key === "string" && (platformNames || (platformNames = namesOf(globalThis))).has(key);

// The event handler, then the listeners. What either throws is reported where the target reports exceptions: at the
// game for the Worker object, in the worker for its global object.
function fire(target, event) {
  const handler = target["on" + event.type];
  if (typeof handler === "function") {
    try { handler.call(target, event); } catch (error) { target._reportException(error); }
  }
  target.dispatchEvent(event);
}

export default class Worker extends EventTarget {
  constructor(url, options = {}) {
    super();
    this.onmessage = null;
    this.onmessageerror = null;
    this.onerror = null;
    this._closed = false;
    if (options && options.type === "module") {
      // A module worker's `import` statements need a module loader this scope does not have.
      this._fail(new Error("a module worker (type: 'module') is not supported"));
      return;
    }
    let source;
    try {
      source = readScript(url);
    } catch (error) {
      this._fail(error);
      return;
    }
    this._scope = this._makeScope(String(url));
    // Run the script after the constructor returns, as a browser starts a worker: the caller sets onmessage and posts
    // its first message first.
    later(() => this._run(source));
  }

  postMessage(message, transfer) {
    const data = cloneMessage(message, transfer);
    if (this._closed || !this._scope) return;
    const scope = this._scope;
    later(() => { if (!this._closed) fire(scope, { type: "message", data, target: scope, currentTarget: scope }); });
  }

  terminate() {
    this._closed = true;
  }

  _fail(error) {
    this._closed = true;
    later(() => fire(this, { type: "error", message: String(error && error.message ? error.message : error), error, target: this, currentTarget: this }));
  }

  // The worker's global object. Its names are its own -- `onmessage`, `postMessage`, whatever its scripts give `self`
  // or declare -- and the platform's (`isPlatformName`), read from the game's global through `self`, `globalThis` and
  // bare, because in a worker `self` is the global object. three.js's DRACO decoder takes its typed arrays from it by
  // name (`self[ attributeType ]`), and the scope used to be a plain object, so each one was undefined and no Draco mesh
  // decoded. `in` agrees with what a read finds.
  //
  // A script's bare names resolve through `_names` (the `with` block's object, see `_evaluate`): every name but a
  // platform name the worker has not taken is the worker's. So a top-level `var` of a script is a property of the
  // worker's global object, as the global scope's are: PlayCanvas prepends its Draco and Basis decoders (`var
  // DracoDecoderModule = ...`, `var BASIS = ...`) to its worker's source and reads them back through `self`, and they
  // were the evaluating function's locals. A name the game defined is not there (Emscripten's `var Module = typeof
  // Module != ...` in a worker of an Emscripten game starts from its own), and what a script assigns never reaches it.
  _makeScope(href) {
    const worker = this;
    const scope = new EventTarget();
    const read = (target, key) => key in target ? Reflect.get(target, key) : isPlatformName(key) ? globalThis[key] : undefined;
    const global = new Proxy(scope, {
      get: read,
      has(target, key) { return key in target || isPlatformName(key); },
    });
    this._names = new Proxy(scope, {
      get: read,
      has(target, key) { return key in target || !isPlatformName(key); },
    });
    scope.onmessage = null;
    scope.onmessageerror = null;
    scope.onerror = null;
    scope.self = global;
    scope.globalThis = global;
    scope.location = { href, toString() { return href; } };
    scope.navigator = globalThis.navigator;
    scope.postMessage = (message, transfer) => {
      const data = cloneMessage(message, transfer);
      if (worker._closed) return;
      later(() => { if (!worker._closed) fire(worker, { type: "message", data, target: worker, currentTarget: worker }); });
    };
    scope.close = () => { worker._closed = true; };
    scope._reportException = (error) => worker._uncaught(error);
    scope.importScripts = (...urls) => {
      for (const url of urls) worker._evaluate(readScript(url));
    };
    return global;
  }

  // The script with the scope's names in front of the game's: `onmessage = ...` and `postMessage(...)` written bare
  // reach the worker's, `fetch(...)` the game's. A `with` block is what gives a script that lookup order; it is why the
  // function is sloppy-mode, and a "use strict" at the top of the script is then a string, as it would be in a block.
  // What the block still keeps from a global scope: a top-level `function`, `let`, `const` or `class` is the block's,
  // seen by the rest of its script, not by another script or through `self`.
  _evaluate(source) {
    const run = new Function("__migoWorkerScope", "with (__migoWorkerScope) {\n" + source + "\n}");
    run.call(this._scope, this._names);
  }

  _run(source) {
    if (this._closed) return;
    try {
      this._evaluate(source);
    } catch (error) {
      this._uncaught(error);
    }
  }

  // An exception nothing in the worker caught -- its script's, or a message handler's or listener's (HTML 10.2.5,
  // "report an exception" in a worker): the worker's own `onerror` sees it first and handles it by returning true;
  // otherwise it is the Worker's `error` event, at the game. A message handler's exception used to be only logged, so
  // a decoder that failed in its worker never answered, and the game waited for it without a word.
  _uncaught(error) {
    const scope = this._scope;
    const message = String(error && error.message ? error.message : error);
    const own = scope && scope.onerror;
    if (typeof own === "function") {
      try {
        if (own.call(scope, message, "", 0, 0, error) === true) return;
      } catch (thrown) {
        error = thrown;
      }
    }
    console.error("[migo-web-adapter] worker script threw:", error);
    const reported = String(error && error.message ? error.message : error);
    later(() => fire(this, { type: "error", message: reported, error, target: this, currentTarget: this }));
  }
}
