// The screen: the canvas Migo presents, the adapter's wrapper of the first `migo.createCanvas()`, which index.js makes
// and also publishes as `window.canvas` for the engines that look for it there.
//
// The adapter holds it here and never reads it back from the global: `canvas` on the window is the page's to replace,
// as a browser lets it. Unity's default template starts with `var canvas = document.querySelector("#unity-canvas")` in a
// classic script, whose top-level `var` is a property of the global object; reading the screen back from
// `window.canvas` then took the page's own canvas for the screen, the composite saw the screen in the document and drew
// nothing, and the real screen stayed empty under a game that ran.
let screen = null;

export function setScreen(canvas) {
  screen = canvas;
}

export function theScreen() {
  return screen;
}
