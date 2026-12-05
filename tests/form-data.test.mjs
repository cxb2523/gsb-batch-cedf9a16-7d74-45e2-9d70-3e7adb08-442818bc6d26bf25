// FormData: the entry list (append/set/delete/get/getAll/has, iteration, a Blob entry becomes a File), the
// multipart/form-data encoding a fetch or XMLHttpRequest sends it as -- with its boundary in the Content-Type -- and
// Response.formData() reading a multipart or urlencoded body back.

import assert from "node:assert/strict";

const requests = [];
globalThis.migo = {
  getWindowInfo: () => ({ windowWidth: 390, windowHeight: 844, screenWidth: 390, screenHeight: 844, pixelRatio: 3 }),
  getSystemInfoSync: () => ({ platform: "android", system: "Android 14", language: "en", version: "1.0.0", screenWidth: 390, screenHeight: 844, pixelRatio: 3 }),
  onWindowResize: () => {},
  createImage: () => ({}),
  createCanvas: () => ({ width: 0, height: 0, getContext: () => ({}), toDataURL: () => "data:," }),
  onTouchStart: () => {}, onTouchMove: () => {}, onTouchEnd: () => {}, onTouchCancel: () => {},
  request(options) {
    requests.push(options);
    queueMicrotask(() => options.success({ statusCode: 200, header: {}, data: new ArrayBuffer(0) }));
    return { abort() {} };
  },
};

await import("../src/index.js");
// Node has its own FormData, Blob, File, fetch, Request and Response, which the adapter leaves alone, so the adapter's
// are imported.
const { XMLHttpRequest } = globalThis;
const { FormData } = await import("../src/form-data.js");
const { Blob, File } = await import("../src/blob.js");
const { fetch, Response, Request } = await import("../src/fetch.js");

let failed = 0;
const test = async (name, fn) => { try { await fn(); console.log("ok   " + name); } catch (e) { failed++; console.log("FAIL " + name + "\n  " + (e && e.stack || e)); } };
const text = (buffer) => new TextDecoder().decode(buffer);

await test("the entry list keeps order and names; set replaces the first and drops the rest", () => {
  const form = new FormData();
  form.append("a", 1);
  form.append("b", "two");
  form.append("a", "three");
  assert.equal(form.get("a"), "1");
  assert.deepEqual(form.getAll("a"), ["1", "three"]);
  assert.equal(form.has("b"), true);
  assert.equal(form.get("missing"), null);
  form.set("a", "four");
  assert.deepEqual([...form], [["a", "four"], ["b", "two"]]);
  form.set("c", "five");
  assert.deepEqual([...form.keys()], ["a", "b", "c"]);
  form.delete("b");
  assert.deepEqual([...form.values()], ["four", "five"]);
  const seen = [];
  form.forEach(function (value, name, self) { seen.push([name, value, self === form, this]); }, "this");
  assert.deepEqual(seen, [["a", "four", true, "this"], ["c", "five", true, "this"]]);
  assert.equal(Object.prototype.toString.call(form), "[object FormData]");
});

await test("a Blob entry is a File named blob, or the filename given; a filename without a Blob is refused", () => {
  const form = new FormData();
  form.append("raw", new Blob(["xy"], { type: "text/plain" }));
  form.append("named", new Blob(["z"]), "z.bin");
  form.append("file", new File(["f"], "f.txt", { type: "text/plain", lastModified: 7 }));
  form.append("renamed", new File(["g"], "g.txt", { lastModified: 9 }), "h.txt");
  const raw = form.get("raw");
  assert.ok(raw instanceof File);
  assert.equal(raw.name, "blob");
  assert.equal(raw.type, "text/plain");
  assert.equal(raw.size, 2);
  assert.equal(form.get("named").name, "z.bin");
  assert.equal(form.get("file").name, "f.txt");
  assert.equal(form.get("renamed").name, "h.txt");
  assert.equal(form.get("renamed").lastModified, 9);
  assert.throws(() => form.append("x", "text", "name.txt"), TypeError);
  assert.throws(() => form.append("x"), TypeError);
  assert.throws(() => FormData.prototype.get.call({}, "x"), TypeError);
});

await test("a form's controls are its entries: named, enabled, a checkbox only when checked, no buttons", () => {
  const form = document.createElement("form");
  const input = (attributes) => {
    const element = document.createElement(attributes.tag || "input");
    for (const [key, value] of Object.entries(attributes)) if (key !== "tag") element.setAttribute(key, value);
    form.appendChild(element);
    return element;
  };
  input({ name: "user", value: "ada" });
  input({ name: "off", value: "x", disabled: "" });
  input({ name: "tick", type: "checkbox", checked: "" });
  input({ name: "untick", type: "checkbox" });
  input({ name: "go", type: "submit", value: "Go" });
  input({ value: "nameless" });
  const set = input({ name: "set", type: "checkbox", value: "yes" });
  set.checked = true;
  const cleared = input({ name: "cleared", type: "checkbox", checked: "" });
  cleared.checked = false;
  const select = input({ tag: "select", name: "level" });
  for (const [value, selected] of [["1", false], ["2", true]]) {
    const option = document.createElement("option");
    option.setAttribute("value", value);
    if (selected) option.setAttribute("selected", "");
    select.appendChild(option);
  }
  const typed = input({ name: "typed", value: "markup" });
  typed.value = "typed";
  assert.deepEqual([...new FormData(form)], [["user", "ada"], ["tick", "on"], ["set", "yes"], ["level", "2"], ["typed", "typed"]]);
  assert.throws(() => new FormData(document.createElement("div")), TypeError);
});

