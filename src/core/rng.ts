// 确定性随机数：风蚀结果可复现的基础。
// 所有推演随机都必须来自这里（或由种子派生），禁止在推演路径中使用 Math.random / Date.now。

/** mulberry32 —— 快速、可种子化的 PRNG */
export class Rng {
  private state: number;
  readonly seed: number;

  constructor(seed: number) {
    this.seed = seed >>> 0;
    this.state = this.seed;
  }

  /** [0,1) */
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  /** [min,max) */
  range(min: number, max: number): number {
    return min + (max - min) * this.next();
  }

  /** 整数 [min,max] 闭区间 */
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }

  /** 高斯近似（Box-Muller 一次） */
  gauss(mean = 0, sd = 1): number {
    const u = Math.max(1e-12, this.next());
    const v = this.next();
    return mean + sd * Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }

  /** 派生独立子序列（不同模块用不同 salt，保证互不干扰且整体确定） */
  fork(salt: number): Rng {
    return new Rng((this.seed ^ Math.imul(salt | 0, 0x9e3779b9)) >>> 0);
  }
}

/** 字符串 -> 32 位哈希（FNV-1a），用于配置指纹 */
export function hashString(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** 字节数组的快速哈希（FNV-1a over bytes），用于快照指纹 / 复现校验 */
export function hashBytes(buf: Uint8Array): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < buf.length; i++) {
    const b = buf[i];
    h1 ^= b;
    h1 = Math.imul(h1, 0x01000193);
    h2 = Math.imul(h2 ^ b, 0x85ebca6b);
    h2 = (h2 >>> 13) ^ h2;
  }
  return (h1 >>> 0).toString(16).padStart(8, '0') + (h2 >>> 0).toString(16).padStart(8, '0');
}

/** 组合多个数字为种子 */
export function combineSeeds(...nums: number[]): number {
  let h = 0x12345678 >>> 0;
  for (const n of nums) {
    h = Math.imul(h ^ (n >>> 0), 0x9e3779b9);
    h ^= h >>> 16;
    h = Math.imul(h, 0x85ebca6b);
    h ^= h >>> 13;
  }
  return h >>> 0;
}
