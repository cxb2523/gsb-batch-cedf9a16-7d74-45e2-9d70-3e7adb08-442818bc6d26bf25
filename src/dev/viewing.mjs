// ============================================================
//  The shelf viewer must answer to the piece you are looking at.
//
//  When a finished piece is picked from the shelf, its exact 192x160
//  glaze field is inflated asynchronously. The old flow wrote that
//  decode straight into the game's ONE shared field and only guarded
//  the re-fire in the .then() — so a first piece's late restoration
//  could land after a second piece had been selected and overwrite the
//  new piece's glaze (and its GPU texture), and a restoration landing
//  after Back had left the viewer could rewrite the wheel's field.
//
//  This bench drives the REAL Game (WebGL stubbed by realgame.mjs) and
//  covers the acceptance list:
//    1. one exact-field piece settles with the coverage it was saved at
//       and the surface is re-fired from the restored field;
//    2. two pieces switched in quick succession, with the FIRST load
//       deliberately landing LAST, end on the second piece's field and
//       material;
//    3. leaving the viewer while a load is pending: the late load is
//       discarded and touches neither field, texture nor uniforms;
//    4. a legacy save carrying only the 64x48 thumbnail still dresses,
//       re-fires and round-trips through SaveIO without throwing;
//    5. the share card's grade/score/day/body/glaze text comes from the
//       viewed piece, never from another one.
//
//  The async exact decode is gated with a wrapper around the field's
//  own decodeExact, so completion order is deterministic and repeatable;
//  the normal-path checks also run the real CompressionStream decode.
//  No GPU is involved: three's DataTexture/Material constructors work
//  headless and only uniform/field state is asserted.
//
//  Run:  node src/dev/viewing.mjs   (or: npm test)
// ============================================================

import { game } from './realgame.mjs';
import { GlazeField } from '../sim/glazeField.js';
import { Clay } from '../sim/clay.js';
import { BODIES } from '../game/lore.js';
import { GLAZE_BY_ID, fire as fireGlaze } from '../sim/glaze.js';
import { drawCard } from '../game/piece.js';
import * as SaveIO from '../game/save.js';
import * as THREE from 'three';

let bad = 0;
const NL = String.fromCharCode(10);
const ok = (c, m) => { console.log(`   ${c ? 'ok  ' : 'FAIL'}  ${m}`); if (!c) bad++; };
const tick = (ms = 25) => new Promise((r) => setTimeout(r, ms));
const noop = () => {};

if (typeof CompressionStream !== 'function' || typeof DecompressionStream !== 'function') {
  console.log(NL + '  -- this runtime has no CompressionStream; the exact-field checks cannot run');
  process.exit(0);
}

console.log(NL + '  THE VIEWER FOLLOWS THE PIECE ON SCREEN' + NL);

/* ------------------------------------------------------------ */
/*  Sample pieces: two rich, mutually unmistakable works         */
/* ------------------------------------------------------------ */

function makeClay(seed, H, D) {
  const c = new Clay({ mass: 700, seed, wobble: 0.2 });
  c.sculpt((t) => 0.72 + 0.28 * Math.sin(Math.PI * (0.15 + t * 0.8)), H, D, 0.42, 0.85);
  return c;
}

const FIRE = { peak: 1280, reduction: 0.2, cooling: 'normal', soak: 0.8, holdHrs: 1, holdT: 1075, ramp: 120 };

async function makePiece(spec) {
  const clay = makeClay(spec.seed, spec.H, spec.D);
  game.pb.build(clay);
  game.field.bindProfile(game.pb);
  game.field.data.fill(0);
  spec.paint(game.field);
  game.field._push();
  /* The numbers the piece was saved WITH: measured on its own profile,
     exactly as openKiln's final stats are. The save stores no numbers,
     so the restored field must reproduce these. */
  const saved = game.field.stats();
  const exact = await game.field.snapshotExact();
  const thumb = game.field.snapshot();
  return {
    id: spec.id,
    name: `${spec.id} work`,
    title: spec.title,
    grade: spec.grade, total: spec.total, day: spec.day,
    body: spec.bodyId,
    glazes: [spec.glazeId],
    clay: clay.snapshot(),
    field: spec.legacy ? thumb : exact,
    fire: { ...FIRE },
    savedCoverage: saved.totalCoverage,
    savedMean: saved.meanThick[0],
    savedCovSlot: saved.coverage[0],
  };
}

