// 基于 hash 的极简路由（无第三方依赖，刷新可保持页面）。
export type RouteName = 'library' | 'edit' | 'process' | 'erosion' | 'stability' | 'briefing';

export interface Route {
  name: RouteName;
  id?: string;
}

export function parseHash(hash = location.hash): Route {
  const h = hash.replace(/^#\/?/, '');
  const parts = h.split('/').filter(Boolean);
  if (parts.length === 0) return { name: 'library' };
  const name = parts[0] as RouteName;
  if (name === 'library') return { name: 'library' };
  if (['edit', 'process', 'erosion', 'stability', 'briefing'].includes(name) && parts[1]) {
    return { name, id: decodeURIComponent(parts[1]) };
  }
  return { name: 'library' };
}

export function routeHash(r: Route): string {
  if (r.name === 'library' || !r.id) return '#/';
  return `#/${r.name}/${encodeURIComponent(r.id)}`;
}

export function navigate(hash: string): void {
  if (location.hash === hash) {
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else {
    location.hash = hash;
  }
}

export function onRouteChange(cb: (r: Route) => void): () => void {
  const handler = () => cb(parseHash());
  window.addEventListener('hashchange', handler);
  return () => window.removeEventListener('hashchange', handler);
}

/** 作品库数据变化时广播，侧边栏下拉据此刷新 */
export function notifyWorksChanged(): void {
  window.dispatchEvent(new CustomEvent('works-changed'));
}
