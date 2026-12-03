// IndexedDB 持久层：作品、天气序列、推演运行、稳定性分析、KV 元数据。
// 体素 Uint8Array 可被结构化克隆直接存入。
import type { WorkRecord, WeatherSequence, RunRecord, AnalysisRecord } from '../core/types';

const DB_NAME = 'sandscape-studio';
const DB_VERSION = 1;

let dbPromise: Promise<IDBDatabase> | null = null;

function openDB(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('works')) {
        const s = db.createObjectStore('works', { keyPath: 'id' });
        s.createIndex('updatedAt', 'updatedAt');
      }
      if (!db.objectStoreNames.contains('sequences')) db.createObjectStore('sequences', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('runs')) {
        const s = db.createObjectStore('runs', { keyPath: 'id' });
        s.createIndex('workId', 'workId');
        s.createIndex('createdAt', 'createdAt');
      }
      if (!db.objectStoreNames.contains('analyses')) {
        const s = db.createObjectStore('analyses', { keyPath: 'id' });
        s.createIndex('workId', 'workId');
      }
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv', { keyPath: 'key' });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbPromise;
}

function tx<T>(store: string, mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T> {
  return openDB().then((db) => new Promise<T>((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    const req = fn(s) as IDBRequest<T> | undefined;
    t.oncomplete = () => resolve(req ? req.result : (undefined as T));
    t.onerror = () => reject(t.error);
    if (req) { req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); }
  }));
}

export const idb = {
  async putWork(w: WorkRecord): Promise<void> { await tx('works', 'readwrite', (s) => s.put(w)); },
  async getWork(id: string): Promise<WorkRecord | undefined> {
    return tx<WorkRecord | undefined>('works', 'readonly', (s) => s.get(id) as IDBRequest<WorkRecord | undefined>);
  },
  async listWorks(): Promise<WorkRecord[]> {
    const all = await tx<WorkRecord[]>('works', 'readonly', (s) => s.getAll() as IDBRequest<WorkRecord[]>);
    return all.sort((a, b) => b.updatedAt - a.updatedAt);
  },
  async deleteWork(id: string): Promise<void> {
    await tx('works', 'readwrite', (s) => s.delete(id));
    // 连带清理运行与分析
    const runs = await this.runsForWork(id);
    for (const r of runs) await this.deleteRun(r.id);
    const ans = await this.analysesForWork(id);
    for (const a of ans) await this.deleteAnalysis(a.id);
  },

  async putSequence(q: WeatherSequence): Promise<void> { await tx('sequences', 'readwrite', (s) => s.put(q)); },
  async listSequences(): Promise<WeatherSequence[]> {
    const all = await tx<WeatherSequence[]>('sequences', 'readonly', (s) => s.getAll() as IDBRequest<WeatherSequence[]>);
    return all.sort((a, b) => a.id.localeCompare(b.id));
  },

  async putRun(r: RunRecord): Promise<void> { await tx('runs', 'readwrite', (s) => s.put(r)); },
  async getRun(id: string): Promise<RunRecord | undefined> {
    return tx<RunRecord | undefined>('runs', 'readonly', (s) => s.get(id) as IDBRequest<RunRecord | undefined>);
  },
  async runsForWork(workId: string): Promise<RunRecord[]> {
    const all = await tx<RunRecord[]>('runs', 'readonly', (s) => s.getAll() as IDBRequest<RunRecord[]>);
    return all.filter((r) => r.workId === workId).sort((a, b) => b.createdAt - a.createdAt);
  },
  async deleteRun(id: string): Promise<void> { await tx('runs', 'readwrite', (s) => s.delete(id)); },

  async putAnalysis(a: AnalysisRecord): Promise<void> { await tx('analyses', 'readwrite', (s) => s.put(a)); },
  async analysesForWork(workId: string): Promise<AnalysisRecord[]> {
    const all = await tx<AnalysisRecord[]>('analyses', 'readonly', (s) => s.getAll() as IDBRequest<AnalysisRecord[]>);
    return all.filter((a) => a.workId === workId).sort((a, b) => b.createdAt - a.createdAt);
  },
  async deleteAnalysis(id: string): Promise<void> { await tx('analyses', 'readwrite', (s) => s.delete(id)); },

  async kvGet<T>(key: string): Promise<T | undefined> {
    const rec = await tx<{ key: string; value: T } | undefined>('kv', 'readonly', (s) => s.get(key) as IDBRequest<{ key: string; value: T } | undefined>);
    return rec?.value;
  },
  async kvSet(key: string, value: unknown): Promise<void> {
    await tx('kv', 'readwrite', (s) => s.put({ key, value }));
  },
};

/** 首次启动播种内置作品与天气序列 */
export async function seedBuiltinsIfNeeded(): Promise<{ seeded: boolean; works: number }> {
  const flag = await idb.kvGet<number>('seed-version');
  if (flag && flag >= 1) return { seeded: false, works: 0 };
  const { buildTestWorks } = await import('../core/works');
  const { builtinWeatherSequences } = await import('../core/weather');
  const works = buildTestWorks();
  for (const w of works) await idb.putWork(w);
  for (const q of builtinWeatherSequences()) await idb.putSequence(q);
  await idb.kvSet('seed-version', 1);
  return { seeded: true, works: works.length };
}

/** 重置内置示例作品（保留用户自建） */
export async function resetBuiltinWorks(): Promise<void> {
  const { buildTestWorks } = await import('../core/works');
  for (const w of buildTestWorks()) {
    await idb.putWork(w);
  }
  const { builtinWeatherSequences } = await import('../core/weather');
  for (const q of builtinWeatherSequences()) await idb.putSequence(q);
  await idb.kvSet('seed-version', 1);
}
