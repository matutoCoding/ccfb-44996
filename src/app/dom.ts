/** 极简 DOM 构建辅助 */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | number | boolean | EventListener | undefined> = {},
  ...children: Array<Node | string | null | undefined | false>
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on') && typeof v === 'function') {
      el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    } else if (k === 'class') {
      el.className = String(v);
    } else if (k === 'html') {
      el.innerHTML = String(v);
    } else {
      el.setAttribute(k, String(v));
    }
  }
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    el.append(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return el;
}

export function clear(el: HTMLElement) {
  while (el.firstChild) el.removeChild(el.firstChild);
}

export function mount(host: HTMLElement, node: Node) {
  clear(host);
  host.append(node);
}

let toastHost: HTMLElement | null = null;
function ensureToastHost() {
  if (!toastHost) {
    toastHost = h('div', { class: 'toast-wrap' });
    document.body.append(toastHost);
  }
  return toastHost;
}

export function toast(message: string, kind: 'ok' | 'error' | 'info' | 'warn' = 'info', durationMs = 3200) {
  const t = h('div', { class: `toast ${kind === 'info' ? '' : kind}` }, message);
  ensureToastHost().append(t);
  setTimeout(() => {
    t.style.opacity = '0';
    t.style.transition = 'opacity 0.25s';
    setTimeout(() => t.remove(), 260);
  }, durationMs);
}

export function fmt(n: number, digits = 1): string {
  if (!Number.isFinite(n)) return '-';
  return n.toLocaleString('zh-CN', { maximumFractionDigits: digits, minimumFractionDigits: 0 });
}

export function fmtDuration(sec: number): string {
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.round(sec % 60);
  if (h > 0) return `${h} 时 ${m} 分`;
  if (m > 0) return `${m} 分 ${s} 秒`;
  return `${s} 秒`;
}

/** 数字输入框（带标签） */
export function numberField(label: string, value: number, step: number, onChange: (v: number) => void, min?: number, max?: number) {
  const input = h('input', {
    type: 'number', value: String(value), step: String(step),
    ...(min !== undefined ? { min: String(min) } : {}),
    ...(max !== undefined ? { max: String(max) } : {}),
    onchange: () => {
      const v = parseFloat(input.value);
      if (Number.isFinite(v)) onChange(v);
    },
  }) as HTMLInputElement;
  return h('div', { class: 'field' }, h('label', {}, label), input);
}

/** 滑杆（带实时数值） */
export function sliderField(label: string, value: number, min: number, max: number, step: number, onChange: (v: number) => void) {
  const val = h('span', { class: 'val' }, fmt(value, step < 0.01 ? 3 : step < 1 ? 2 : 1));
  const input = h('input', {
    type: 'range', min: String(min), max: String(max), step: String(step), value: String(value),
    oninput: () => {
      const v = parseFloat(input.value);
      val.textContent = fmt(v, step < 0.01 ? 3 : step < 1 ? 2 : 1);
      onChange(v);
    },
  }) as HTMLInputElement;
  return h('div', { class: 'field' }, h('label', {}, label), h('div', { class: 'range-row' }, input, val));
}