await test("fetch sends a FormData as multipart/form-data with its boundary", async () => {
  requests.length = 0;
  const form = new FormData();
  form.append("score", "42");
  form.append("line\nbreak", "a\nb");
  form.append("save", new Blob([new Uint8Array([0, 1, 255])], { type: "application/x-save" }), 'sl"ot.bin');
  await fetch("https://example.com/submit", { method: "POST", body: form });
  const sent = requests[0];
  const type = sent.header["content-type"];
  const mark = /^multipart\/form-data; boundary=(.+)$/.exec(type);
  assert.ok(mark, type);
  const bytes = new Uint8Array(sent.data);
  const body = text(bytes);
  assert.ok(body.startsWith(`--${mark[1]}\r\nContent-Disposition: form-data; name="score"\r\n\r\n42\r\n`), body);
  assert.ok(body.includes(`name="line%0D%0Abreak"\r\n\r\na\r\nb\r\n`), body);
  assert.ok(body.includes(`name="save"; filename="sl%22ot.bin"\r\nContent-Type: application/x-save\r\n\r\n`), body);
  assert.ok(body.endsWith(`\r\n--${mark[1]}--\r\n`), body);
  const at = body.indexOf("application/x-save\r\n\r\n") + "application/x-save\r\n\r\n".length;
  assert.deepEqual([...bytes.subarray(at, at + 3)], [0, 1, 255]);
});

await test("XMLHttpRequest sends a FormData the same way, and keeps a Content-Type the page set", async () => {
  const send = (body, setup) => new Promise((resolve) => {
    requests.length = 0;
    const x = new XMLHttpRequest();
    x.open("POST", "https://example.com/submit");
    if (setup) setup(x);
    x.onloadend = () => resolve(requests[0]);
    x.send(body);
  });
  const form = new FormData();
  form.append("k", "v");
  const sent = await send(form);
  assert.match(sent.header["Content-Type"], /^multipart\/form-data; boundary=/);
  assert.match(text(new Uint8Array(sent.data)), /name="k"\r\n\r\nv\r\n/);
  const own = await send(form, (x) => x.setRequestHeader("content-type", "multipart/form-data; boundary=mine"));
  assert.deepEqual(Object.keys(own.header), ["content-type"]);
  assert.equal(own.header["content-type"], "multipart/form-data; boundary=mine");
  const params = await send(new URLSearchParams({ a: "1 2", b: "&" }));
  assert.equal(params.header["Content-Type"], "application/x-www-form-urlencoded;charset=UTF-8");
  assert.equal(params.data, "a=1+2&b=%26");
  const plain = await send("hello");
  assert.equal(plain.header["Content-Type"], "text/plain;charset=UTF-8");
});

await test("a Request or Response of a FormData reads back as one, files and all", async () => {
  const form = new FormData();
  form.append("name", "Ada\r\nLovelace");
  form.append("pic", new File([new Uint8Array([1, 2, 3, 13, 10])], "p.png", { type: "image/png" }));
  form.append("name", "Byron");
  const back = await new Response(form).formData();
  assert.deepEqual(back.getAll("name"), ["Ada\r\nLovelace", "Byron"]);
  const pic = back.get("pic");
  assert.ok(pic instanceof File);
  assert.equal(pic.name, "p.png");
  assert.equal(pic.type, "image/png");
  assert.deepEqual([...new Uint8Array(await pic.arrayBuffer())], [1, 2, 3, 13, 10]);
  const request = new Request("https://example.com/", { method: "POST", body: form });
  assert.match(request.headers.get("content-type"), /^multipart\/form-data; boundary=/);
  assert.deepEqual((await request.formData()).getAll("name"), ["Ada\r\nLovelace", "Byron"]);
});

await test("an urlencoded body reads back as FormData; anything else is a TypeError", async () => {
  const back = await new Response(new URLSearchParams("a=1&b=x+y&a=%F0%9F%8E%AE")).formData();
  assert.deepEqual([...back], [["a", "1"], ["b", "x y"], ["a", "\u{1F3AE}"]]);
  await assert.rejects(new Response("{}", { headers: { "content-type": "application/json" } }).formData(), TypeError);
  await assert.rejects(new Response("x", { headers: { "content-type": "multipart/form-data; boundary=zz" } }).formData(), TypeError);
});

if (failed) { console.log(`${failed} failed`); process.exit(1); }
console.log("form-data: all passed");
