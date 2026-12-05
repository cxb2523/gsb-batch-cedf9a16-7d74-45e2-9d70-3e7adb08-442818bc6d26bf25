// 重开收尾 / 暂停准入 / 倍速一致性的回归测试
// 对应验收：
//   1. 战斗中重开 → 金币 320、塔 0、波次 0、待生成队列与投射物为空，
//      且怪物 / 粒子 / 飘字 / 事件 / 暂停 / 倍速 / 计时全部归位；
//   2. 重开后旧塔位置在新状态里没有塔（UI 层点击该格不会打开旧塔面板，
//      浏览器侧由 tests/browser/e2e.js 真实点击守护）；
//   3. 暂停期间切换倍速、开波、升级、拆除一律被拒，恢复后敌人从暂停值继续；
//   4. 1× 与 3× 在同一游戏时刻的 hp / kills / wave / time 一致。
import test from "node:test";
import assert from "node:assert/strict";

import {
  TOWERS, TOWER_ORDER, WAVE_COUNT, CARROT_HP, BUILD_TIME, ECONOMY,
} from "../js/data.js";
import { hudViewModel } from "../js/hudvm.js";
import {
  createGame, restartGame, resetGame, placeTower, upgradeTower, sellTower,
  startWave, update, togglePause, cycleSpeed, towerAt, snapshot, PHASE,
} from "../js/game.js";

const HUD_CFG = {
  WAVE_COUNT,
  CARROT_HP,
  nextWave: "",
  banner: "",
  cardIds: TOWER_ORDER,
  cardCost: (id) => TOWERS[id].cost,
};

/** 把一局游戏搅成"战斗中、脏状态"：有塔、有升级、开了波、跑过帧、切过倍速、还暂停过 */
function dirtyGame() {
  const s = createGame(20260101);
  s.coins = 9999;
  const first = placeTower(s, 5, 0, "cannon");
  assert.ok(first.ok);
  placeTower(s, 5, 3, "ice");
  upgradeTower(s, first.tower.id);
  startWave(s);
  // 推进 6 秒：真实产生过怪物 / 投射物 / 命中特效 / 飘字 / 击杀
  for (let i = 0; i < 60 * 6; i += 1) update(s, 1 / 60);
  cycleSpeed(s); // 1 → 2
  togglePause(s); // 暂停（此时 speed=2）
  // 再手动塞一批"旧局残留"集合元素，确保收尾按数组清空而不是只换对象
  s.pending.push({ at: 999, type: "boss", scale: 4, lane: 0 });
  s.projectiles.push({ id: 9001, x: 1, y: 1, targetId: -1, tx: 0, ty: 0, life: 1 });
  s.particles.push({ x: 1, y: 1, life: 0.2, kind: "pop" });
  s.floats.push({ x: 1, y: 1, text: "+9", life: 0.8, kind: "coin" });
  s.events.push({ type: "wave-start", wave: 1 });
  return s;
}

