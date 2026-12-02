/**
 * 应用级上下文：作品编辑会话（内存中的活 VoxelField）、
 * 最新推演结果缓存、IndexedDB 读写与内置作品播种。
 */
import { db, uid, type WorkRecord, type RunRecord } from '../core/db';
import { VoxelField } from '../core/VoxelField';
import { createBuiltinWorks, blankMaterial } from '../core/testWorks';
import { renderThumbnail } from '../three/thumbnail';
import type { SandMaterial, WeatherDay, WorkKind } from '../core/types';
import type { SimResult } from '../core/simulation';

export interface WorkSession {
  id: string;
  name: string;
  kind: WorkKind;
  description: string;
  material: SandMaterial;
  weatherPresetId: string;
  weatherSeed: number;
  customWeather?: WeatherDay[];
  field: VoxelField;
  thumbnail: string;
  createdAt: number;
  updatedAt: number;
  builtin?: boolean;
  dirty: boolean;
  lastSavedAt: number;
}

const SEED_KEY = 'seeded-builtins-v1';

export class AppContext {
  sessions = new Map<string, WorkSession>();
  /** 每个作品最近一次完整推演结果（含周快照体素），供各页共享 */
  latestRuns = new Map<string, SimResult>();
  /** 复现校验结论（最近一次） */
  verifyState = new Map<string, { reproducible: boolean; hashA: string; hashB: string }>();

  /** 首次启动播种三套内置测试作品（含缩略图） */
  async seedBuiltins(onProgress?: (msg: string) => void): Promise<void> {
    const flag = await db.getKv<boolean>(SEED_KEY);
    if (flag) return;
    const seeds = createBuiltinWorks();
    for (let i = 0; i < seeds.length; i++) {
      const s = seeds[i];
      onProgress?.(`正在生成内置测试作品 ${i + 1}/${seeds.length}：${s.name}`);
      let thumb = '';
      try {
        thumb = renderThumbnail(s.field, s.material.sandColor);
      } catch (e) {
        console.warn('缩略图生成失败', e);
      }
      const now = Date.now();
      const record: WorkRecord = {
        id: s.id,
        name: s.name,
        kind: 'builtin',
        description: s.description,
        createdAt: now - (seeds.length - i) * 86400000,
        updatedAt: now,
        material: s.material,
        field: s.field.toJSON(),
        weatherPresetId: s.weatherPresetId,
        weatherSeed: s.weatherSeed,
        thumbnail: thumb,
        builtin: true,
      };
      await db.putWork(record);
    }
    await db.setKv(SEED_KEY, true);
  }

  /** 打开作品：优先内存会话，否则从 IDB 装载 */
  async openWork(id: string): Promise<WorkSession> {
    const cached = this.sessions.get(id);
    if (cached) return cached;
    const rec = await db.getWork(id);
    if (!rec) throw new Error(`作品不存在：${id}`);
    const session: WorkSession = {
      id: rec.id,
      name: rec.name,
      kind: rec.kind,
      description: rec.description,
      material: { ...rec.material },
      weatherPresetId: rec.weatherPresetId,
      weatherSeed: rec.weatherSeed,
      customWeather: rec.customWeather,
      field: VoxelField.fromArrays(rec.field),
      thumbnail: rec.thumbnail ?? '',
      createdAt: rec.createdAt,
      updatedAt: rec.updatedAt,
      builtin: rec.builtin,
      dirty: false,
      lastSavedAt: rec.updatedAt,
    };
    this.sessions.set(id, session);
    return session;
  }

  /** 新建空白作品并落库 */
  async createBlank(name: string): Promise<WorkSession> {
    const now = Date.now();
    const field = VoxelField.createEmpty();
    const id = uid('work');
    const material = blankMaterial();
    const rec: WorkRecord = {
      id, name, kind: 'blank', description: '空白体素作品，使用编辑器雕刻或导入 OBJ。',
      createdAt: now, updatedAt: now, material, field: field.toJSON(),
      weatherPresetId: 'coastal-breeze', weatherSeed: 20260501, thumbnail: '',
    };
    await db.putWork(rec);
    const session: WorkSession = {
      id, name, kind: 'blank', description: rec.description, material,
      weatherPresetId: rec.weatherPresetId, weatherSeed: rec.weatherSeed,
      field, thumbnail: '', createdAt: now, updatedAt: now, dirty: false, lastSavedAt: now,
    };
    this.sessions.set(id, session);
    return session;
  }

