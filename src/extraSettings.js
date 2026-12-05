/**
 * 声明，本项目仅帮助大家学习技术及娱乐，切勿将修改后的网站大规模传播及商用，以避免侵权！
 */

// 额外分数：修改数字
let extraScore = 1;

// 无敌模式：true 改为 false
let wuDi = true;

// 第一个水果：修改数字为 0-10, 0 为葡萄，9 为半个西瓜
let firstFruit = 0;

// 水果合成反转：false 改为 true
let reverseLevelUp = false;

// 指定生成的水果：默认值: 不开启反转 0-5 开启反转 6-11，修改对应数字即可控制随机生成的水果范围
const minRandomFruitNum = reverseLevelUp ? 6 : 0; // 生成随机水果最小值（0-10）0 为葡萄，9 为半个西瓜
const maxRandomFruitNum = reverseLevelUp ? 11 : 5; // 生成随机水果最大值（1-11）0 为葡萄，9 为半个西瓜
let setFruits = {
  // 指定前几次生成的水果，可填入任意数量的数字，0 为葡萄，9 为半个西瓜
  startFruits: reverseLevelUp ? [10, 10, 9, 8, 8, 7] : [0, 0, 1, 2, 2, 3],
  randomFunction: () => {
    return minRandomFruitNum + Math.floor(Math.random() * (maxRandomFruitNum - minRandomFruitNum));
  }
}

// 让水果更 Q 弹：false 改为大于 0 小于 1 的任意小数（推荐 0.9）
let fruitQTan = false;

// 让水果下落缓慢：false 改为大于 0 的任意数，值越大阻力越大，下落越慢（推荐 5）
let fruitSlowDown = false;

// 点击右上方图标更换水果：false 改为 true 即可
let clickChangeFruit = true;

// 广告链接：false 或为空字符串表示不会跳转到广告
let adLink = 'https://636f-codenav-8grj8px727565176-1256524210.tcb.qcloud.la/yupi_wechat.png';

// 修改网页标题：将 "合成大西瓜" 进行替换
document.getElementsByTagName("title")[0].innerText = '合成大西瓜';

// 开启选分弹窗：将 false 改为 true
let selectModal = false;

/**
 * 待落水果队列（FruitQueue）
 *
 * 换果道具与落果生成逻辑共同读写的唯一状态源（定义在全部配置项之后，
 * 保证 reverseLevelUp / clickChangeFruit / setFruits 等均已完成初始化）：
 * - 生成逻辑（GameFunction / InputController）只通过 peek() 取当前待落水果、
 *   在水果真正落下后通过 consume() 推进队列；
 * - 换果道具（MainGameUi.adsButtonFunc）通过 swapHead() 替换当前待落水果，
 *   替换结果会一直保留到该水果真正落下被 consume() 消费为止；
 * - 队列前几位固定为 firstFruit + startFruits，保证 startFruits 指定的
 *   前几次生成顺序不被换果打乱，之后按 setFruits.randomFunction() 继续补充。
 *
 * 挂到 window 上仅用于本地复现/调试（window.__FruitQueue），游戏内部直接引用全局变量。
 */
let FruitQueue = (function () {
  // 换果道具关闭或 setFruits 缺失时使用的兜底随机区间，同样跟随反转合成开关
  function fallbackRandom() {
    if (reverseLevelUp) {
      return 6 + Math.floor(Math.random() * 5); // 6-10
    }
    return Math.floor(Math.random() * 6); // 0-5
  }

  // 下一颗随机水果：始终落在当前允许的随机区间内，反转开启时区间随之切换
  function nextRandomFruit() {
    if (setFruits && typeof setFruits.randomFunction === 'function') {
      return setFruits.randomFunction();
    }
    return fallbackRandom();
  }

  // 队列头部为“当前待落水果”，后续元素为预备项
  let queue = [];

  // 始终预留至少一颗预备项，保证头部被消费后队列不会为空
  function fill() {
    if (setFruits && Array.isArray(setFruits.startFruits)) {
      const startFruits = setFruits.startFruits;
      // 第 1 颗是 firstFruit，之后依次是 startFruits[0..]，与原生成顺序一致
      while (queue.length < startFruits.length + 1) {
        queue.push(queue.length === 0 ? firstFruit : startFruits[queue.length - 1]);
      }
    }
    if (queue.length < 2) {
      queue.push(nextRandomFruit());
    }
  }

  return {
    // 每局开始/重开场景时重置（脚本本身不会随场景重载，需要游戏启动时显式调用）
    reset() {
      queue = [];
      fill();
      return this.snapshot();
    },
    // 当前待落水果（不消费）。队列为空时返回 null，调用方不应产生任何落果变化
    peek() {
      if (queue.length === 0) {
        fill();
      }
      return queue.length > 0 ? queue[0] : null;
    },
    // 当前待落水果真正落下后调用：弹出头部并按配置继续推进，不会重复消费同一项
    consume() {
      const dropped = queue.shift();
      fill();
      return dropped;
    },
    /**
     * 换果道具点击时调用，每次点击最多生效一次：
     * - 道具关闭（clickChangeFruit 为 false）或队列为空时返回 null，不产生任何落果变化；
     * - 否则用当前随机区间内的新水果替换当前待落水果（预备项保持不变），
     *   新水果保留到它被 consume() 消费；
     * - 返回值为新水果编号，null 表示本次点击未生效。
     */
    swapHead() {
      if (!clickChangeFruit || queue.length === 0) {
        return null;
      }
      const next = nextRandomFruit();
      queue[0] = next;
      return next;
    },
    // 只读快照，供本地验证/调试使用
    snapshot() {
      return queue.slice();
    }
  };
})();
window.__FruitQueue = FruitQueue;