// ---------------- restartGame：完整收尾契约 ----------------
test("restartGame 把战斗中的脏状态完整复位到开局契约", () => {
  const s = dirtyGame();
  const oldRefs = {
    pending: s.pending,
    enemies: s.enemies,
    projectiles: s.projectiles,
    particles: s.particles,
    floats: s.floats,
    towers: s.towers,
    events: s.events,
  };
  assert.ok(s.towers.length > 0 && s.wave >= 1, "前置：确实是一局进行中的脏局");

  const ret = restartGame(s, 777);
  assert.equal(ret, s, "restartGame 在同一个 state 对象上原地复位并返回它");
  assert.equal(resetGame, restartGame, "resetGame 是同一收尾入口的语义别名");

  // 验收要求的四个硬指标
  assert.equal(s.coins, 320, "重开后金币回到 320");
  assert.equal(s.coins, ECONOMY.startCoins);
  assert.equal(s.towers.length, 0, "重开后塔数为 0");
  assert.equal(s.wave, 0, "重开后波次为 0");
  assert.equal(s.pending.length, 0, "待生成队列清空");
  assert.equal(s.projectiles.length, 0, "投射物清空");

  // 其余旧局痕迹一并收尾
  assert.equal(s.enemies.length, 0, "怪物清空");
  assert.equal(s.particles.length, 0, "粒子清空");
  assert.equal(s.floats.length, 0, "飘字清空");
  assert.equal(s.events.length, 0, "事件队列清空");
  assert.equal(s.phase, PHASE.BUILD);
  assert.equal(s.paused, false, "暂停状态复位");
  assert.equal(s.speed, 1, "倍速复位为 1×");
  assert.equal(s.time, 0, "游戏时间归零");
  assert.equal(s.hp, CARROT_HP, "生命回到满值");
  assert.equal(s.maxHp, CARROT_HP);
  assert.equal(s.buildTimer, BUILD_TIME, "布防倒计时复位");
  assert.deepEqual(s.stats, { kills: 0, leaks: 0, built: 0, spent: 0, earned: 0 });
  assert.equal(s.nextId, 1, "id 计数器复位，新局不会复用旧塔/旧弹 id");
  assert.equal(s.seed, 777);
  assert.equal(s.shake.t, 0);
  assert.equal(s.carrotFlinch, 0);
  assert.equal(s.waveStartTime, undefined, "开波时间基准等派生字段不得残留");

  // 握着旧数组引用的外部代码也应看到空集合（原地清空先于字段覆盖）
  for (const [key, arr] of Object.entries(oldRefs)) {
    assert.equal(arr.length, 0, `旧集合 ${key} 的残留引用也应被清空`);
  }

  const snap = snapshot(s);
  assert.deepEqual(snap, {
    phase: PHASE.BUILD, paused: false, speed: 1, coins: 320, hp: CARROT_HP,
    wave: 0, towers: 0, enemies: 0, buildTimer: BUILD_TIME, kills: 0, leaks: 0,
  });
});

test("不传 seed 时保留原 seed；重开后状态机与操作立刻可用", () => {
  const s = dirtyGame();
  const seedBefore = s.seed;
  restartGame(s);
  assert.equal(s.seed, seedBefore);
  const r = placeTower(s, 5, 0, "cannon");
  assert.ok(r.ok, "重开后可以立刻建塔");
  assert.equal(cycleSpeed(s).speed, 2, "重开后倍速循环从 1× 重新开始");
  assert.equal(startWave(s).ok, true, "重开后可以立刻开波");
  assert.equal(s.wave, 1);
});

test("重开后旧塔位置查不到旧塔，旧塔对象引用不再可达", () => {
  const s = createGame(1);
  s.coins = 9999;
  const oldTower = placeTower(s, 5, 0, "cannon").tower;
  placeTower(s, 5, 3, "ice");
  startWave(s);
  for (let i = 0; i < 120; i += 1) update(s, 1 / 60);

  restartGame(s);

  assert.equal(towerAt(s, 5, 0), null, "旧塔位置在新局是空格");
  assert.equal(towerAt(s, 5, 3), null);
  assert.equal(s.towers.find((t) => t.id === oldTower.id), undefined, "旧塔 id 在新局不存在");
  // 即便外部还握着旧塔对象，它也不属于新局状态
  assert.notEqual(oldTower, s.towers[0]);
});

test("暂停中重开：旧暂停态不会冻住新局", () => {
  const s = createGame(1);
  startWave(s);
  for (let i = 0; i < 30; i += 1) update(s, 1 / 60); // 0.5 秒，第一只必已出生
  cycleSpeed(s); // → 2
  togglePause(s);
  assert.equal(s.paused, true);
  assert.equal(s.speed, 2);
  assert.ok(s.enemies.length >= 1, "前置：波次中已有敌人");

  restartGame(s);
  assert.equal(s.paused, false);
  assert.equal(s.speed, 1);
  assert.equal(s.phase, PHASE.BUILD);

  update(s, 1 / 60);
  assert.ok(s.time > 0, "重开后的新局应正常推进，而不是沿用旧局的暂停冻结");
  assert.ok(s.buildTimer < BUILD_TIME, "布防倒计时开始走动");
});