  /** 由 OBJ 体素结果创建作品 */
  async createFromObj(name: string, arrays: WorkRecord['field'], triangles: number): Promise<WorkSession> {
    const now = Date.now();
    const id = uid('obj');
    const field = VoxelField.fromArrays(arrays);
    let thumb = '';
    try { thumb = renderThumbnail(field, blankMaterial().sandColor); } catch { /* ignore */ }
    const material = blankMaterial();
    const rec: WorkRecord = {
      id, name, kind: 'obj',
      description: `由 OBJ 导入体素化（${triangles} 个三角形），可继续雕刻与加固。`,
      createdAt: now, updatedAt: now, material, field: field.toJSON(),
      weatherPresetId: 'coastal-breeze', weatherSeed: 20260501, thumbnail: thumb,
    };
    await db.putWork(rec);
    const session: WorkSession = {
      id, name, kind: 'obj', description: rec.description, material,
      weatherPresetId: rec.weatherPresetId, weatherSeed: rec.weatherSeed,
      field, thumbnail: thumb, createdAt: now, updatedAt: now, dirty: false, lastSavedAt: now,
    };
    this.sessions.set(id, session);
    return session;
  }

  /** 保存会话到 IDB（可选择刷新缩略图） */
  async saveSession(s: WorkSession, refreshThumb = false): Promise<WorkRecord> {
    let thumb = s.thumbnail;
    if (refreshThumb) {
      try { thumb = renderThumbnail(s.field, s.material.sandColor); s.thumbnail = thumb; } catch { /* ignore */ }
    }
    const now = Date.now();
    s.updatedAt = now;
    s.lastSavedAt = now;
    s.dirty = false;
    const rec: WorkRecord = {
      id: s.id, name: s.name, kind: s.kind, description: s.description,
      createdAt: s.createdAt, updatedAt: now, material: { ...s.material },
      field: s.field.toJSON(), weatherPresetId: s.weatherPresetId, weatherSeed: s.weatherSeed,
      customWeather: s.customWeather, thumbnail: thumb, builtin: s.builtin,
    };
    await db.putWork(rec);
    return rec;
  }

  async deleteWork(id: string): Promise<void> {
    this.sessions.delete(id);
    this.latestRuns.delete(id);
    this.verifyState.delete(id);
    await db.deleteWork(id);
  }

  async duplicateWork(id: string): Promise<WorkSession> {
    const src = await this.openWork(id);
    const now = Date.now();
    const field = src.field.clone();
    const newId = uid('work');
    const name = `${src.name} 副本`;
    let thumb = src.thumbnail;
    try { thumb = renderThumbnail(field, src.material.sandColor); } catch { /* ignore */ }
    const rec: WorkRecord = {
      id: newId, name, kind: 'user', description: src.description,
      createdAt: now, updatedAt: now, material: { ...src.material },
      field: field.toJSON(), weatherPresetId: src.weatherPresetId, weatherSeed: src.weatherSeed,
      customWeather: src.customWeather, thumbnail: thumb,
    };
    await db.putWork(rec);
    const session: WorkSession = {
      id: newId, name, kind: 'user', description: src.description, material: { ...src.material },
      weatherPresetId: src.weatherPresetId, weatherSeed: src.weatherSeed,
      customWeather: src.customWeather ? [...src.customWeather] : undefined,
      field, thumbnail: thumb, createdAt: now, updatedAt: now, dirty: false, lastSavedAt: now,
    };
    this.sessions.set(newId, session);
    return session;
  }

  /** 把推演结果摘要落库（完整体素结果仅留内存） */
  async persistRun(workId: string, r: SimResult, reproducible: boolean | null): Promise<RunRecord> {
    const rec: RunRecord = {
      id: uid('run'), workId, createdAt: Date.now(), seed: r.seed,
      configHash: r.configHash, resultHash: r.resultHash, algoVersion: r.algoVersion,
      elapsedMs: r.elapsedMs, reproducible,
      summary: r.summary, days: r.days, events: r.events,
      weekly: r.weeks.map((w) => ({ week: w.week, day: w.day, checksum: w.checksum, volume: w.metric.volume })),
    };
    await db.putRun(rec);
    return rec;
  }
}

export const app = new AppContext();
