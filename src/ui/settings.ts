import { h, mount, toast, fmt, fmtDuration, numberField } from '../app/dom';
import { store } from '../app/store';
import { uid } from '../app/db';
import { estimatePrint } from '../geo/slicer';
import type { ResinProfile } from '../geo/types';

export function renderSettingsPage(host: HTMLElement) {
  const listHost = h('div');
  const editorHost = h('div');
  const estimateHost = h('div');

  const renderEstimate = () => {
    const slice = store.project.lastSlice;
    if (!slice) {
      mount(estimateHost, h('div', { class: 'muted' }, '完成切片后显示耗材与时间估算'));
      return;
    }
    const resin = store.selectedResin;
    const est = estimatePrint(slice, resin, store.project.copies);
    mount(estimateHost, h('div', {},
      h('div', { class: 'stat-grid' },
        h('div', { class: 'stat' }, h('div', { class: 'k' }, '总打印时间'), h('div', { class: 'v' }, fmtDuration(est.timeSec))),
        h('div', { class: 'stat' }, h('div', { class: 'k' }, '树脂质量'), h('div', { class: 'v' }, `${fmt(est.massG, 1)} g`)),
        h('div', { class: 'stat' }, h('div', { class: 'k' }, '材料成本'), h('div', { class: 'v' }, `¥${fmt(est.costYuan, 2)}`)),
        h('div', { class: 'stat' }, h('div', { class: 'k' }, '件数'), h('div', { class: 'v' }, `${store.project.copies}`)),
      ),
      h('p', { class: 'muted', style: 'margin:10px 0 0;font-size:12px;line-height:1.7' },
        `体积含模型 ${fmt(slice.totalVolume / 1000, 2)} cm³ + 支撑 ${fmt(slice.supportVolume / 1000, 2)} cm³；`,
        `收缩率 ${resin.shrinkagePercent}%，建模补偿系数 ${fmt(est.shrinkCompensation, 4)}（成品尺寸 = 模型尺寸 ÷ 补偿系数）。`,
      ),
    ));
  };

  const renderList = () => {
    mount(listHost, h('div', {}, ...store.resins.map(r => h('div', {
      class: `list-item ${r.id === store.project.selectedResinId ? 'selected' : ''}`,
      style: r.id === store.project.selectedResinId ? 'border:1px solid var(--accent)' : '',
      onclick: () => { store.project.selectedResinId = r.id; void store.persistProject(); renderList(); renderEditor(r); renderEstimate(); },
    },
      h('span', { class: 'name' }, h('div', { style: 'font-weight:600' }, r.name), h('div', { class: 'meta muted', style: 'font-size:11px' }, `${r.vendor ?? ''} · 收缩 ${r.shrinkagePercent}% · ${r.normalExposureSec}s/层`)),
      h('button', {
        class: 'small', onclick: (e: Event) => { e.stopPropagation(); renderEditor(r); },
      }, '编辑'),
      h('button', {
        class: 'small danger', onclick: async (e: Event) => {
          e.stopPropagation();
          if (store.resins.length <= 1) { toast('至少保留一种树脂', 'error'); return; }
          await store.deleteResin(r.id);
          if (store.project.selectedResinId === r.id) store.project.selectedResinId = store.resins[0].id;
          renderList(); toast('已删除', 'info');
        },
      }, '删除'),
    ))));
  };

  const renderEditor = (r: ResinProfile) => {
    const draft: ResinProfile = { ...r };
    const f = (label: string, key: keyof ResinProfile, step: number, min?: number) =>
      numberField(label, draft[key] as number, step, v => { (draft[key] as unknown as number) = v; }, min);
    const save = h('button', {
      class: 'primary', style: 'width:100%', onclick: async () => {
        await store.saveResin(draft);
        toast(`已保存树脂 ${draft.name}`, 'ok');
        renderList();
      },
    }, '保存树脂参数');
    mount(editorHost, h('div', {},
      h('div', { class: 'field' }, h('label', {}, '名称'), h('input', {
        value: draft.name, oninput: (e: Event) => { draft.name = (e.target as HTMLInputElement).value; },
      })),
      h('div', { class: 'field-row' }, f('收缩率 %', 'shrinkagePercent', 0.1, 0), f('密度 g/cm³', 'density', 0.01, 0.1)),
      h('div', { class: 'field-row' }, f('单价 元/kg', 'costPerKg', 1, 0), f('供应商', 'vendor', 1)),
      h('hr', { class: 'sep' }),
      h('div', { class: 'field-row' }, f('普通曝光 s', 'normalExposureSec', 0.1, 0.1), f('底层曝光 s', 'bottomExposureSec', 0.5, 0.5)),
      h('div', { class: 'field-row' }, f('底层层数', 'bottomLayers', 1, 0), f('抬升高度 mm', 'liftMm', 0.5, 0)),
      h('div', { class: 'field-row' }, f('抬升速度 mm/min', 'liftSpeedMmPerMin', 10, 1), f('回落速度 mm/min', 'retractSpeedMmPerMin', 10, 1)),
      f('每层附加时间 s（等待/刮料）', 'layerOverheadSec', 0.1, 0),
      save,
    ));
  };

  const page = h('div', { class: 'page-body' },
    h('div', { class: 'sidebar wide scroll' },
      h('div', { class: 'card' },
        h('h3', {}, '树脂库', h('span', { class: 'count' }, `${store.resins.length} 种`)),
        listHost,
        h('button', {
          style: 'width:100%;margin-top:10px', onclick: () => {
            const blank: ResinProfile = {
              id: uid('resin'), name: '新树脂', vendor: '', shrinkagePercent: 2, density: 1.1, costPerKg: 200,
              normalExposureSec: 2.2, bottomExposureSec: 28, bottomLayers: 6, liftMm: 5,
              liftSpeedMmPerMin: 160, retractSpeedMmPerMin: 220, layerOverheadSec: 1.3,
            };
            renderEditor(blank);
          },
        }, '+ 新增树脂'),
      ),
      h('div', { class: 'card' },
        h('h3', {}, '打印估算（基于最近切片）'),
        h('div', { class: 'field' },
          h('label', {}, '同版件数'),
          h('input', {
            type: 'number', min: '1', value: String(store.project.copies),
            onchange: (e: Event) => {
              store.project.copies = Math.max(1, parseInt((e.target as HTMLInputElement).value, 10) || 1);
              void store.persistProject(); renderEstimate();
            },
          })),
        estimateHost,
      ),
    ),
    h('div', { class: 'main-area scroll' },
      h('div', { style: 'max-width:560px;padding:20px' },
        h('div', { class: 'card' },
          h('h3', {}, '树脂参数编辑'),
          editorHost,
        ),
        h('div', { class: 'card' },
          h('h3', {}, '参数说明'),
          h('div', { class: 'muted', style: 'line-height:2;font-size:12px' },
            h('div', {}, '· 收缩率：液态树脂固化后的体积收缩，用于尺寸补偿与质量换算'),
            h('div', {}, '· 普通/底层曝光：每层 UV 照射时长，底层更长以保证附着'),
            h('div', {}, '· 抬升/回落速度与高度：决定每层机械运动耗时'),
            h('div', {}, '· 每层附加时间：等待液面平复、刮料等固定开销'),
            h('div', {}, '· 剥离力在切片页按 FEP 膜参数与截面面积/周长估算'),
          ),
        ),
      ),
    ),
  );
  mount(host, page);
  renderList();
  renderEditor(store.selectedResin);
  renderEstimate();
}
