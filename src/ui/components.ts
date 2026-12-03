// 极简 DOM 构建与通用 UI 组件（无框架）。
export type Child = Node | string | number | null | undefined | false | Child[];

function appendChildContent(node: Node, c: Child): void {
  if (c === null || c === undefined || c === false) return;
  if (Array.isArray(c)) {
    for (const cc of c) appendChildContent(node, cc);
    return;
  }
  node.appendChild(typeof c === 'string' || typeof c === 'number' ? document.createTextNode(String(c)) : c);
}

export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs?: Record<string, unknown> | null,
  ...children: Child[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class' || k === 'className') node.className = String(v);
      else if (k === 'text') node.textContent = String(v);
      else if (k === 'html') node.innerHTML = String(v);
      else if (k === 'dataset' && typeof v === 'object') {
        for (const [dk, dv] of Object.entries(v as Record<string, unknown>)) node.dataset[dk] = String(dv);
      } else if (k === 'style' && typeof v === 'object') {
        Object.assign(node.style, v as CSSStyleDeclaration);
      } else if (k.startsWith('on') && typeof v === 'function') {
        node.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
      } else if (k === 'value') {
        (node as HTMLInputElement).value = String(v);
      } else if (k === 'checked') {
        (node as HTMLInputElement).checked = Boolean(v);
      } else if (k === 'disabled') {
        (node as HTMLButtonElement).disabled = Boolean(v);
      } else if (k === 'placeholder') {
        node.setAttribute('placeholder', String(v));
      } else if (k === 'href') {
        node.setAttribute('href', String(v));
      } else if (k === 'type') {
        node.setAttribute('type', String(v));
      } else if (k === 'min' || k === 'max' || k === 'step') {
        node.setAttribute(k, String(v));
      } else if (k === 'title') {
        node.setAttribute('title', String(v));
      } else if (k === 'draggable') {
        node.draggable = Boolean(v);
      } else if (k.startsWith('aria-')) {
        node.setAttribute(k, String(v));
      } else {
        node.setAttribute(k, String(v));
      }
    }
  }
  for (const c of children) appendChildContent(node, c);
  return node;
}

export function clear(node: HTMLElement): void {
  while (node.firstChild) node.removeChild(node.firstChild);
}

const SVG_NS = 'http://www.w3.org/2000/svg';

/** 构建 SVG 命名空间元素（用于内联图表/罗盘） */
export function svgEl<K extends keyof SVGElementTagNameMap>(
  tag: K,
  attrs?: Record<string, unknown> | null,
  ...children: Child[]
): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag) as SVGElementTagNameMap[K];
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === null || v === undefined || v === false) continue;
      if (k === 'class') node.setAttribute('class', String(v));
      else if (k.startsWith('on') && typeof v === 'function') {
        node.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
      } else if (k === 'text') {
        node.textContent = String(v);
      } else {
        node.setAttribute(k, String(v));
      }
    }
  }
  for (const c of children) appendChildContent(node, c);
  return node;
}

let toastContainer: HTMLDivElement | null = null;

export function toast(message: string, tone: 'info' | 'ok' | 'err' | 'warn' = 'info', ms = 3200): void {
  if (!toastContainer) {
    toastContainer = el('div', { class: 'toast-container' });
    document.body.appendChild(toastContainer);
  }
  const t = el('div', { class: `toast toast-${tone}` }, message);
  toastContainer.appendChild(t);
  requestAnimationFrame(() => t.classList.add('show'));
  setTimeout(() => {
    t.classList.remove('show');
    setTimeout(() => t.remove(), 300);
  }, ms);
}

export interface ModalHandle { close: () => void; body: HTMLElement }

export function modal(opts: {
  title: string;
  body?: Child | HTMLElement;
  actions?: Array<{ label: string; kind?: 'primary' | 'ghost' | 'danger'; onClick?: (m: ModalHandle) => void }>;
  width?: number;
}): ModalHandle {
  const overlay = el('div', { class: 'modal-overlay' });
  const dialog = el('div', { class: 'modal-dialog', style: { width: `${opts.width ?? 480}px` } });
  const body = el('div', { class: 'modal-body' });
  if (opts.body instanceof HTMLElement) body.appendChild(opts.body);
  else if (opts.body) body.appendChild(document.createTextNode(String(opts.body)));
  const title = el('h3', { class: 'modal-title' }, opts.title);
  dialog.appendChild(title);
  dialog.appendChild(body);
  const handle: ModalHandle = {
    body,
    close: () => { overlay.remove(); },
  };
  if (opts.actions?.length) {
    const foot = el('div', { class: 'modal-foot' });
    for (const a of opts.actions) {
      const btn = el('button', {
        class: `btn btn-${a.kind ?? 'ghost'}`,
        onClick: () => a.onClick?.(handle),
      }, a.label);
      foot.appendChild(btn);
    }
    dialog.appendChild(foot);
  }
  overlay.appendChild(dialog);
  overlay.addEventListener('click', (e) => { if (e.target === overlay) handle.close(); });
  document.body.appendChild(overlay);
  return handle;
}

