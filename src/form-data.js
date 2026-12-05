// FormData (XMLHttpRequest Living Standard 5): an ordered list of name/value entries, a value a string or a File, sent
// as a request body in HTML's multipart/form-data encoding. LittleJS's newgrounds plugin and p5's httpPost build their
// requests with one; there was no FormData. `Response.formData()` reads one back (multipart or urlencoded).
//
// No page has a form to read here: `new FormData(form)` takes the entries the form's own controls would submit -- each
// named input, select and textarea under it that is not disabled, a checkbox or radio only when checked, buttons never.

import { Blob, File } from "./blob.js";
import { TextEncoder, TextDecoder } from "./text-codec.js";

const encoder = new TextEncoder();
const entries = new WeakMap();

// "create an entry": a Blob that is not a File becomes one named "blob" (or the filename given); a File given a filename
// becomes a File of that name.
function entryValue(value, filename, method) {
  if (value instanceof Blob) {
    if (!(value instanceof File) || filename !== undefined) {
      const name = filename !== undefined ? String(filename) : value instanceof File ? value.name : "blob";
      const file = new File([], name, { type: value.type, lastModified: value instanceof File ? value.lastModified : undefined });
      file._bytes = value._bytes;
      return file;
    }
    return value;
  }
  if (filename !== undefined) {
    throw new TypeError(`Failed to execute '${method}' on 'FormData': parameter 2 is not of type 'Blob'.`);
  }
  return String(value);
}

function own(form, method) {
  const list = entries.get(form);
  if (!list) throw new TypeError(`Illegal invocation: '${method}' called on an object that is not a FormData`);
  return list;
}

function arity(method, count, needed) {
  if (count < needed) {
    throw new TypeError(`Failed to execute '${method}' on 'FormData': ${needed} argument${needed > 1 ? "s" : ""} required, but only ${count} present.`);
  }
}

// The entries a form's controls submit (HTML's "constructing the entry list", for the controls the adapter can have).
// The adapter's elements are generic: markup leaves a state as an attribute, a page that sets `input.checked = true`
// leaves a boolean, so a state is the property when it is a boolean and the attribute's presence otherwise.
function state(element, name) {
  const value = element[name];
  if (typeof value === "boolean") return value;
  return typeof element.hasAttribute === "function" && element.hasAttribute(name);
}

function textOf(value) {
  return value === null || value === undefined ? null : String(value);
}

// A select's value: its value property if a page set one, else the first selected option's, else the first option's.
function selectValue(select) {
  if (typeof select.value === "string" && !(typeof select.hasAttribute === "function" && select.hasAttribute("value"))) {
    return select.value;
  }
  const options = [];
  const collect = (node) => {
    for (const child of node.children || []) {
      if (String(child.tagName || "").toUpperCase() === "OPTION") options.push(child);
      else collect(child);
    }
  };
  collect(select);
  const chosen = options.find((option) => state(option, "selected")) || options[0];
  if (!chosen) return null;
  const value = chosen.getAttribute("value");
  return value !== null ? value : String(chosen.textContent || "");
}

function formEntries(form) {
  const out = [];
  const walk = (node) => {
    for (const child of node.children || []) {
      if (child.nodeType !== 1) continue;
      const tag = String(child.tagName || "").toUpperCase();
      const name = typeof child.getAttribute === "function" ? child.getAttribute("name") : null;
      if (name && !state(child, "disabled")) {
        if (tag === "INPUT") {
          const type = String(child.getAttribute("type") || "text").toLowerCase();
          if (type === "checkbox" || type === "radio") {
            if (state(child, "checked")) out.push({ name, value: textOf(child.getAttribute("value")) ?? "on" });
          } else if (type === "file") {
            out.push({ name, value: new File([], "", { type: "application/octet-stream" }) });
          } else if (!["button", "submit", "reset", "image"].includes(type)) {
            out.push({ name, value: textOf(child.value) ?? textOf(child.getAttribute("value")) ?? "" });
          }
        } else if (tag === "SELECT") {
          const value = selectValue(child);
          if (value !== null) out.push({ name, value });
        } else if (tag === "TEXTAREA") {
          out.push({ name, value: (textOf(child.value) ?? String(child.textContent || "")).replace(/\r\n|\r|\n/g, "\r\n") });
        }
      }
      if (tag !== "SELECT") walk(child);
    }
  };
  walk(form);
  return out;
}

