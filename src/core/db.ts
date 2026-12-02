/**
 * IndexedDB 持久化层：作品（体素四平面 + 沙料参数 + 天气配置 + 缩略图）
 * 与推演运行摘要（指标 / 事件 / 校验和）。
 * 体素平面为 Uint8Array，可被结构化克隆直接存入。
 */
import type { FieldArrays, SandMaterial, WorkKind } from './types';
import type { DayMetric, CollapseEvent, SimSummary } from './simulation';

const DB_NAME = 'sand-sculpture-studio';
const DB_VERSION = 1;
const STORE_WORKS = 'works';
const STORE_RUNS = 'runs';
const STORE_KV = 'kv';

export interface WorkRecord {
  id: string;
  name: string;
  kind: WorkKind;
  description: string;
  createdAt: number;
  updatedAt: number;
  material: SandMaterial;
  field: FieldArrays;
  /** 天气预设 id 与随机种子（序列由二者确定性生成；用户微调后可存 customWeather） */
  weatherPresetId: string;
  weatherSeed: number;
  customWeather?: import('./types').WeatherDay[];
  thumbnail: string; // dataURL（可空）
  builtin?: boolean;
}

export interface RunRecord {
  id: string;
  workId: string;
  createdAt: number;
  seed: number;
  configHash: string;
  resultHash: string;
  algoVersion: string;
  elapsedMs: number;
  reproducible: boolean | null;
  summary: SimSummary;
  days: DayMetric[];
  events: CollapseEvent[];
  weekly: Array<{ week: number; day: number; checksum: number; volume: number }>;
}

class Db {
  private dbp: Promise<IDBDatabase> | null = null;

  private open(): Promise<IDBDatabase> {
    if (this.dbp) return this.dbp;
    this.dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_WORKS)) {
          const ws = db.createObjectStore(STORE_WORKS, { keyPath: 'id' });
          ws.createIndex('updatedAt', 'updatedAt');
        }
        if (!db.objectStoreNames.contains(STORE_RUNS)) {
          const rs = db.createObjectStore(STORE_RUNS, { keyPath: 'id' });
          rs.createIndex('workId', 'workId');
        }
        if (!db.objectStoreNames.contains(STORE_KV)) db.createObjectStore(STORE_KV);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return this.dbp;
  }

  private tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    return this.open().then(
      (db) =>
        new Promise<T>((resolve, reject) => {
          const t = db.transaction(store, mode);
          const req = fn(t.objectStore(store));
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        }),
    );
  }

  async putWork(w: WorkRecord): Promise<void> {
    await this.tx(STORE_WORKS, 'readwrite', (s) => s.put(w));
  }

  async getWork(id: string): Promise<WorkRecord | undefined> {
    return this.tx<WorkRecord | undefined>(STORE_WORKS, 'readonly', (s) => s.get(id) as IDBRequest<WorkRecord | undefined>);
  }

  async getAllWorks(): Promise<WorkRecord[]> {
    const all = await this.tx<WorkRecord[]>(STORE_WORKS, 'readonly', (s) => s.getAll() as IDBRequest<WorkRecord[]>);
    return all.sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async deleteWork(id: string): Promise<void> {
    await this.tx(STORE_WORKS, 'readwrite', (s) => s.delete(id));
    // 连带删除运行记录
    const db = await this.open();
    await new Promise<void>((resolve) => {
      const t = db.transaction(STORE_RUNS, 'readwrite');
      const idx = t.objectStore(STORE_RUNS).index('workId');
      const curReq = idx.openCursor(IDBKeyRange.only(id));
      curReq.onsuccess = () => {
        const cur = curReq.result;
        if (cur) {
          cur.delete();
          cur.continue();
        } else resolve();
      };
      curReq.onerror = () => resolve();
    });
  }

  async putRun(r: RunRecord): Promise<void> {
    await this.tx(STORE_RUNS, 'readwrite', (s) => s.put(r));
  }

  async getRunsForWork(workId: string): Promise<RunRecord[]> {
    const db = await this.open();
    return new Promise<RunRecord[]>((resolve, reject) => {
      const t = db.transaction(STORE_RUNS, 'readonly');
      const req = t.objectStore(STORE_RUNS).index('workId').getAll(IDBKeyRange.only(workId));
      req.onsuccess = () => resolve((req.result as RunRecord[]).sort((a, b) => b.createdAt - a.createdAt));
      req.onerror = () => reject(req.error);
    });
  }

  async getKv<T>(key: string): Promise<T | undefined> {
    return this.tx<T | undefined>(STORE_KV, 'readonly', (s) => s.get(key) as IDBRequest<T | undefined>);
  }

  async setKv<T>(key: string, value: T): Promise<void> {
    await this.tx(STORE_KV, 'readwrite', (s) => s.put(value, key));
  }
}

export const db = new Db();

/** 生成短 id */
export function uid(prefix: string = 'w'): string {
  const rnd = (crypto as Crypto | undefined)?.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.floor(Math.random() * 1e9).toString(36)}`;
  return `${prefix}-${rnd.replace(/-/g, '').slice(0, 12)}`;
}