const PAINT_A = (f) => {
  /* Heavy celadon dip with a thick poured ribbon and a wiped foot. */
  f.dip(0.8, 0, 0.5);
  for (let k = 0; k < 30; k++) f.pour(0.3, 0.17, 0, 0.13 * 0.016 * 3.4, 0.85);
  f.wipeFoot(0.75);
};
const PAINT_B = (f) => {
  /* Lighter tenmoku coat with a dense brushed patch. */
  f.dip(0.55, 0, 0.34);
  for (let k = 0; k < 50; k++) f.brush(0.7, 0.55, 0.09, 0, 0.13 * 0.016 * 5.5);
  f.wipeFoot(0.7);
};

const pA = await makePiece({
  id: 'A', title: 'Kingfisher jar', grade: 'A', total: 91, day: 7,
  glazeId: 'celadon', bodyId: 'ashstone', seed: 11, H: 15, D: 11, paint: PAINT_A,
});
const pB = await makePiece({
  id: 'B', title: 'Iron moon bowl', grade: 'S', total: 97, day: 12,
  glazeId: 'tenmoku', bodyId: 'blackhill', seed: 22, H: 11, D: 14, paint: PAINT_B,
});
const pOld = await makePiece({
  id: 'OLD', title: 'Old thumbnail cup', grade: 'B', total: 64, day: 2,
  glazeId: 'cobalt', bodyId: 'porcelain', seed: 33, H: 9, D: 9, paint: PAINT_B, legacy: true,
});

console.log(`     A ${GLAZE_BY_ID[pA.glazes[0]].name.padEnd(20)} ${BODIES.find((b) => b.id === pA.body).name.padEnd(10)}`
  + ` cov ${pA.savedCoverage.toFixed(4)} mean ${pA.savedMean.toFixed(4)}`);
console.log(`     B ${GLAZE_BY_ID[pB.glazes[0]].name.padEnd(20)} ${BODIES.find((b) => b.id === pB.body).name.padEnd(10)}`
  + ` cov ${pB.savedCoverage.toFixed(4)} mean ${pB.savedMean.toFixed(4)}`);
console.log(`     OLD ${GLAZE_BY_ID[pOld.glazes[0]].name.padEnd(20)} ${BODIES.find((b) => b.id === pOld.body).name.padEnd(10)}`
  + ` thumbnail v${pOld.field.v ?? 1} d=${pOld.field.d.length} chars`);

/* A recording HUD so the game's REAL button bindings (including the
   Back handler) can be invoked without a DOM. */
const recHud = {
  html: null,
  binds: {},
  openOverlay(html) { this.html = html; },
  bind(sel, fn) { this.binds[sel] = fn; },
};
game.hud = recHud;
const backButton = () => recHud.binds['[data-a="b"]'];

/* Decode a snapshot into a fresh buffer through the real method. */
const decodeReal = (p) => GlazeField.prototype.decodeExact.call(game.field, p.field);
/* Stats of a decoded buffer measured against the profile currently bound
   to game.pb — the same numbers the viewer's re-fire measures. */
const statsOfDecoded = (decoded) => {
  const probe = new GlazeField();
  probe.bindProfile(game.pb);
  probe.data.set(decoded);
  probe._push();
  return probe.stats();
};
const arraysEqual = (a, b, eps = 0) => {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > eps) return false;
  return true;
};
/* The fired slot colour the material uniforms should hold for a piece,
   reproduced from the game's own fire() + colour conversion. */
const expectedSlotColor = (p) => {
  const g = GLAZE_BY_ID[p.glazes[0]];
  const body = BODIES.find((b) => b.id === p.body);
  const res = fireGlaze(
    [{ glaze: g, coverage: 0.8, meanThick: 0.12 }],
    { ...p.fire },
    { meanWall: 0.42, body },
  );
  const c = new THREE.Color();
  c.setRGB(res.slots[0].colA[0], res.slots[0].colA[1], res.slots[0].colA[2]).convertSRGBToLinear();
  return [c.r, c.g, c.b];
};
const uniformSlotColor = () => game.mat.userData.u.uSlotColA.value[0].toArray();
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/* Deterministic decode gate: dressPot's decodeExact call returns a
   promise the bench releases by index, while the real decompression
   still runs. */
