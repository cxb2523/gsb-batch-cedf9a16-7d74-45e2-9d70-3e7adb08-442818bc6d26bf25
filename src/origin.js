// The game's own origin. A browser page sits at a URL; a Migo game sits in a package. This adapter gives the page a
// virtual origin, https://game, whose root is the package root -- the model resource.js already reads `/assets/a.png`
// by -- so an engine that resolves a relative path against the document gets a URL the adapter can still load:
// `https://game/assets/a.png` is the package's `assets/a.png`, never a request to a host called "game".
//
// document.baseURI is that origin's root. PixiJS v8 joins every asset path onto document.baseURI, and given the old
// location.href ("game.js") as its base it asked for `game.js/assets/preload/...`: a game's whole first bundle failed
// to load and it never left its loading screen.

export const ORIGIN = "https://game";
export const BASE_URI = ORIGIN + "/";

// The directory of the package the document's base names, "" for the package root or ending in "/". A page that is
// not at the package root -- LittleJS's examples are examples/<name>/index.html, loading `tiles.png` beside themselves
// and importing `../../dist/littlejs.esm.js` -- has its own URL as its base in a browser; here a `<base href>` says it
// (games/page.mjs makes one for such a page), as HTML lets any document say it.
let baseDirectory = "";
const SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/// The document's base URL (`document.baseURI`).
export function documentBaseURI() {
  return BASE_URI + baseDirectory;
}

function normalize(path) {
  const out = [];
  for (const segment of path.split("/")) {
    if (segment === "..") out.pop();
    else if (segment !== ".") out.push(segment);
  }
  return out.join("/");
}

/// A `<base href>` entering the document: the directory it names, resolved against the base before it, becomes the
/// base. A base off the game's origin names no package directory and is ignored.
export function setDocumentBase(href) {
  if (typeof href !== "string" || !href) return;
  const within = withinPackage(href);
  if (SCHEME.test(within) || within.startsWith("//")) return;
  const clean = within.split("#")[0].split("?")[0];
  const path = normalize(clean.startsWith("/") ? clean.slice(1) : clean);
  baseDirectory = path.includes("/") || clean.endsWith("/") ? path.slice(0, path.lastIndexOf("/") + 1) : "";
  if (baseDirectory === "/") baseDirectory = "";
}

/// A URL on the game's origin as the origin-relative package path it names (`https://game/assets/a.png` ->
/// `/assets/a.png`, scheme and host matched case-insensitively); a relative reference, under a `<base>`, the path it
/// names from that base (`tiles.png` -> `/examples/breakout/tiles.png`); any other value unchanged.
export function withinPackage(url) {
  if (typeof url !== "string") return url;
  const head = url.slice(0, BASE_URI.length).toLowerCase();
  if (head === BASE_URI) return url.slice(ORIGIN.length);
  if (url.toLowerCase() === ORIGIN) return "/";
  if (baseDirectory && url && !url.startsWith("/") && !url.startsWith("#") && !SCHEME.test(url)) {
    const cut = url.search(/[?#]/);
    const path = cut === -1 ? url : url.slice(0, cut);
    return "/" + normalize(baseDirectory + path) + (cut === -1 ? "" : url.slice(cut));
  }
  return url;
}
