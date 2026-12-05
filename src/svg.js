// SVG elements, as `document.createElementNS("http://www.w3.org/2000/svg", ...)` makes them: their own case for a tag
// name (`text`, not `TEXT`), the SVG namespace, and -- for the elements that hold text -- the measuring the SVG DOM
// gives (SVGTextContentElement: getComputedTextLength, getNumberOfChars, getSubStringLength). Nothing is laid out or
// drawn; text is measured as a 2D canvas measures it, in the font the element's style and presentation attributes
// say. lottie-web measures its fonts this way whenever the page has a body: an SVG <text> in a <defs>, read with
// getComputedTextLength() -- which the adapter's plain elements did not have, and its animations never loaded.
import HTMLElement from "./element.js";
import Canvas from "./canvas.js";

export const SVG_NAMESPACE = "http://www.w3.org/2000/svg";
const TEXT_CONTENT = new Set(["text", "tspan", "textPath"]);

export class SVGElement extends HTMLElement {
  constructor(tagName) {
    super(tagName);
    this.tagName = String(tagName);
    this.nodeName = this.tagName;
  }

  get namespaceURI() { return SVG_NAMESPACE; }
}

// One offscreen 2D context for all the measuring, made when first needed.
let measuring = null;
function context() {
  if (!measuring) measuring = new Canvas().getContext("2d");
  return measuring;
}

// A value from the element's style, else its presentation attribute, else the initial value. `inherit` is taken as not
// set here: the element's ancestors have no computed style to inherit from.
function styled(element, property, attribute, initial) {
  const fromStyle = element.style && element.style[property];
  if (fromStyle && fromStyle !== "inherit") return String(fromStyle);
  const fromAttribute = element.getAttribute(attribute);
  if (fromAttribute && fromAttribute !== "inherit") return fromAttribute;
  return initial;
}

function fontOf(element) {
  let size = styled(element, "fontSize", "font-size", "16px");
  if (/^[0-9.]+$/.test(size)) size += "px"; // a presentation attribute's bare number is in user units, pixels here
  const style = styled(element, "fontStyle", "font-style", "normal");
  const weight = styled(element, "fontWeight", "font-weight", "normal");
  const family = styled(element, "fontFamily", "font-family", "sans-serif");
  return `${style} ${weight} ${size} ${family}`;
}

function measure(element, text) {
  const ctx = context();
  ctx.font = fontOf(element);
  return ctx.measureText(text).width;
}

export class SVGTextContentElement extends SVGElement {
  getComputedTextLength() { return measure(this, String(this.textContent ?? "")); }

  getNumberOfChars() { return Array.from(String(this.textContent ?? "")).length; }

  getSubStringLength(charnum, nchars) {
    const chars = Array.from(String(this.textContent ?? ""));
    if (charnum < 0 || charnum > chars.length) throw new RangeError("charnum is beyond the text");
    return measure(this, chars.slice(charnum, charnum + Math.max(0, nchars)).join(""));
  }
}

export function createSVGElement(tag) {
  return TEXT_CONTENT.has(String(tag)) ? new SVGTextContentElement(tag) : new SVGElement(tag);
}
