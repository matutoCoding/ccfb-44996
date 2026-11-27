import { h, mount, toast, fmt, sliderField } from '../app/dom';
import { store } from '../app/store';
import { client } from '../app/compute-singleton';
import { getViewport, syncScene } from '../app/viewport-sync';
import { deserializeMesh } from '../geo/serialize';
import { DEFAULT_SUPPORT_PARAMS, type SupportContact } from '../geo/types';

export function renderSupportPage(host: HTMLElement) {
  const vpHost = h('div', { class: 'viewport-host' });
  const side = h('div', { class: 'sidebar wide scroll' });
  const page = h('div', { class: 'page-body' }, side, h('div', { class: 'main-area' }, vpHost));
  mount(host, page);
  const vp = getViewport(vpHost);
  syncScene(vp, { overhang: true, supports: true });

  let pickMode: 'none' | 'add' | 'delete' = 'none';
  // 手动触点独立维护；被手动删除的自动触点按 XY 栅格键屏蔽，避免与异步重生成状态互相覆盖
  let manualContacts: SupportContact[] = [];
  const blockedKeys = new Set<string>();
  const keyOf = (x: number, y: number) => `${Math.floor(x / store.project.supportParams.contactSpacing)}|${Math.floor(y / store.project.supportParams.contactSpacing)}`;

  vp.onPick = (hit) => {
    if (pickMode === 'none') return;
    const inst = store.selectedInstance;
    if (!inst || hit.modelId !== inst.id) return;
    if (pickMode === 'add') {
      const params = store.project.supportParams;
      manualContacts.push({
        id: -(manualContacts.length + 1),
        x: hit.point.x, y: hit.point.y, z: hit.point.z,
        nx: hit.faceNormal.x, ny: hit.faceNormal.y, nz: hit.faceNormal.z,
        radius: params.contactDiameter / 2, manual: true, tri: hit.tri,
      });
      toast(`已加手动触点 #${manualContacts.length}`, 'ok', 1800);
    } else {
      // 删除模式：屏蔽点击位置最近的自动触点，或移除手动触点
      const support = inst.support;
      if (!support) return;
      let best: SupportContact | null = null;
      let bestD = Infinity;
      for (const c of support.contacts) {
        const d = (c.x - hit.point.x) ** 2 + (c.y - hit.point.y) ** 2 + (c.z - hit.point.z) ** 2;
        if (d < bestD) { bestD = d; best = c; }
      }
      if (!best) return;
      if (best.manual) {
        manualContacts = manualContacts.filter(c => !(Math.abs(c.x - best!.x) < 1e-6 && Math.abs(c.y - best!.y) < 1e-6 && Math.abs(c.z - best!.z) < 1e-6));
      } else {
        blockedKeys.add(keyOf(best.x, best.y));
      }
      toast('已删除触点，正在重新生成', 'info', 1800);
    }
    rerunSupports();
  };

  const rerunSupports = () => {
    const inst = store.selectedInstance;
    if (!inst) return;
    const manual = manualContacts.map(c => ({ ...c }));
    store.setBusy(true, '生成支撑', 10);
    // 自动触点由 Worker 生成，手动触点在主线程合并并补直柱段到底板
    client.supports(deserializeMesh(inst.workMesh), store.project.supportParams,
      (pct, label) => store.setProgress(pct, label))
      .then(structure => {
        // 屏蔽被手动删除的自动触点，并清理从这些触点出发的尖端段
        if (blockedKeys.size > 0) {
          structure.contacts = structure.contacts.filter(c => !blockedKeys.has(keyOf(c.x, c.y)));
          const blockedZ = new Map<string, number>();
          for (const key of blockedKeys) {
            const [gx, gy] = key.split('|').map(Number);
            const sp = store.project.supportParams.contactSpacing;
            // 记录该栅格内被删触点的起始高度（段的上端点落在触点附近即移除）
            blockedZ.set(`${gx}|${gy}`, sp);
          }
          structure.segments = structure.segments.filter(seg => {
            const k = keyOf(seg.ax, seg.ay);
            if (!blockedZ.has(k)) return true;
            // 仅删除尖端段（细颈 rA 小于柱径），主干合并段保留
            return seg.rA >= store.project.supportParams.pillarDiameter / 2 - 1e-9;
          });
        }
        if (manual.length > 0) {
          let nextId = structure.contacts.reduce((m, c) => Math.max(m, c.id), 0) + 1;
          const extra = manual.map(c => ({ ...c, id: nextId++ }));
          const p = store.project.supportParams;
          for (const c of extra) {
            const tipLen = Math.max(0.6, c.radius * 3);
            structure.segments.push(
              { ax: c.x, ay: c.y, az: c.z, bx: c.x, by: c.y, bz: c.z - tipLen, rA: c.radius, rB: p.pillarDiameter / 2 },
              { ax: c.x, ay: c.y, az: c.z - tipLen, bx: c.x, by: c.y, bz: p.baseHeight, rA: p.pillarDiameter / 2, rB: p.pillarDiameter / 2 },
              { ax: c.x, ay: c.y, az: 0, bx: c.x, by: c.y, bz: p.baseHeight, rA: p.baseDiameter / 2, rB: p.pillarDiameter / 2 },
            );
          }
          structure.contacts.push(...extra);
        }
        store.updateInstance(inst.id, { support: structure, supportParams: { ...store.project.supportParams } });
        syncScene(vp, { overhang: overhangToggle.on, supports: true });
        renderSideStats();
        toast(`支撑完成：${structure.contacts.length} 个触点，${structure.segments.length} 段`, 'ok');
      })
      .catch(e => toast(e.message, 'error'))
      .finally(() => store.setBusy(false));
  };

  const statsHost = h('div');
  const renderSideStats = () => {
    const inst = store.selectedInstance;
    const s = inst?.support;
    if (!s) {
      mount(statsHost, h('div', { class: 'muted' }, '尚未生成支撑'));
      return;
    }
    const auto = s.contacts.filter(c => !c.manual).length;
    const manual = s.contacts.filter(c => c.manual).length;
    mount(statsHost, h('div', { class: 'stat-grid' },
      h('div', { class: 'stat' }, h('div', { class: 'k' }, '总触点'), h('div', { class: 'v' }, fmt(s.contacts.length, 0))),
      h('div', { class: 'stat' }, h('div', { class: 'k' }, '支撑段'), h('div', { class: 'v' }, fmt(s.segments.length, 0))),
      h('div', { class: 'stat' }, h('div', { class: 'k' }, '自动/手动'), h('div', { class: 'v' }, `${auto}/${manual}`)),
      h('div', { class: 'stat' }, h('div', { class: 'k' }, '模式'), h('div', { class: 'v', style: 'font-size:13px' }, s.mode === 'tree' ? '树状' : '直柱')),
    ));
  };

  const overhangToggle = { on: true };

  const paramCard = () => {
    const p = store.project.supportParams;
    const set = (patch: Partial<typeof p>) => {
      store.project.supportParams = { ...p, ...patch };
      void store.persistProject();
    };
    return h('div', { class: 'card' },
      h('h3', {}, '支撑参数'),
      h('div', { class: 'field-row' },
        h('button', {
          class: p.mode === 'tree' ? 'small primary' : 'small', style: 'flex:1',
          onclick: () => { set({ mode: 'tree' }); renderSide(); },
        }, '树状支撑'),
        h('button', {
          class: p.mode === 'straight' ? 'small primary' : 'small', style: 'flex:1',
          onclick: () => { set({ mode: 'straight' }); renderSide(); },
        }, '直柱支撑'),
      ),
      h('div', { style: 'height:10px' }),
      sliderField('临界悬垂角（度）', p.overhangAngle, 20, 70, 1, v => set({ overhangAngle: v })),
      sliderField('触点间距 mm（越小越密）', p.contactSpacing, 0.8, 6, 0.1, v => set({ contactSpacing: v })),
      sliderField('触点直径 mm', p.contactDiameter, 0.2, 1.2, 0.05, v => set({ contactDiameter: v })),
      sliderField('柱身直径 mm', p.pillarDiameter, 0.4, 2.5, 0.1, v => set({ pillarDiameter: v })),
      sliderField('树状最大倾角（度）', p.treeMaxAngle, 15, 60, 1, v => set({ treeMaxAngle: v })),
      sliderField('并枝间距 mm', p.treeMergeDistance, 0.5, 3, 0.1, v => set({ treeMergeDistance: v })),
      sliderField('底座直径 mm', p.baseDiameter, 1.5, 6, 0.25, v => set({ baseDiameter: v })),
      h('hr', { class: 'sep' }),
      h('button', {
        class: 'primary', style: 'width:100%',
        onclick: () => { if (store.selectedInstance) rerunSupports(); else toast('请先在摆放页选择实例', 'error'); },
      }, '自动生成支撑'),
      h('button', {
        style: 'width:100%;margin-top:8px',
        onclick: () => {
          const inst = store.selectedInstance;
          if (!inst) return;
          store.project.supportParams = { ...DEFAULT_SUPPORT_PARAMS };
          void store.persistProject();
          renderSide();
          toast('参数已重置为默认值', 'info');
        },
      }, '恢复默认参数'),
    );
  };

  const renderSide = () => {
    const inst = store.selectedInstance;
    mount(side, h('div', {},
      h('div', { class: 'card' },
        h('h3', {}, '当前实例'),
        inst ? h('div', {}, h('div', { style: 'font-weight:600;margin-bottom:8px' }, inst.name), statsHost)
          : h('div', { class: 'muted' }, '未选中实例，请到摆放页添加'),
      ),
      paramCard(),
      h('div', { class: 'card' },
        h('h3', {}, '手动编辑'),
        h('div', { class: 'field-row' },
          h('button', {
            class: `small ${pickMode === 'add' ? 'primary' : ''}`, style: 'flex:1',
            onclick: () => { pickMode = 'add'; vp.renderer.domElement.style.cursor = 'crosshair'; renderSide(); },
          }, '＋ 加触点'),
          h('button', {
            class: `small ${pickMode === 'delete' ? 'danger' : ''}`, style: 'flex:1',
            onclick: () => { pickMode = 'delete'; vp.renderer.domElement.style.cursor = 'not-allowed'; renderSide(); },
          }, '－ 删触点'),
          h('button', {
            class: 'small', style: 'flex:1',
            onclick: () => { pickMode = 'none'; vp.renderer.domElement.style.cursor = ''; renderSide(); },
          }, '退出'),
        ),
        h('div', { class: 'muted', style: 'margin:8px 0;font-size:11px;line-height:1.6' },
          pickMode === 'add' ? '在模型表面点击添加手动触点（自动补直柱到底板）'
            : pickMode === 'delete' ? '点击最近的触点将其删除并重新生成'
              : '选择模式后在视口模型上点击'),
        h('button', {
          class: 'small danger', style: 'width:100%;margin-top:6px',
          onclick: () => {
            manualContacts = []; blockedKeys.clear();
            if (inst?.support) rerunSupports();
            toast('已清除全部手动改动并重新生成', 'info');
          },
        }, '清除手动改动'),
        h('button', {
          class: 'small', style: 'width:100%;margin-top:8px',
          onclick: () => {
            if (!inst?.support) { toast('请先生成支撑', 'error'); return; }
            vp.showContactMarks(inst.support.contacts);
            toast(`已在模型表面渲染 ${inst.support.contacts.length} 个触点痕迹`, 'ok');
          },
        }, '显示表面触点痕迹'),
        h('div', { class: 'checkbox-row', style: 'margin-top:10px' },
          h('input', {
            type: 'checkbox', id: 'oh-toggle', checked: 'true',
            onchange: (e: Event) => {
              overhangToggle.on = (e.target as HTMLInputElement).checked;
              syncScene(vp, { overhang: overhangToggle.on, supports: true });
            },
          }),
          h('label', { for: 'oh-toggle', style: 'cursor:pointer' }, '悬垂面红色高亮'),
        ),
      ),
      h('div', { class: 'card' },
        h('h3', {}, '图例'),
        h('div', { class: 'legend' },
          h('span', {}, h('span', { class: 'dot', style: 'background:#d8645a' }), '悬朝下需要支撑'),
          h('span', {}, h('span', { class: 'dot', style: 'background:#6f93d6' }), '正常面'),
          h('span', {}, h('span', { class: 'dot', style: 'background:#d9a441' }), '支撑柱'),
          h('span', {}, h('span', { class: 'dot', style: 'background:#ff7b5e' }), '自动触点'),
          h('span', {}, h('span', { class: 'dot', style: 'background:#67e8a0' }), '手动触点'),
        ),
      ),
    ));
    renderSideStats();
  };
  renderSide();
}
