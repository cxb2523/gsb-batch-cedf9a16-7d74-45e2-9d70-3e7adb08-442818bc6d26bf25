// <input>, <textarea> and <form> (src/text-control.js) with the platform's keyboard: values as HTML keeps them (the
// value attribute is the default, a script's value is dirty, each type sanitizes its own), the attributes they reflect,
// focus (focus.js) showing the keyboard with the control's options, what is typed becoming the value with `input`, the
// confirm key committing it with `change` and submitting the form as Enter does, the keyboard closing taking focus away,
// and focus moving elsewhere closing the keyboard. GDevelop's text input object tests `instanceof HTMLTextAreaElement`;
// with no such class, every scene that had one threw before its first frame.
import assert from "node:assert/strict";

globalThis.reportError = (error) => { throw error; };
const calls = [];
const keyboard = {};
globalThis.migo = {
  getWindowInfo: () => ({ windowWidth: 390, windowHeight: 844, screenWidth: 390, screenHeight: 844, pixelRatio: 3 }),
  getSystemInfoSync: () => ({ platform: "android", system: "Android 14", language: "en", version: "1.0.0", screenWidth: 390, screenHeight: 844, pixelRatio: 3 }),
  onWindowResize: () => {},
  createImage: () => ({}),
  createCanvas: () => ({ width: 390, height: 844, getContext() { return {}; } }),
  showKeyboard(options) { calls.push(["show", options]); },
  hideKeyboard() { calls.push(["hide"]); },
  updateKeyboard(options) { calls.push(["update", options.value]); },
  onKeyboardInput(listener) { keyboard.input = listener; },
  onKeyboardConfirm(listener) { keyboard.confirm = listener; },
  onKeyboardComplete(listener) { keyboard.complete = listener; },
};
const { default: document } = await import("../src/document.js");
globalThis.document = document;
const { HTMLInputElement, HTMLTextAreaElement, HTMLFormElement } = await import("../src/text-control.js");
const { default: HTMLElement } = await import("../src/element.js");
const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
const events = [];
const record = (target, ...types) => { for (const type of types) target.addEventListener(type, (e) => events.push([type, e])); };

// The elements, their types, and the attributes they reflect.
{
  const input = document.createElement("input");
  assert.ok(input instanceof HTMLInputElement && input instanceof HTMLElement);
  assert.equal(input.tagName, "INPUT");
  assert.equal(input.type, "text");
  input.setAttribute("type", "PASSWORD");
  assert.equal(input.type, "password");
  input.type = "bogus";
  assert.equal(input.type, "text", "a type HTML does not have is text");
  assert.equal(input.getAttribute("type"), "bogus");
  const area = document.createElement("textarea");
  assert.ok(area instanceof HTMLTextAreaElement);
  assert.equal(area.type, "textarea");
  // GDevelop sets the type attribute of every text input, a textarea's too: an attribute, and the type stays.
  area.setAttribute("type", "text");
  assert.equal(area.type, "textarea");
  assert.equal(area.getAttribute("type"), "text");
  assert.ok(document.createElement("form") instanceof HTMLFormElement);

  // GDevelop's: maxLength as a property, removed as an attribute named in camel case.
  assert.equal(input.maxLength, -1);
  input.maxLength = 10;
  assert.equal(input.getAttribute("maxlength"), "10");
  assert.equal(input.maxLength, 10);
  input.removeAttribute("maxLength");
  assert.equal(input.maxLength, -1);
  assert.throws(() => { input.maxLength = -1; }, (error) => error.name === "IndexSizeError");
  input.setAttribute("maxlength", " +7x");
  assert.equal(input.maxLength, 7, "parsed as HTML parses a non-negative integer");

  input.readOnly = true;
  assert.equal(input.getAttribute("readonly"), "");
  input.readOnly = false;
  assert.equal(input.hasAttribute("readonly"), false);
  input.disabled = true;
  assert.equal(input.disabled, true);
  input.removeAttribute("disabled");
  input.placeholder = "Your name";
  assert.equal(input.getAttribute("placeholder"), "Your name");
  input.autocomplete = "off";
  assert.equal(input.autocomplete, "off");
}