export class FormData {
  constructor(form = undefined, submitter = null) {
    let list = [];
    if (form !== undefined) {
      if (form === null || typeof form !== "object" || String(form.tagName || "").toUpperCase() !== "FORM") {
        throw new TypeError("Failed to construct 'FormData': parameter 1 is not of type 'HTMLFormElement'.");
      }
      if (submitter !== null && submitter !== undefined) {
        throw new TypeError("Failed to construct 'FormData': The specified element is not a submit button.");
      }
      list = formEntries(form);
    }
    entries.set(this, list);
  }

  append(name, value, filename = undefined) {
    arity("append", arguments.length, 2);
    own(this, "append").push({ name: String(name), value: entryValue(value, filename, "append") });
  }

  delete(name) {
    arity("delete", arguments.length, 1);
    const list = own(this, "delete");
    const key = String(name);
    for (let i = list.length - 1; i >= 0; i--) if (list[i].name === key) list.splice(i, 1);
  }

  get(name) {
    arity("get", arguments.length, 1);
    const key = String(name);
    const found = own(this, "get").find((entry) => entry.name === key);
    return found ? found.value : null;
  }

  getAll(name) {
    arity("getAll", arguments.length, 1);
    const key = String(name);
    return own(this, "getAll").filter((entry) => entry.name === key).map((entry) => entry.value);
  }

  has(name) {
    arity("has", arguments.length, 1);
    const key = String(name);
    return own(this, "has").some((entry) => entry.name === key);
  }

  // The first entry of that name takes the value, the others go; with none, it is appended.
  set(name, value, filename = undefined) {
    arity("set", arguments.length, 2);
    const list = own(this, "set");
    const entry = { name: String(name), value: entryValue(value, filename, "set") };
    const first = list.findIndex((e) => e.name === entry.name);
    if (first === -1) { list.push(entry); return; }
    list[first] = entry;
    for (let i = list.length - 1; i > first; i--) if (list[i].name === entry.name) list.splice(i, 1);
  }

  *entries() {
    const list = own(this, "entries");
    for (let i = 0; i < list.length; i++) yield [list[i].name, list[i].value];
  }
  *keys() { for (const [name] of this.entries()) yield name; }
  *values() { for (const [, value] of this.entries()) yield value; }
  forEach(callback, thisArg = undefined) {
    if (typeof callback !== "function") throw new TypeError("Failed to execute 'forEach' on 'FormData': The callback provided as parameter 1 is not a function.");
    for (const [name, value] of this.entries()) callback.call(thisArg, value, name, this);
  }
  [Symbol.iterator]() { return this.entries(); }
}
Object.defineProperty(FormData.prototype, Symbol.toStringTag, { value: "FormData", configurable: true });

