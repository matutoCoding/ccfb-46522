/**
 * 极简 DOM 构建与通用 UI 工具（无框架）。
 */

export type Child = Node | string | number | null | undefined | false;

interface Attrs {
  class?: string;
  style?: string | Partial<CSSStyleDeclaration>;
  text?: string;
  html?: string;
  attrs?: Record<string, string | number | boolean>;
  on?: Record<string, EventListenerOrEventListenerObject>;
  dataset?: Record<string, string>;
  [key: string]: unknown;
}

const SVG_NS = 'http://www.w3.org/2000/svg';

export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Attrs | null = null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  applyAttrs(el, attrs);
  appendChildren(el, children);
  return el;
}

export function svg(tag: string, attrs: Record<string, string | number> = {}, ...children: Child[]): SVGElement {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  appendChildren(el as unknown as HTMLElement, children);
  return el;
}

function applyAttrs(el: HTMLElement, attrs: Attrs | null): void {
  if (!attrs) return;
  if (attrs.class) el.className = attrs.class;
  if (attrs.text !== undefined) el.textContent = String(attrs.text);
  if (attrs.html !== undefined) el.innerHTML = attrs.html;
  if (attrs.style) {
    if (typeof attrs.style === 'string') el.setAttribute('style', attrs.style);
    else Object.assign(el.style, attrs.style);
  }
  if (attrs.attrs) {
    for (const [k, v] of Object.entries(attrs.attrs)) el.setAttribute(k, String(v));
  }
  if (attrs.dataset) {
    for (const [k, v] of Object.entries(attrs.dataset)) el.dataset[k] = v;
  }
  if (attrs.on) {
    for (const [evt, handler] of Object.entries(attrs.on)) el.addEventListener(evt, handler);
  }
  // 其余以 onXxx / 普通属性形式给出
  for (const [k, v] of Object.entries(attrs)) {
    if (['class', 'style', 'text', 'html', 'attrs', 'on', 'dataset'].includes(k)) continue;
    if (k.startsWith('on') && typeof v === 'function') {
      el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    } else if (v === true) {
      el.setAttribute(k, '');
    } else if (v !== false && v != null && typeof v !== 'object') {
      el.setAttribute(k, String(v));
    }
  }
}

function appendChildren(el: HTMLElement, children: Child[]): void {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (c instanceof Node) el.appendChild(c);
    else el.appendChild(document.createTextNode(String(c)));
  }
}

export function clearNode(el: HTMLElement): void {
  el.innerHTML = '';
}

export function mount(root: HTMLElement, node: Node): void {
  clearNode(root);
  root.appendChild(node);
}

// ---- Toast ----
let toastContainer: HTMLElement | null = null;
export function toast(message: string, kind: 'info' | 'success' | 'error' | 'warn' = 'info', timeout = 3600): void {
  if (!toastContainer) {
    toastContainer = h('div', { class: 'toast-container' });
    document.body.appendChild(toastContainer);
  }
  const icon = kind === 'success' ? '✓' : kind === 'error' ? '✕' : kind === 'warn' ? '!' : 'i';
  const t = h('div', { class: `toast toast-${kind}` }, h('span', { class: 'toast-icon', text: icon }), h('span', { text: message }));
  toastContainer.appendChild(t);
  requestAnimationFrame(() => t.classList.add('show'));
  window.setTimeout(() => {
    t.classList.remove('show');
    window.setTimeout(() => t.remove(), 300);
  }, timeout);
}

