// An element's `dataset` (HTML 3.2.6.6, DOMStringMap): its data-* attributes, read and written as camel-cased names --
// `el.dataset.fooBar` is the `data-foo-bar` attribute, both ways. It was a plain object the attribute setter copied into,
// so a value set on `dataset` was no attribute: `.row[data-name=x]` found nothing for a row given `row.dataset.name = x`
// (LittleJS's particle editor dims its settings rows that way, and the first lookup threw on the null it got).
//
// The map holds nothing itself: every read goes to the element's attributes, through its own getAttribute, setAttribute,
// removeAttribute and getAttributeNames -- the adapter's elements, its images and the host's canvas each keep theirs. An
// element without getAttributeNames (the host's canvas) answers every name, and lists none.
import DOMException from "./dom-exception.js";

// "a hyphen followed by an ASCII lower alpha" is what a name may not contain: it has no camel-cased form.
const UNREPRESENTABLE = /-[a-z]/;
const toAttribute = (name) => "data-" + name.replace(/[A-Z]/g, (c) => "-" + c.toLowerCase());
const toProperty = (attribute) => attribute.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());

function attributeNames(element) {
  if (typeof element.getAttributeNames !== "function") return [];
  // XML-compatible names only: a name with an upper-case letter would not round-trip, and HTML lower-cases them anyway.
  return element.getAttributeNames().filter((name) => name.startsWith("data-") && !/[A-Z]/.test(name));
}

export function datasetOf(element) {
  const read = (name) => {
    const value = element.getAttribute(toAttribute(name));
    return value === null || value === undefined ? undefined : String(value);
  };
  const write = (name, value) => {
    if (UNREPRESENTABLE.test(name)) {
      throw new DOMException(`Failed to set a named property '${name}' on 'DOMStringMap': '${name}' is not a valid property name.`, "SyntaxError");
    }
    element.setAttribute(toAttribute(name), String(value));
    return true;
  };
  return new Proxy(Object.create(null), {
    get(target, name) {
      if (name === Symbol.toStringTag) return "DOMStringMap";
      return typeof name === "string" ? read(name) : undefined;
    },
    set(target, name, value) {
      return typeof name === "string" ? write(name, value) : false;
    },
    defineProperty(target, name, descriptor) {
      return typeof name === "string" && "value" in descriptor ? write(name, descriptor.value) : false;
    },
    deleteProperty(target, name) {
      if (typeof name === "string" && !UNREPRESENTABLE.test(name)) element.removeAttribute(toAttribute(name));
      return true;
    },
    has(target, name) {
      return typeof name === "string" && read(name) !== undefined;
    },
    ownKeys() {
      return attributeNames(element).map(toProperty);
    },
    getOwnPropertyDescriptor(target, name) {
      const value = typeof name === "string" ? read(name) : undefined;
      return value === undefined ? undefined : { value, writable: true, enumerable: true, configurable: true };
    },
  });
}
