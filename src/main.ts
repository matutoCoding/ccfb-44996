import './styles.css';
import { h, mount } from './app/dom';
import { store, type PageId } from './app/store';
import { detachViewport } from './app/viewport-sync';
import { renderLibraryPage } from './ui/library';
import { renderLayoutPage } from './ui/layout';
import { renderSupportPage } from './ui/support';
import { renderSlicePage } from './ui/slice';
import { renderSimulatePage } from './ui/simulate';
import { renderSettingsPage } from './ui/settings';

const NAV: Array<{ id: PageId; label: string }> = [
  { id: 'library', label: '模型库' },
  { id: 'layout', label: '摆放' },
  { id: 'support', label: '支撑编辑' },
  { id: 'slice', label: '切片预览' },
  { id: 'simulate', label: '打印推演' },
  { id: 'settings', label: '设置' },
];

const pageHost = h('div', { style: 'flex:1;min-height:0;display:flex;flex-direction:column' });
const progressHost = h('div', { class: 'progress-overlay', style: 'display:none' });

function renderProgress() {
  progressHost.style.display = store.busy ? 'flex' : 'none';
  mount(progressHost, h('div', {},
    h('div', { class: 'label' }, store.progress.label || '处理中…'),
    h('div', { class: 'progress-bar' }, h('div', { style: `width:${store.progress.pct}%` })),
    h('div', { class: 'muted mono' }, `${store.progress.pct}%`),
  ));
}

function renderTopbar() {
  const topbar = h('div', { class: 'topbar' },
    h('div', { class: 'brand' }, '光固化支撑工作室'),
    ...NAV.map(n => h('button', {
      class: `nav-btn ${store.page === n.id ? 'active' : ''}`,
      onclick: () => navigate(n.id),
    }, n.label)),
    h('span', { class: 'spacer' }),
    h('span', { class: 'project-name' }, store.project.name),
    h('button', {
      class: 'small ghost', onclick: () => {
        if (confirm('新建工程将清空当前场景实例与切片结果，确定？')) {
          store.newProject();
          navigate('library');
        }
      },
    }, '新建工程'),
  );
  return topbar;
}

function navigate(page: PageId) {
  // 触发旧页面清理（定时器、窗口监听器）
  const old = pageHost.firstElementChild as (HTMLElement & { __cleanup?: () => void }) | null;
  old?.__cleanup?.();
  store.setPage(page);
  detachViewport();
  const renderers: Record<PageId, (host: HTMLElement) => void> = {
    library: renderLibraryPage,
    layout: renderLayoutPage,
    support: renderSupportPage,
    slice: renderSlicePage,
    simulate: renderSimulatePage,
    settings: renderSettingsPage,
  };
  mount(pageHost, h('div', { style: 'flex:1;min-height:0;display:flex' }));
  const wrapper = pageHost.firstElementChild as HTMLElement;
  renderers[page](wrapper);
  renderTopbarHost();
}

let topbarHost: HTMLElement;
function renderTopbarHost() {
  mount(topbarHost, renderTopbar());
}

async function boot() {
  await Promise.all([store.loadModels(), store.loadProject(), store.loadResins()]);
  topbarHost = h('div');
  const shell = h('div', { class: 'app-shell' }, topbarHost, pageHost, progressHost);
  mount(document.getElementById('app')!, shell);
  store.subscribe(() => renderProgress());
  navigate(store.page);
}

void boot();