// ---- 模态 / 确认 ----
export function modal(title: string, content: Node | string, actions: Array<{ label: string; primary?: boolean; danger?: boolean; onClick?: (close: () => void) => void }> = []): () => void {
  const overlay = h('div', { class: 'modal-overlay' });
  const box = h('div', { class: 'modal-box', role: 'dialog', 'aria-modal': 'true' });
  const head = h('div', { class: 'modal-head' }, h('h3', { text: title }), h('button', {
    class: 'icon-btn', html: '✕',
    on: { click: () => close() },
  }));
  const body = h('div', { class: 'modal-body' }, typeof content === 'string' ? h('p', { text: content }) : content);
  const foot = h('div', { class: 'modal-foot' });
  const close = (): void => {
    overlay.classList.remove('show');
    window.setTimeout(() => overlay.remove(), 200);
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e: KeyboardEvent): void => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  for (const a of actions) {
    foot.appendChild(h('button', {
      class: `btn ${a.primary ? 'btn-primary' : ''} ${a.danger ? 'btn-danger' : ''}`,
      text: a.label,
      on: { click: () => (a.onClick ? a.onClick(close) : close()) },
    }));
  }
  if (actions.length === 0) {
    foot.appendChild(h('button', { class: 'btn btn-primary', text: '关闭', on: { click: () => close() } }));
  }
  box.append(head, body, foot);
  overlay.appendChild(box);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  document.body.appendChild(overlay);
  requestAnimationFrame(() => overlay.classList.add('show'));
  return close;
}

export function confirmDialog(title: string, message: string, danger = true): Promise<boolean> {
  return new Promise((resolve) => {
    modal(title, message, [
      { label: '取消', onClick: (close) => { close(); resolve(false); } },
      {
        label: '确认', danger, primary: !danger,
        onClick: (close) => { close(); resolve(true); },
      },
    ]);
  });
}

// ---- 文件下载 ----
export function downloadText(filename: string, text: string, mime = 'text/plain'): void {
  const blob = new Blob([text], { type: `${mime};charset=utf-8` });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

export function downloadJSON(filename: string, data: unknown): void {
  downloadText(filename, JSON.stringify(data, null, 2), 'application/json');
}

export function readFileAsText(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result ?? ''));
    r.onerror = () => reject(r.error);
    r.readAsText(file);
  });
}

export function formatDate(ts: number): string {
  const d = new Date(ts);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function formatNumber(n: number): string {
  return n.toLocaleString('zh-CN');
}

/** 防抖 */
export function debounce<A extends unknown[]>(fn: (...args: A) => void, ms: number): (...args: A) => void {
  let timer = 0;
  return (...args: A) => {
    window.clearTimeout(timer);
    timer = window.setTimeout(() => fn(...args), ms);
  };
}

/** 滑块行：label + range + 数值 */
export function sliderRow(
  label: string,
  min: number, max: number, step: number, value: number,
  onChange: (v: number) => void,
  format?: (v: number) => string,
): { row: HTMLElement; input: HTMLInputElement; valueEl: HTMLElement } {
  const valueEl = h('span', { class: 'slider-value', text: format ? format(value) : String(value) });
  const input = h('input', {
    class: 'range', type: 'range', min: String(min), max: String(max), step: String(step), value: String(value),
    on: {
      input: () => {
        const v = parseFloat((input as HTMLInputElement).value);
        valueEl.textContent = format ? format(v) : String(v);
        onChange(v);
      },
    },
  }) as HTMLInputElement;
  const row = h('label', { class: 'slider-row' }, h('span', { class: 'slider-label', text: label }), input, valueEl);
  return { row, input, valueEl };
}

/** 统计卡片 */
export function statCard(label: string, value: string, sub?: string, tone: '' | 'red' | 'orange' | 'green' | 'blue' = ''): HTMLElement {
  return h('div', { class: `stat-card ${tone ? `tone-${tone}` : ''}` },
    h('div', { class: 'stat-label', text: label }),
    h('div', { class: 'stat-value', text: value }),
    sub ? h('div', { class: 'stat-sub', text: sub }) : null,
  );
}

/** 徽章 */
export function badge(text: string, tone: 'gray' | 'blue' | 'green' | 'orange' | 'red' | 'sand' = 'gray'): HTMLElement {
  return h('span', { class: `badge badge-${tone}`, text });
}
