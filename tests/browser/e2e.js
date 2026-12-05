// 浏览器端到端测试（页内脚本）
// 由 scripts/e2e.js 通过 CDP 注入执行：真实点击 canvas、真实读 DOM。
//
// 断言原则：只断言"必须为真"的事，避开依赖时序的模糊值。
// 例如"第一波清空"这种要等 20 秒以上，改成"在超时内至少击杀 1 只"，否则换台机器就飘。
(async () => {
  const steps = [];
  const errors = [];
  const log = (k, v) => steps.push([k, v]);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  if (!window.__game) return { fatal: "window.__game 未挂载", steps, errors };
  const G = window.__game;
  const canvas = document.getElementById("board");
  if (!canvas) return { fatal: "canvas 缺失", steps, errors };

  const clickCell = async (col, row) => {
    const r = canvas.getBoundingClientRect();
    const x = r.left + ((col + 0.5) * 60 * r.width) / 960;
    const y = r.top + ((row + 0.5) * 60 * r.height) / 600;
    canvas.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, clientX: x, clientY: y, pointerId: 1 }));
    canvas.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, cancelable: true, clientX: x, clientY: y, pointerId: 1 }));
    await sleep(30);
  };
  const pick = async (type) => {
    document.querySelector(`.card[data-type="${type}"]`).click();
    await sleep(20);
  };

  G.restart();
  await sleep(100);

  // 基础状态
  log("shopCards", document.querySelectorAll(".card").length);
  log("startCoins", G.snapshot().coins);
  log("initialSelection", G.selectedType);

  // 没选塔时点草地不应该建造
  await clickCell(5, 0);
  log("towersWithoutSelection", G.snapshot().towers);

  // 一次只放一座：放下后自动松开
  await pick("cannon");
  await clickCell(5, 0);
  log("towersAfterFirstPlace", G.snapshot().towers);
  log("selectionAfterPlace", G.selectedType);
  log("coinsAfterBuild", G.snapshot().coins);
  await clickCell(6, 0);
  log("towersAfterSecondClick", G.snapshot().towers);

  // 路径格必须拒绝
  await pick("cannon");
  await clickCell(2, 2);
  log("towersAfterPathClick", G.snapshot().towers);

  // 升级 / 拆除
  await clickCell(5, 0);
  const upBtn = document.getElementById("upBtn");
  log("upgradeLabel", upBtn ? upBtn.textContent.trim() : null);
  if (upBtn) upBtn.click();
  await sleep(40);
  log("levelAfterUpgrade", G.state.towers[0].level);
  document.getElementById("sellBtn").click();
  await sleep(40);
  log("towersAfterSell", G.snapshot().towers);

  // 暂停：冻结 + 禁止开波
  // 建两座塔再打——单座 L1 塔打不穿第 1 波是设计使然，不是缺陷，
  // 所以断言"至少击杀一只"必须建立在合理的最低配置上。
  await pick("cannon");
  await clickCell(5, 0);
  await pick("cannon");
  await clickCell(5, 3);
  document.getElementById("pauseBtn").click();
  await sleep(60);
  const t1 = G.state.time;
  await sleep(250);
  log("pausedFreezes", Math.abs(G.state.time - t1) < 1e-9);
  const waveBefore = G.state.wave;
  document.getElementById("startBtn").click();
  await sleep(80);
  log("startBlockedWhilePaused", G.state.wave === waveBefore);

  // 暂停期间切换倍速必须被拒：按钮置灰，点击与逻辑调用都改不动 speed
  const speedBeforePause = G.state.speed;
  const speedBtnEl = document.getElementById("speedBtn");
  log("speedDisabledWhilePaused", speedBtnEl.disabled);
  speedBtnEl.click();
  await sleep(30);
  log("speedBlockedWhilePaused", G.state.speed === speedBeforePause);

  // 暂停期间升级 / 拆除必须被拒：点开 (5,0) 的旧塔，面板按钮应置灰，
  // 直调 __game API 也返回失败且状态不变
  await clickCell(5, 0);
  await sleep(40);
  log("inspectOpenWhilePaused", document.getElementById("inspect").classList.contains("active"));
  const upBtnEl = document.getElementById("upBtn");
  const sellBtnEl = document.getElementById("sellBtn");
  log("upgradeBtnDisabledWhilePaused", upBtnEl ? upBtnEl.disabled : null);
  log("sellBtnDisabledWhilePaused", sellBtnEl ? sellBtnEl.disabled : null);
  const pausedTowerId = G.selectedTowerId;
  const pausedTower = G.state.towers.find((t) => t.id === pausedTowerId);
  const levelBeforePauseAction = pausedTower ? pausedTower.level : null;
  const coinsBeforePauseAction = G.snapshot().coins;
  const upRes = G.upgrade(pausedTowerId);
  const sellRes = G.sell(pausedTowerId);
  await sleep(30);
  const pausedTowerAfter = G.state.towers.find((t) => t.id === pausedTowerId);
  log(
    "upgradeBlockedWhilePaused",
    upRes.ok === false && pausedTowerAfter && pausedTowerAfter.level === levelBeforePauseAction
      && G.snapshot().coins === coinsBeforePauseAction,
  );
  log("sellBlockedWhilePaused", sellRes.ok === false && G.snapshot().towers === 2);

  document.getElementById("pauseBtn").click();
  await sleep(120);

  // 开波 → 倍速 → 至少击杀一只（不依赖整波清空，避免时序抖动）
  document.getElementById("startBtn").click();
  await sleep(80);
  log("phaseAfterStart", G.snapshot().phase);
  document.getElementById("speedBtn").click();
  document.getElementById("speedBtn").click();
  log("speed", G.state.speed);

  let killed = false;
  for (let i = 0; i < 120; i += 1) {
    await sleep(120);
    if (G.state.stats.kills > 0) { killed = true; break; }
  }
  log("killedAtLeastOne", killed);
  log("killsAfterWave1", G.state.stats.kills);
  log("hpAfterWave1", G.state.hp);
  log("towersOnline", G.snapshot().towers);
  log("enemiesSeen", G.state.stats.kills > 0 || G.snapshot().enemies > 0);

  // 结算面板：构造最后一波清空
  G.state.wave = 15;
  G.state.phase = "wave";
  G.state.pending = [];
  G.state.enemies = [];
  await sleep(300);
  log("overlayVisible", !document.getElementById("overlay").hidden);
  log("overlayTitle", document.getElementById("overlayTitle").textContent);
  log("startBtnDisabled", document.getElementById("startBtn").disabled);
  log("speedBtnDisabled", document.getElementById("speedBtn").disabled);

  // 重开
  document.getElementById("againBtn").click();
  await sleep(150);
  log("restartCoins", G.snapshot().coins);
  log("restartWave", G.snapshot().wave);
  log("restartTowers", G.snapshot().towers);
  log("overlayHiddenAfterRestart", document.getElementById("overlay").hidden);

  // 完整收尾：旧局队列 / 投射物 / 在场单位 / 特效全部清空，暂停与倍速归位
  log("restartPending", G.state.pending.length);
  log("restartProjectiles", G.state.projectiles.length);
  log("restartEnemies", G.state.enemies.length);
  log("restartParticles", G.state.particles.length);
  log("restartFloats", G.state.floats.length);
  log("restartPaused", G.state.paused);
  log("restartSpeed", G.state.speed);
  log("hoverClearedAfterRestart", G.hover === null);
  log("inspectInactiveAfterRestart", !document.getElementById("inspect").classList.contains("active"));
  log("inspectBodyReset", document.getElementById("inspectBody").querySelector("#upBtn") === null
    && document.getElementById("inspectBody").querySelector("#sellBtn") === null);

  // 关键回归：点击旧塔 (5,0) 的位置——新局那里是空草地，
  // 绝不能因为选中 id / 面板缓存残留而打开旧塔的升级 / 拆除面板
  await clickCell(5, 0);
  await sleep(50);
  log("inspectActiveAfterOldCellClick", document.getElementById("inspect").classList.contains("active"));
  log("upBtnAfterOldCellClick", Boolean(document.getElementById("upBtn")));
  log("sellBtnAfterOldCellClick", Boolean(document.getElementById("sellBtn")));
  log("selectedTowerIdAfterOldCellClick", G.selectedTowerId);

  return { steps, errors };
})()
