// OffscreenCanvas (HTML): a canvas in no document -- what three.js resizes a texture's image on (and only when the
// constructor exists), Babylon and Konva measure text on, LittleJS draws its tile atlases on, Lottie renders frames on.
// It is a host canvas the runtime makes (migo.createCanvas, which after the screen's makes an offscreen one), so it is a
// drawImage and texImage2D source and its contexts' `canvas` is itself, as an OffscreenCanvas's are in a browser; it has
// convertToBlob, which a canvas element's surface does not. transferToImageBitmap is left absent: an ImageBitmap here is
// made asynchronously (createImageBitmap), and `'transferToImageBitmap' in canvas` stays honest.
import { Blob } from "./blob.js";

const OFFSCREEN = Symbol("OffscreenCanvas");

function dimension(value, name) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0 || number > 2 ** 32 - 1) {
    throw new TypeError(`Failed to construct 'OffscreenCanvas': Value is outside the 'unsigned long long' value range (${name}).`);
  }
  return Math.trunc(number);
}

function convertToBlob(options = {}) {
  const type = options && options.type !== undefined ? String(options.type) : "image/png";
  const quality = options && options.quality;
  try {
    const url = this.toDataURL(type, quality);
    const comma = url.indexOf(",");
    const mime = url.slice(5, url.indexOf(";")) || "image/png";
    const binary = atob(url.slice(comma + 1));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return Promise.resolve(new Blob([bytes], { type: mime }));
  } catch (error) {
    return Promise.reject(error);
  }
}

export class OffscreenCanvas {
  constructor(width, height) {
    if (arguments.length < 2) {
      throw new TypeError(`Failed to construct 'OffscreenCanvas': 2 arguments required, but only ${arguments.length} present.`);
    }
    const w = dimension(width, "width");
    const h = dimension(height, "height");
    const canvas = migo.createCanvas();
    canvas.width = w;
    canvas.height = h;
    Object.defineProperty(canvas, OFFSCREEN, { value: true });
    Object.defineProperty(canvas, Symbol.toStringTag, { value: "OffscreenCanvas", configurable: true });
    if (typeof canvas.convertToBlob !== "function") {
      Object.defineProperty(canvas, "convertToBlob", { value: convertToBlob, configurable: true, writable: true });
    }
    // A constructor that returns an object makes `new` evaluate to it: the host canvas itself.
    return canvas;
  }

  static [Symbol.hasInstance](value) {
    return value !== null && typeof value === "object" && value[OFFSCREEN] === true;
  }
}