// The value attribute is the default value; a value a script sets is the value from then on; each type sanitizes.
{
  const input = document.createElement("input");
  input.setAttribute("value", "Ann");
  assert.equal(input.value, "Ann");
  assert.equal(input.defaultValue, "Ann");
  assert.equal(Object.getOwnPropertyNames(input).includes("value"), false, "setAttribute wrote no value property");
  input.value = "Bob";
  input.setAttribute("value", "Cid");
  assert.equal(input.value, "Bob", "the attribute no longer is the value once a script set it");
  assert.equal(input.defaultValue, "Cid");
  input.value = "one\ntwo\r";
  assert.equal(input.value, "onetwo", "a text field has no line breaks");
  input.value = null;
  assert.equal(input.value, "");

  const number = document.createElement("input");
  number.type = "number";
  number.value = "12.5";
  assert.equal(number.value, "12.5");
  number.value = "12abc";
  assert.equal(number.value, "", "not a number: the empty string");
  const email = document.createElement("input");
  email.type = "email";
  email.value = "  a@b.c \n";
  assert.equal(email.value, "a@b.c");
  const box = document.createElement("input");
  box.type = "checkbox";
  assert.equal(box.value, "on");
  assert.equal(box.checked, false);
  box.setAttribute("checked", "");
  assert.equal(box.checked, true, "checked follows the attribute until it is set");
  box.checked = false;
  assert.equal(box.checked, false);
  const file = document.createElement("input");
  file.type = "file";
  assert.throws(() => { file.value = "x"; }, (error) => error.name === "InvalidStateError");
  file.value = "";

  const area = document.createElement("textarea");
  area.textContent = "line\r\nnext";
  assert.equal(area.defaultValue, "line\r\nnext");
  assert.equal(area.value, "line\nnext", "the API value's line breaks are LF");
  assert.equal(area.textLength, 9);
  area.value = "typed";
  area.defaultValue = "default";
  assert.equal(area.value, "typed");
  assert.equal(area.rows, 2);
  assert.equal(area.cols, 20);
  assert.throws(() => { area.rows = 0; }, (error) => error.name === "IndexSizeError");
}

// Selection, where the type has one.
{
  const input = document.createElement("input");
  input.value = "hello";
  assert.equal(input.selectionStart, 5);
  input.setSelectionRange(1, 3);
  assert.deepEqual([input.selectionStart, input.selectionEnd, input.selectionDirection], [1, 3, "none"]);
  input.select();
  assert.deepEqual([input.selectionStart, input.selectionEnd], [0, 5]);
  input.setSelectionRange(4, 2, "backward");
  assert.deepEqual([input.selectionStart, input.selectionEnd, input.selectionDirection], [2, 2, "backward"]);
  const number = document.createElement("input");
  number.type = "number";
  assert.equal(number.selectionStart, null);
  assert.throws(() => number.setSelectionRange(0, 1), (error) => error.name === "InvalidStateError");
}

// Focus shows the keyboard with the control's value and options; typing is the value, with `input`.
const form = document.createElement("form");
const input = document.createElement("input");
form.appendChild(input);
document.body.appendChild(form);
{
  record(input, "focus", "focusin", "input", "change", "blur", "focusout");
  record(form, "submit");
  form.addEventListener("submit", (e) => e.preventDefault());
  input.value = "Ann";
  input.maxLength = 12;
  input.focus();
  assert.equal(document.activeElement, input);
  assert.deepEqual(events.map(([type]) => type), ["focus", "focusin"]);
  assert.equal(calls.length, 1);
  const [what, options] = calls[0];
  assert.equal(what, "show");
  assert.deepEqual({ ...options, fail: undefined },
    { defaultValue: "Ann", maxLength: 12, multiple: false, confirmHold: true, confirmType: "done", keyboardType: "text", fail: undefined });
  events.length = 0;

  keyboard.input({ value: "Anna" });
  assert.equal(input.value, "Anna");
  assert.equal(events.length, 1);
  assert.equal(events[0][0], "input");
  assert.equal(events[0][1].inputType, "insertText");
  assert.equal(events[0][1].data, "a");
  assert.equal(events[0][1].bubbles, true);
  keyboard.input({ value: "Ann" });
  assert.equal(events[1][1].inputType, "deleteContentBackward");
  assert.equal(calls.length, 1, "the keyboard's own text is not sent back to it");
  input.value = "Bea";
  assert.deepEqual(calls[1], ["update", "Bea"], "a script's value is");
  events.length = 0;

  // Confirm: `change`, then the form submitted (one field, no button), its listener cancelling as GDevelop's does.
  keyboard.confirm({ value: "Bea" });
  assert.deepEqual(events.map(([type]) => type), ["change", "submit"]);
  assert.equal(events[1][1].submitter, null);
  assert.equal(events[1][1].defaultPrevented, true);
  assert.equal(document.activeElement, input, "Enter keeps the field focused");
  events.length = 0;

  // The keyboard closed: focus leaves the field; no change (the value was committed), and no hide (it is already hidden).
  keyboard.complete({ value: "Bea" });
  assert.equal(document.activeElement, document.body);
  assert.deepEqual(events.map(([type]) => type), ["blur", "focusout"]);
  await tick();
  assert.equal(calls.filter(([what]) => what === "hide").length, 0);
  events.length = 0;
  calls.length = 0;
}

