/**
 * 极简 hash 路由：
 *  #/                 作品库
 *  #/edit/:id         造型编辑
 *  #/process/:id      堆塑工序
 *  #/sim/:id          风蚀推演
 *  #/stability/:id    稳定性
 *  #/briefing/:id     施工交底
 */
export type Route =
  | { name: 'library' }
  | { name: 'edit'; id: string }
  | { name: 'process'; id: string }
  | { name: 'sim'; id: string }
  | { name: 'stability'; id: string }
  | { name: 'briefing'; id: string }
  | { name: 'unknown'; path: string };

export function parseHash(hash: string = location.hash): Route {
  const raw = hash.replace(/^#/, '');
  const parts = raw.split('/').filter(Boolean);
  if (parts.length === 0) return { name: 'library' };
  const [page, id] = parts;
  switch (page) {
    case 'edit': return id ? { name: 'edit', id } : { name: 'unknown', path: raw };
    case 'process': return id ? { name: 'process', id } : { name: 'unknown', path: raw };
    case 'sim': return id ? { name: 'sim', id } : { name: 'unknown', path: raw };
    case 'stability': return id ? { name: 'stability', id } : { name: 'unknown', path: raw };
    case 'briefing': return id ? { name: 'briefing', id } : { name: 'unknown', path: raw };
    default: return { name: 'unknown', path: raw };
  }
}

export function routeHash(r: Route): string {
  switch (r.name) {
    case 'library': return '#/';
    case 'edit': return `#/edit/${r.id}`;
    case 'process': return `#/process/${r.id}`;
    case 'sim': return `#/sim/${r.id}`;
    case 'stability': return `#/stability/${r.id}`;
    case 'briefing': return `#/briefing/${r.id}`;
    default: return '#/';
  }
}

export function navigate(r: Route | string): void {
  const hash = typeof r === 'string' ? r : routeHash(r);
  if (location.hash === hash) {
    // 同址强制刷新（页面内自行处理的场景一般不依赖）
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else {
    location.hash = hash;
  }
}

export function startRouter(handler: (r: Route) => void): () => void {
  const onHash = (): void => handler(parseHash());
  window.addEventListener('hashchange', onHash);
  handler(parseHash());
  return () => window.removeEventListener('hashchange', onHash);
}