// HTML's multipart/form-data encoding: CR and LF in names and string values normalised to CRLF; `"`, CR and LF in a
// name or filename percent-escaped; a file's part typed by its type or application/octet-stream.
const crlf = (text) => text.replace(/\r\n|\r|\n/g, "\r\n");
const escapeName = (text) => text.replace(/\n/g, "%0A").replace(/\r/g, "%0D").replace(/"/g, "%22");

function boundary() {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let tail = "";
  for (let i = 0; i < 24; i++) tail += alphabet[Math.floor(Math.random() * alphabet.length)];
  return "----MigoFormBoundary" + tail;
}

/** The body bytes and Content-Type of a FormData. */
export function encodeFormData(form) {
  const list = own(form, "encode");
  const mark = boundary();
  const pieces = [];
  for (const { name, value } of list) {
    let head = `--${mark}\r\nContent-Disposition: form-data; name="${escapeName(crlf(name))}"`;
    if (value instanceof File) {
      head += `; filename="${escapeName(value.name)}"\r\nContent-Type: ${value.type || "application/octet-stream"}\r\n\r\n`;
      pieces.push(encoder.encode(head), value._bytes, encoder.encode("\r\n"));
    } else {
      pieces.push(encoder.encode(`${head}\r\n\r\n${crlf(value)}\r\n`));
    }
  }
  pieces.push(encoder.encode(`--${mark}--\r\n`));
  const bytes = new Uint8Array(pieces.reduce((n, piece) => n + piece.length, 0));
  let at = 0;
  for (const piece of pieces) { bytes.set(piece, at); at += piece.length; }
  return { bytes, type: `multipart/form-data; boundary=${mark}` };
}

const indexOf = (bytes, needle, from) => {
  outer: for (let i = from; i <= bytes.length - needle.length; i++) {
    for (let j = 0; j < needle.length; j++) if (bytes[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
};

/** A body read back as FormData (Fetch's "package data" for FormData): multipart/form-data or urlencoded. */
export function decodeFormData(bytes, contentType) {
  const type = String(contentType || "");
  const form = new FormData();
  const essence = type.split(";")[0].trim().toLowerCase();
  if (essence === "application/x-www-form-urlencoded") {
    for (const [name, value] of new URLSearchParams(new TextDecoder().decode(bytes))) form.append(name, value);
    return form;
  }
  const mark = /;\s*boundary=(?:"([^"]+)"|([^;\s]+))/i.exec(type);
  if (essence !== "multipart/form-data" || !mark) {
    throw new TypeError("Failed to fetch: the body is not multipart/form-data or application/x-www-form-urlencoded.");
  }
  const delimiter = encoder.encode("--" + (mark[1] || mark[2]));
  const decoder = new TextDecoder();
  let at = indexOf(bytes, delimiter, 0);
  if (at === -1) throw new TypeError("Failed to fetch: the multipart body has no boundary.");
  for (;;) {
    at += delimiter.length;
    if (bytes[at] === 0x2d && bytes[at + 1] === 0x2d) return form;            // "--": the closing delimiter
    if (bytes[at] === 0x0d && bytes[at + 1] === 0x0a) at += 2;
    const headersEnd = indexOf(bytes, encoder.encode("\r\n\r\n"), at);
    const next = indexOf(bytes, delimiter, at);
    if (headersEnd === -1 || next === -1 || headersEnd > next) throw new TypeError("Failed to fetch: a multipart part is malformed.");
    const headers = decoder.decode(bytes.subarray(at, headersEnd));
    const disposition = /^content-disposition:\s*form-data(.*)$/im.exec(headers);
    if (!disposition) throw new TypeError("Failed to fetch: a multipart part has no form-data disposition.");
    const param = (key) => {
      const m = new RegExp(`;\\s*${key}="([^"]*)"`, "i").exec(disposition[1]);
      return m ? m[1].replace(/%0A/g, "\n").replace(/%0D/g, "\r").replace(/%22/g, '"') : null;
    };
    const name = param("name");
    if (name === null) throw new TypeError("Failed to fetch: a multipart part has no name.");
    const end = next - 2;                                                     // the part ends before "\r\n--boundary"
    const body = bytes.slice(headersEnd + 4, Math.max(headersEnd + 4, end));
    const filename = param("filename");
    if (filename !== null) {
      const partType = /^content-type:\s*(.*)$/im.exec(headers);
      form.append(name, new File([body], filename, { type: partType ? partType[1].trim() : "" }));
    } else {
      form.append(name, decoder.decode(body));
    }
    at = next;
  }
}