// Focus moving to the canvas, or to anything else, closes the keyboard and commits the value.
{
  input.focus();
  keyboard.input({ value: "Dee" });
  const canvas = document.createElement("div");
  document.body.appendChild(canvas);
  canvas.focus();
  assert.equal(document.activeElement, canvas);
  assert.deepEqual(events.map(([type]) => type), ["focus", "focusin", "input", "change", "blur", "focusout"]);
  await tick();
  assert.deepEqual(calls.map(([what]) => what), ["show", "hide"]);
  keyboard.input({ value: "late" });
  assert.equal(input.value, "Dee", "a closed keyboard types into nothing");
  canvas.blur();
  events.length = 0;
  calls.length = 0;
}

// Focus straight from one field to another keeps the keyboard up, shown again for the second.
{
  const second = document.createElement("textarea");
  second.setAttribute("enterkeyhint", "send");
  second.textContent = "hi";
  form.appendChild(second);
  input.focus();
  second.focus();
  await tick();
  assert.deepEqual(calls.map(([what]) => what), ["show", "show"]);
  assert.equal(calls[1][1].defaultValue, "hi");
  assert.equal(calls[1][1].multiple, true, "a textarea's keyboard is multi-line");
  assert.equal(calls[1][1].confirmType, "send");
  keyboard.input({ value: "hi there" });
  assert.equal(second.value, "hi there");
  assert.equal(input.value, "Dee");
  second.blur();
  await tick();
  assert.deepEqual(calls.map(([what]) => what), ["show", "show", "hide"]);
  form.removeChild(second);
  calls.length = 0;
  events.length = 0;
}

// What takes no focus, and what takes focus but not the keyboard.
{
  input.disabled = true;
  input.focus();
  assert.equal(document.activeElement, document.body, "a disabled control takes no focus");
  input.disabled = false;
  form.style.display = "none";
  input.focus();
  assert.equal(document.activeElement, document.body, "nor one that is not rendered (GDevelop hides a field off the screen)");
  form.style.display = "";
  const detached = document.createElement("input");
  detached.focus();
  assert.equal(document.activeElement, document.body, "nor one outside the document");
  input.readOnly = true;
  input.focus();
  assert.equal(document.activeElement, input, "a read-only field takes focus");
  assert.equal(calls.length, 0, "but not the keyboard");
  input.blur();
  input.readOnly = false;
  const number = document.createElement("input");
  number.type = "number";
  document.body.appendChild(number);
  number.focus();
  assert.equal(calls[0][1].keyboardType, "number");
  number.blur();
  document.body.removeChild(number);
  await tick();
  calls.length = 0;
  events.length = 0;
}

// Implicit submission: two fields and no button submit nothing; a submit button is clicked, and a cancelled click submits
// nothing; reset and requestSubmit.
{
  const login = document.createElement("form");
  const user = document.createElement("input");
  const pass = document.createElement("input");
  pass.type = "password";
  login.appendChild(user);
  login.appendChild(pass);
  document.body.appendChild(login);
  const seen = [];
  login.addEventListener("submit", (e) => { seen.push(e.submitter); e.preventDefault(); });
  user.focus();
  keyboard.confirm({ value: "ann" });
  assert.equal(seen.length, 0, "two fields that take Enter, no button: nothing is submitted");
  const button = document.createElement("button");
  login.appendChild(button);
  let cancel = true;
  button.addEventListener("click", (e) => { if (cancel) e.preventDefault(); });
  keyboard.confirm({ value: "ann" });
  assert.equal(seen.length, 0, "the button's click was cancelled");
  cancel = false;
  keyboard.confirm({ value: "ann" });
  assert.deepEqual(seen, [button], "the default button is the submitter");
  user.blur();

  user.setAttribute("value", "default");
  user.value = "typed";
  login.reset();
  assert.equal(user.value, "default");
  login.requestSubmit();
  assert.deepEqual(seen, [button, null]);
  assert.throws(() => login.requestSubmit(user), TypeError);
  assert.deepEqual(login.elements, [user, pass, button]);
  assert.equal(user.form, login);
  document.body.removeChild(login);
}

console.log("text-control tests passed");