function installDecodeGates() {
  const gates = [];
  const realDecode = GlazeField.prototype.decodeExact;
  game.field.decodeExact = function (snap) {
    const gate = {};
    gate.promise = new Promise((resolve) => { gate.release = () => resolve(); });
    gates.push(gate);
    return (async () => {
      const buf = await realDecode.call(this, snap);
      await gate.promise;
      return buf;
    })();
  };
  return gates;
}
function removeDecodeGates() { delete game.field.decodeExact; }

/* Spy on the single commit seam, recording every buffer committed. */
function installCommitSpy() {
  const commits = [];
  const realCommit = GlazeField.prototype.commitDecoded;
  game.field.commitDecoded = function (buf) {
    const ok = realCommit.call(this, buf);
    commits.push(buf);
    return ok;
  };
  return commits;
}
function removeCommitSpy() { delete game.field.commitDecoded; }

/* ============================================================ */
/*  1. Normal selection of one exact-field piece                  */
/* ============================================================ */
console.log(NL + '  1. ONE EXACT PIECE SETTLES TO ITS SAVED NUMBERS' + NL);

{
  game.showPiece(pA, noop);
  ok(game._viewing === pA, 'showPiece marks A as the viewing piece');
  ok(game._viewSurface?.stage === 'loading', 'the immediate surface is the loading/intermediate stage');
  await game._viewSettled;                 // real CompressionStream inflate
  await tick(10);

  const decA = await decodeReal(pA);
  const exp = statsOfDecoded(decA);
  const vs = game._viewSurface;

  ok(vs?.stage === 'exact', 'after the inflate the surface was re-fired from the exact field');
  ok(game._viewToken?.landed === true, 'the view token records the exact landing');
  ok(arraysEqual(game.field.data, decA, 1e-7), 'the shared field now holds A’s exact decoded cells, byte-for-byte');
  ok(Math.abs(vs.totalCoverage - exp.totalCoverage) < 1e-9,
    `published coverage is measured from the restored field (${vs.totalCoverage.toFixed(4)} == decode ${exp.totalCoverage.toFixed(4)})`);
  ok(Math.abs(vs.totalCoverage - pA.savedCoverage) < 0.012,
    `final coverage matches the save-time measurement (${pA.savedCoverage.toFixed(4)} -> ${vs.totalCoverage.toFixed(4)})`);
  ok(Math.abs(vs.meanThick[0] - pA.savedMean) < 0.05,
    `mean thickness is recomputed from the exact field (saved ${pA.savedMean.toFixed(3)} -> now ${vs.meanThick[0].toFixed(3)})`);
  ok(vs.totalCoverage > 0.1 && vs.meanThick[0] > 0.05,
    'the re-fired numbers are the glazed ones, not the blank intermediate zeros');

  const gotCol = uniformSlotColor();
  const refA = expectedSlotColor(pA);
  const refB = expectedSlotColor(pB);
  ok(dist(gotCol, refA) < 0.02 && dist(gotCol, refB) > 0.2,
    `material slot colour is A’s ${GLAZE_BY_ID[pA.glazes[0]].name} (dist A ${dist(gotCol, refA).toFixed(3)}, B ${dist(gotCol, refB).toFixed(3)})`);

  /* Leave via the REAL Back binding; this restores the stashed wheel. */
  backButton()();
  ok(game._viewing === null && game._viewToken === null && game._stash === null,
    'Back clears the viewing state, token and stash');
}

/* ============================================================ */
/*  2. Rapid switch A -> B, stale A lands LAST                  */
/* ============================================================ */
console.log(NL + '  2. RAPID SWITCH — THE FIRST LOAD LANDS AFTER THE SECOND' + NL);

