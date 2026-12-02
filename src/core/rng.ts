/**
 * 确定性随机与哈希工具。
 *
 * 风蚀推演的可复现性是本系统的第一优先级：
 * - 推演过程不使用 Math.random / Date.now；
 * - 每个体素每天的侵蚀判定使用 (seed, day, voxelIndex) 的无状态哈希，
 *   与遍历顺序、Worker 调度、分块方式完全无关；
 * - 天气序列由 mulberry32(seed) 生成，种子随推演配置一起持久化；
 * - 结果校验和覆盖配置、每周外形与事件日志，可跨进程重跑比对。
 */

/** FNV-1a 32 位字符串哈希 */
export function hashString32(s: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** splitmix32 终混函数 */
export function splitmix32(x: number): number {
  x = (x + 0x9e3779b9) >>> 0;
  let z = x;
  z = Math.imul(z ^ (z >>> 16), 0x85ebca6b);
  z = Math.imul(z ^ (z >>> 13), 0xc2b2ae35);
  z = (z ^ (z >>> 16)) >>> 0;
  return z;
}

/**
 * 由若干整数生成 [0,1) 确定性伪随机数。
 * 同样的输入永远得到同样的输出，且各输入位混合良好。
 */
export function hash01(...nums: number[]): number {
  let h = 2166136261 >>> 0;
  for (let k = 0; k < nums.length; k++) {
    h ^= nums[k] >>> 0;
    h = Math.imul(h, 16777619);
  }
  return splitmix32(h) / 4294967296;
}

/** 经典 seeded PRNG（mulberry32），用于天气序列等顺序生成场景 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** FNV-1a 字节数组校验和 */
export function fnvBytes(bytes: Uint8Array, h: number = 2166136261): number {
  for (let i = 0; i < bytes.length; i++) {
    h ^= bytes[i];
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** 多个字节段的链式 FNV */
export function fnvChain(parts: Array<Uint8Array | string>, h: number = 2166136261): number {
  for (const p of parts) {
    if (typeof p === 'string') {
      for (let i = 0; i < p.length; i++) {
        h ^= p.charCodeAt(i);
        h = Math.imul(h, 16777619);
      }
    } else {
      h = fnvBytes(p, h);
    }
  }
  return h >>> 0;
}

export function toHex8(n: number): string {
  return (n >>> 0).toString(16).padStart(8, '0');
}

/** 坐标三元组的稳定哈希（用于体素颜色颗粒变化） */
export function coordHash01(x: number, y: number, z: number, salt: number = 0): number {
  return hash01(x * 73856093 ^ y * 19349663 ^ z * 83492791 ^ salt * 2654435761);
}