export function confirmDialog(message: string, title = '请确认', danger = false): Promise<boolean> {
  return new Promise((resolve) => {
    const m = modal({
      title,
      body: message,
      actions: [
        { label: '取消', onClick: (h) => { h.close(); resolve(false); } },
        { label: '确认', kind: danger ? 'danger' : 'primary', onClick: (h) => { h.close(); resolve(true); } },
      ],
    });
    void m;
  });
}

export function statCard(label: string, value: Child, sub?: string, tone: 'default' | 'red' | 'orange' | 'green' | 'blue' = 'default'): HTMLElement {
  return el('div', { class: `stat-card stat-${tone}` },
    el('div', { class: 'stat-label' }, label),
    el('div', { class: 'stat-value' }, value),
    sub ? el('div', { class: 'stat-sub' }, sub) : null,
  );
}

export function badge(text: string, tone: 'gray' | 'red' | 'orange' | 'green' | 'blue' = 'gray'): HTMLElement {
  return el('span', { class: `badge badge-${tone}` }, text);
}

export function sliderRow(
  label: string, min: number, max: number, step: number, value: number, unit: string,
  onInput: (v: number) => void,
): { wrap: HTMLElement; input: HTMLInputElement; valueLabel: HTMLElement } {
  const valueLabel = el('span', { class: 'slider-value' }, `${value}${unit}`);
  const input = el('input', {
    type: 'range', min, max, step, value,
    class: 'slider',
    onInput: () => {
      const v = Number(input.value);
      valueLabel.textContent = `${v}${unit}`;
      onInput(v);
    },
  }) as HTMLInputElement;
  const wrap = el('label', { class: 'slider-row' },
    el('span', { class: 'slider-label' }, label),
    input,
    valueLabel,
  );
  return { wrap, input, valueLabel };
}

export function sectionTitle(text: string, extra?: Child): HTMLElement {
  return el('div', { class: 'section-title' }, el('h2', {}, text), extra ?? null);
}

/** 内联 SVG 图标（24×24，stroke=currentColor） */
export function icon(name: string, size = 18): SVGSVGElement {
  const paths: Record<string, string> = {
    library: '<path d="M4 5h4v14H4zM10 5h4v14h-4zM16 6l3.5 1.5-3 13.5-3.5-.8z"/>',
    edit: '<path d="M4 20l1-4L15.5 5.5a2.1 2.1 0 0 1 3 3L8 19l-4 1z"/><path d="M13.5 7.5l3 3"/>',
    process: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4"/><circle cx="12" cy="12" r="4"/>',
    wind: '<path d="M3 8h11a3 3 0 1 0-3-3M3 12h15a3 3 0 1 1-3 3M3 16h9a2.5 2.5 0 1 1-2.5 2.5"/>',
    shield: '<path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6l8-3z"/><path d="M9 12l2 2 4-4"/>',
    doc: '<path d="M6 2h8l4 4v16H6z"/><path d="M14 2v4h4M9 12h6M9 16h6M9 8h2"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    upload: '<path d="M12 16V4m0 0L7 9m5-5l5 5M4 16v3h16v-3"/>',
    save: '<path d="M5 3h12l2 2v16H5z"/><path d="M8 3v5h8V3M8 21v-8h8v8"/>',
    play: '<path d="M7 4l13 8-13 8z"/>',
    pause: '<path d="M8 5v14M16 5v14"/>',
    refresh: '<path d="M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6"/>',
    trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
    copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h10"/>',
    download: '<path d="M12 4v12m0 0l-4-4m4 4l4-4M4 20h16"/>',
    arrowRight: '<path d="M5 12h14m-6-6l6 6-6 6"/>',
    warn: '<path d="M12 3l9 16H3z"/><path d="M12 10v4M12 17h.01"/>',
    check: '<path d="M5 12l5 5L20 7"/>',
    cube: '<path d="M12 2l9 5v10l-9 5-9-5V7z"/><path d="M12 12l9-5M12 12v10M12 12L3 7"/>',
    droplet: '<path d="M12 3s6 7 6 11a6 6 0 0 1-12 0c0-4 6-11 6-11z"/>',
    brush: '<path d="M14 4l6 6-9 9H5v-6z"/><path d="M12 6l6 6"/>',
    undo: '<path d="M9 14L4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3"/>',
    redo: '<path d="M15 14l5-5-5-5M20 9H10a6 6 0 0 0 0 12h3"/>',
    eye: '<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7-10-7-10-7z"/><circle cx="12" cy="12" r="3"/>',
  };
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('width', String(size));
  svg.setAttribute('height', String(size));
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '1.8');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.innerHTML = paths[name] ?? paths.cube;
  return svg;
}

export function iconButton(name: string, label: string, onClick: () => void, tone = 'ghost'): HTMLElement {
  return el('button', {
    class: `icon-btn icon-btn-${tone}`,
    title: label,
    'aria-label': label,
    onClick,
  }, icon(name, 16));
}