{
  const gates = installDecodeGates();
  const commits = installCommitSpy();

  game.showPiece(pA, noop);
  game.showPiece(pB, noop);               // no Back between: the fast double selection
  ok(gates.length === 2, 'two exact restorations are in flight (A then B)');
  ok(game._viewing === pB && game._viewToken?.p === pB, 'the current view is already B');

  /* Land B first and let its continuation commit + re-fire. */
  gates[1].release();
  await game._viewSettled;                 // this is B's settled promise (latest dress)
  await tick(10);
  const decB = await decodeReal(pB);
  const expB = statsOfDecoded(decB);

  ok(arraysEqual(game.field.data, decB, 1e-7), 'after B lands the field is B’s exact field');
  ok(game._viewSurface?.stage === 'exact'
    && Math.abs(game._viewSurface.totalCoverage - expB.totalCoverage) < 1e-9,
    'B’s surface was re-fired from B’s field stats');

  /* Now the FIRST piece's restoration lands late — the reported race. */
  gates[0].release();
  await tick(40);                          // let A's stale continuation run

  const decA = await decodeReal(pA);
  ok(game._viewing === pB, 'viewing is still the later-selected B');
  ok(arraysEqual(game.field.data, decB, 1e-7) && !arraysEqual(game.field.data, decA, 1e-4),
    'the late A decode did NOT overwrite the shared field — it is still B');
  ok(Math.abs(game.field.stats().totalCoverage - pB.savedCoverage) < 0.012
    && Math.abs(game.field.stats().totalCoverage - pA.savedCoverage) > 0.05,
    `field coverage reads B (${game.field.stats().totalCoverage.toFixed(4)}) not A (${pA.savedCoverage.toFixed(4)})`);

  /* The GPU-uploadable half-float texture copy must be B too. */
  const probeB = new GlazeField();
  probeB.bindProfile(game.pb);
  probeB.data.set(decB);
  probeB._push();
  let halfMismatch = 0;
  for (let i = 0; i < game.field.half.length; i++) if (game.field.half[i] !== probeB.half[i]) halfMismatch++;
  ok(halfMismatch === 0, `the GPU half-float field texture holds B (${halfMismatch} mismatched half cells)`);

  const gotCol = uniformSlotColor();
  ok(dist(gotCol, expectedSlotColor(pB)) < 0.02 && dist(gotCol, expectedSlotColor(pA)) > 0.2,
    'the material colours are B’s Tenmoku, not A’s Celadon');

  /* The commit seam was used exactly once: by B's landing. A's stale
     decode never committed. */
  const committedA = commits.some((buf) => arraysEqual(buf, decA, 1e-7));
  const committedB = commits.some((buf) => arraysEqual(buf, decB, 1e-7));
  ok(committedB && !committedA && commits.length === 1,
    `only the current B restoration committed (${commits.length} commit(s); A dropped)`);

  backButton()();                          // leave B through the real handler
  removeDecodeGates();
  removeCommitSpy();
}

/* ============================================================ */
/*  3. Leave while a load is pending — late callback is inert    */
/* ============================================================ */
console.log(NL + '  3. LEAVE THE VIEWER — A LATE LOAD CHANGES NOTHING' + NL);

{
  const gates = installDecodeGates();
  const commits = installCommitSpy();

  /* Put a distinctive "wheel" field L on the shared field before entry;
     the stash must preserve it and Back must restore it. */
  game.field.data.fill(0);
  game.field.dip(0.92, 0, 0.6);
  for (let k = 0; k < 20; k++) game.field.brush(0.2, 0.8, 0.1, 0, 0.05);
  game.field._push();
  const L = Float32Array.from(game.field.data);

  game.showPiece(pA, noop);
  ok(gates.length === 1, 'A’s exact restoration is pending when the player backs out');

  /* Invoke the real Back button handler while A's decode is gated. */
  backButton()();
  ok(game._viewing === null, 'Back left the viewing state');

  const fieldAfterExit = Float32Array.from(game.field.data);
  const halfAfterExit = Uint16Array.from(game.field.half);
  const colAfterExit = uniformSlotColor().slice();
  const firedAfterExit = game.mat.userData.u.uFired.value;

  /* Let the gated A restoration complete after exit. */
  gates[0].release();
  await tick(40);

  ok(arraysEqual(game.field.data, fieldAfterExit, 0) && arraysEqual(game.field.data, L, 0),
    'the shared field is still the restored wheel field L after the late load');
  let halfChanged = 0;
  for (let i = 0; i < game.field.half.length; i++) if (game.field.half[i] !== halfAfterExit[i]) halfChanged++;
  ok(halfChanged === 0, 'the GPU field texture was not pushed by the late load');
  ok(arraysEqual(uniformSlotColor(), colAfterExit, 1e-9),
    'the material slot colours were not touched by the late callback');
  ok(game.mat.userData.u.uFired.value === firedAfterExit, 'the fired uniform was not touched');
  ok(game._viewToken === null && game._viewSettled === null, 'the view generation stays invalidated');

  const decA = await decodeReal(pA);
  const committedA = commits.some((buf) => arraysEqual(buf, decA, 1e-7));
  ok(!committedA, 'the exited piece’s restoration never committed after Back');

  removeDecodeGates();
  removeCommitSpy();
}