test("重开清空事件队列，下一帧不会补放旧局事件", () => {
  const s = createGame(1);
  s.events.push({ type: "wave-start", wave: 9 });
  s.events.push({ type: "lost" });
  restartGame(s);
  assert.deepEqual(s.events, []);
  const evs = update(s, 1 / 60);
  assert.ok(!evs.some((e) => e.type === "wave-start" || e.type === "lost"), "旧局事件不得在新局补放");
});

// ---------------- 暂停准入：四个动作都被拒 ----------------
test("布防阶段暂停：开波 / 倍速 / 建造 / 升级 / 拆除全部被拒绝且状态不变", () => {
  const s = createGame(1);
  s.coins = 9999;
  const tower = placeTower(s, 5, 0, "cannon").tower;
  const coinsBefore = s.coins;
  const levelBefore = tower.level;

  togglePause(s);
  assert.equal(s.paused, true);

  // 开波
  const wave = startWave(s);
  assert.equal(wave.ok, false);
  assert.match(wave.reason, /不能开波|现在不能开波/);
  assert.equal(s.wave, 0, "暂停时开波不得推进波次");
  assert.equal(s.phase, PHASE.BUILD);

  // 倍速（本任务补上的缺口：此前暂停中可以切倍速）
  const speed = cycleSpeed(s);
  assert.equal(speed.ok, false);
  assert.match(speed.reason, /暂停/);
  assert.equal(s.speed, 1, "暂停时倍速保持 1×");

  // 建造
  assert.equal(placeTower(s, 5, 1, "cannon").ok, false);
  assert.equal(s.towers.length, 1);

  // 升级
  const up = upgradeTower(s, tower.id);
  assert.equal(up.ok, false);
  assert.match(up.reason, /暂停/);
  assert.equal(tower.level, levelBefore, "暂停时升级不得改变等级");
  assert.equal(s.coins, coinsBefore, "暂停时升级不得扣金币");

  // 拆除
  const sell = sellTower(s, tower.id);
  assert.equal(sell.ok, false);
  assert.match(sell.reason, /暂停/);
  assert.equal(s.towers.length, 1, "暂停时拆除不得移除塔");
  assert.equal(s.coins, coinsBefore, "暂停时拆除不得加退款");

  // 重开永远允许——且重开后暂停被解除
  assert.equal(restartGame(s).paused, false);
  assert.equal(s.paused, false);
});

test("HUD 视图模型在暂停时把倍速按钮置灰（终局外的唯一新条件）", () => {
  const running = hudViewModel(createGame(1), HUD_CFG);
  assert.equal(running.speedDisabled, false);

  const paused = createGame(1);
  togglePause(paused);
  const vm = hudViewModel(paused, HUD_CFG);
  assert.equal(vm.speedDisabled, true, "暂停时 speedBtn 应 disabled");
  assert.equal(vm.startDisabled, true, "暂停时开波按钮同样 disabled");
  assert.equal(vm.pauseDisabled, false, "暂停按钮本身必须保持可用以便恢复");

  const over = createGame(1);
  over.phase = PHASE.LOST;
  assert.equal(hudViewModel(over, HUD_CFG).speedDisabled, true, "终局倍速按钮仍禁用");
});