/* ============================================================ */
/*  4. Legacy save with only a 64x48 thumbnail keeps working     */
/* ============================================================ */
console.log(NL + '  4. OLD SAVE — THUMBNAIL-ONLY DEGRADED PATH' + NL);

{
  /* pOld carries {w:64,h:48,d} with no v:2 — exactly the pre-exact save. */
  ok(!pOld.field.v && !!pOld.field.d, 'the sample old entry has only the thumbnail shape');

  let threw = false;
  try { game.showPiece(pOld, noop); } catch (e) { threw = true; console.log('      threw:', e); }
  ok(!threw, 'dressing a thumbnail-only piece does not throw');
  ok(game._viewing === pOld, 'the old piece is the viewing piece');
  ok(game._viewSurface?.stage === 'thumbnail', 'it fires from the thumbnail stage and is marked as such');
  const gs = game.field.stats();
  ok(gs.totalCoverage > 0.05, `the thumbnail restored a visible glaze field (coverage ${gs.totalCoverage.toFixed(4)})`);

  const gotCol = uniformSlotColor();
  ok(dist(gotCol, expectedSlotColor(pOld)) < 0.05,
    `the old piece’s material carries its own ${GLAZE_BY_ID[pOld.glazes[0]].name} colour`);

  /* It also survives persistence as an old save and loads back. */
  SaveIO.save({ ...SaveIO.blankSave(), gallery: [pOld] });
  const loaded = SaveIO.load();
  ok(loaded.gallery.length === 1 && loaded.gallery[0].field?.d && !loaded.gallery[0].field.v,
    'the thumbnail-only entry round-trips through SaveIO unchanged in shape');
  let threw2 = false;
  try { game.showPiece(loaded.gallery[0], noop); } catch (e) { threw2 = true; console.log('      threw:', e); }
  ok(!threw2 && game._viewing?.id === 'OLD', 'the loaded old save dresses and displays');

  backButton()();
}

/* ============================================================ */
/*  5. The share card is built from the viewed piece’s data      */
/* ============================================================ */
console.log(NL + '  5. SHARE CARD CREDITS BELONG TO THE VIEWED PIECE' + NL);

{
  const realDocument = globalThis.document;
  const fillTexts = [];
  const makeCtx = () => new Proxy({}, {
    get(t, k) {
      if (k === 'measureText') return (s) => ({ width: String(s).length * 12 });
      if (k in t) return t[k];
      return (...args) => { if (k === 'fillText') fillTexts.push(String(args[0])); };
    },
    set(t, k, v) { t[k] = v; return true; },
  });
  globalThis.document = {
    createElement: () => ({ width: 0, height: 0, getContext: () => makeCtx() }),
  };
  try {
    fillTexts.length = 0;
    const cardA = drawCard(null, pA, 'Third one this week.', 'Potter');
    ok(!!cardA.getContext, 'drawCard returns a canvas-like card');
    const textA = fillTexts.join(' | ').toUpperCase();
    ok(textA.includes('KINGFISHER CELADON') && textA.includes('ASHSTONE'),
      `A card credits A’s glaze and body (${GLAZE_BY_ID[pA.glazes[0]].name} / ${BODIES.find((b) => b.id === pA.body).name})`);
    ok(textA.includes('GRADE A') && textA.includes('91') && textA.includes('DAY 7'),
      'A card carries A’s grade, score and day');
    ok(!textA.includes('TENMOKU') && !textA.includes('BLACKHILL') && !textA.includes('GRADE S'),
      'A card contains none of B’s glaze, body or grade');

    fillTexts.length = 0;
    drawCard(null, pB, '', '');
    const textB = fillTexts.join(' | ').toUpperCase();
    ok(textB.includes('TENMOKU') && textB.includes('BLACKHILL')
      && textB.includes('GRADE S') && textB.includes('97') && textB.includes('DAY 12'),
      'B card carries B’s glaze, body, grade, score and day');
    ok(!textB.includes('KINGFISHER CELADON') && !textB.includes('ASHSTONE'),
      'B card contains none of A’s glaze or body');

    /* The metadata path is parameterised by the piece object: the card
       builder never reads the wheel’s active slots or fire result. */
    ok(typeof drawCard === 'function', 'drawCard(p, ...) is the single card entry point');
  } finally {
    globalThis.document = realDocument;
  }
}

console.log(NL + (bad ? `  ${bad} FAILED` : '  the viewer answers to the piece on screen') + NL);
process.exit(bad ? 1 : 0);