// ---------------- 暂停冻结 / 恢复续进 ----------------
test("暂停期间世界完全冻结，恢复后敌人从暂停时的进度继续", () => {
  const s = createGame(1);
  startWave(s);
  // 推进 2 秒，让第一只小怪出生并沿路径移动
  for (let i = 0; i < 120; i += 1) update(s, 1 / 60);
  const e = s.enemies[0];
  assert.ok(e, "前置：第一波已出生敌人");
  const progressAtPause = e.progress;
  const xAtPause = e.x;
  const yAtPause = e.y;
  const timeAtPause = s.time;
  const pendingAtPause = s.pending.length;
  assert.ok(progressAtPause > 0, "敌人应已经移动");

  togglePause(s);
  // 暂停期间喂多少真实时间都不应推进
  for (let i = 0; i < 12; i += 1) update(s, 0.5);
  assert.equal(s.time, timeAtPause, "暂停冻结游戏时钟");
  assert.equal(e.progress, progressAtPause, "暂停冻结敌人进度");
  assert.equal(e.x, xAtPause, "暂停冻结敌人坐标 x");
  assert.equal(e.y, yAtPause, "暂停冻结敌人坐标 y");
  assert.equal(s.pending.length, pendingAtPause, "暂停冻结待生成队列");

  // 恢复后跑一个固定步长：进度增量必须恰好是 speed×系数×dt，
  // 而不是从 0 重走、也不是把暂停的时间一次性补上
  togglePause(s);
  assert.equal(s.paused, false);
  update(s, 1 / 60);
  const expected = progressAtPause + e.speed * e.slowFactor * (1 / 60);
  assert.ok(
    Math.abs(e.progress - expected) < 1e-9,
    `恢复后进度应从 ${progressAtPause} 继续到 ${expected}，实际 ${e.progress}`,
  );
  assert.ok(e.progress > progressAtPause, "恢复后敌人确实继续前进");
});

test("暂停期间挂起的生成时刻在恢复后按原时间表生效", () => {
  const s = createGame(1);
  startWave(s); // 第一只 at=0，第二只 at=1.1
  for (let i = 0; i < 60; i += 1) update(s, 1 / 60); // 1 秒
  const pendingBefore = s.pending.length; // 至少还有 at=1.1 的那只
  togglePause(s);
  update(s, 10); // 暂停 10 秒真实时间
  assert.equal(s.pending.length, pendingBefore, "暂停不消化生成队列");
  togglePause(s);
  // 再推进 0.3 秒游戏时间（累计约 1.3s），at=1.1 的怪物应已出生，留足浮点余量
  for (let i = 0; i < 18; i += 1) update(s, 1 / 60);
  assert.ok(s.enemies.length >= 2, `恢复后队列按原 at 表生成，敌人数量 ${s.enemies.length}`);
});

// ---------------- 倍速一致性（验收硬指标） ----------------
test("1× 与 3× 在同一游戏时刻的 hp/kills/wave/time 完全一致", () => {
  const play = (speed) => {
    const s = createGame(2026);
    s.speed = speed;
    s.coins = 9999;
    placeTower(s, 5, 0, "cannon");
    placeTower(s, 5, 3, "cannon");
    upgradeTower(s, s.towers[0].id);
    startWave(s);
    // 到达同一游戏时刻（30 秒）所需的真实帧：3× 每帧多跑固定步
    const frames = speed === 1 ? 60 * 30 : (60 * 30) / speed;
    for (let i = 0; i < frames; i += 1) update(s, 1 / 60);
    return {
      hp: s.hp,
      kills: s.stats.kills,
      wave: s.wave,
      time: Math.round(s.time * 1000) / 1000,
    };
  };
  assert.deepEqual(play(1), play(3));
});

test("重开后的新局在 1× 与 3× 下同样逐字段一致", () => {
  const playAfterRestart = (speed) => {
    const s = createGame(99);
    // 先制造一局脏局再重开，验证重开本身不破坏确定性
    s.coins = 123;
    s.wave = 4;
    s.pending.push({ at: 1, type: "grunt", scale: 1.66, lane: 0 });
    restartGame(s, 99);
    s.speed = speed;
    placeTower(s, 5, 0, "cannon");
    startWave(s);
    const frames = speed === 1 ? 60 * 20 : (60 * 20) / speed;
    for (let i = 0; i < frames; i += 1) update(s, 1 / 60);
    return {
      hp: s.hp,
      kills: s.stats.kills,
      wave: s.wave,
      time: Math.round(s.time * 1000) / 1000,
      coins: Math.floor(s.coins),
      towers: s.towers.length,
    };
  };
  assert.deepEqual(playAfterRestart(1), playAfterRestart(3));
});
