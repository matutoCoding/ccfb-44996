import { h, mount, toast, fmt, sliderField, numberField } from '../app/dom';
import { store } from '../app/store';
import { client } from '../app/compute-singleton';
import { getViewport, syncScene, emptyHintIfNoInstance } from '../app/viewport-sync';
import { deserializeMesh, serializeMesh } from '../geo/serialize';
import { groundMesh } from '../geo/mesh';
import { transformMesh } from '../geo/math3d';

export function renderLayoutPage(host: HTMLElement) {
  const vpHost = h('div', { class: 'viewport-host' });
  const side = h('div', { class: 'sidebar scroll' });

  const page = h('div', { class: 'page-body' }, side, h('div', { class: 'main-area' }, vpHost));
  mount(host, page);
  const vp = getViewport(vpHost);
  syncScene(vp);
  emptyHintIfNoInstance(vpHost);

  const renderSide = () => {
    mount(side, h('div', {},
      h('div', { class: 'card' },
        h('h3', {}, '场景实例', h('span', { class: 'count' }, `${store.project.instances.length} 个`)),
        ...store.project.instances.map(inst => h('div', {
          class: `list-item ${inst.id === store.selectedInstanceId ? 'selected' : ''}`,
          style: inst.id === store.selectedInstanceId ? 'border:1px solid var(--accent)' : '',
          onclick: () => { store.selectInstance(inst.id); renderSide(); },
        },
          h('span', { class: 'name' }, inst.name),
          h('button', {
            class: 'small danger', onclick: (e: Event) => {
              e.stopPropagation();
              store.removeInstance(inst.id);
              syncScene(vp); renderSide();
            },
          }, '移除'),
        )),
        store.project.instances.length === 0 ? h('div', { class: 'muted' }, '请到模型库加入模型') : null,
      ),
      transformCard(),
      orientCard(),
    ));
  };

  function transformCard() {
    const inst = store.selectedInstance;
    if (!inst) return h('div', { class: 'card' }, h('h3', {}, '变换'), h('div', { class: 'muted' }, '未选中实例'));
    const mesh = deserializeMesh(inst.workMesh);
    const stats = (() => {
      const p = mesh.positions;
      let minZ = Infinity, maxZ = -Infinity, minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
      for (let i = 0; i < p.length; i += 3) {
        minX = Math.min(minX, p[i]); maxX = Math.max(maxX, p[i]);
        minY = Math.min(minY, p[i + 1]); maxY = Math.max(maxY, p[i + 1]);
        minZ = Math.min(minZ, p[i + 2]); maxZ = Math.max(maxZ, p[i + 2]);
      }
      return { h: maxZ - minZ, fx: maxX - minX, fy: maxY - minY };
    })();

    const update = (patch: Partial<typeof inst>) => {
      store.updateInstance(inst.id, patch);
      // 实时预览：把旋转/平移施加到工作网格副本（不落地，烘焙时才落地）
      const live = deserializeMesh(inst.workMesh);
      transformMesh(live.positions, inst.rotX, inst.rotY, inst.rotZ, inst.x, inst.y);
      vp.removeModel(inst.id);
      vp.setModel(inst.id, live, 'solid');
      vp.frameAll();
    };

    return h('div', { class: 'card' },
      h('h3', {}, '手动摆放'),
      h('div', { class: 'stat-grid', style: 'margin-bottom:12px' },
        h('div', { class: 'stat' }, h('div', { class: 'k' }, '高度'), h('div', { class: 'v' }, `${fmt(stats.h)} mm`)),
        h('div', { class: 'stat' }, h('div', { class: 'k' }, '底面尺寸'), h('div', { class: 'v' }, `${fmt(stats.fx)}×${fmt(stats.fy)}`)),
      ),
      sliderField('绕 X 旋转（度）', inst.rotX, -90, 90, 1, v => update({ rotX: v })),
      sliderField('绕 Y 旋转（度）', inst.rotY, 0, 360, 1, v => update({ rotY: v })),
      sliderField('绕 Z 旋转（度）', inst.rotZ, -180, 180, 1, v => update({ rotZ: v })),
      h('hr', { class: 'sep' }),
      numberField('平移 X（mm）', inst.x, 1, v => update({ x: v })),
      numberField('平移 Y（mm）', inst.y, 1, v => update({ y: v })),
      h('button', {
        class: 'small', style: 'width:100%;margin-top:6px',
        onclick: () => {
          // 把当前 rotX/rotY/rotZ 烘焙进工作网格并重新落地
          store.setBusy(true, '应用变换', 40);
          try {
            const live = deserializeMesh(inst.workMesh);
            transformMesh(live.positions, inst.rotX, inst.rotY, inst.rotZ, inst.x, inst.y);
            const grounded = groundMesh(live);
            store.updateInstance(inst.id, {
              workMesh: serializeMesh(grounded), rotX: 0, rotY: 0, rotZ: 0, x: 0, y: 0, support: undefined,
            });
            syncScene(vp); renderSide();
            toast('变换已烘焙并重新落地，原支撑已清除', 'ok');
          } catch (e) {
            toast((e as Error).message, 'error');
          } finally {
            store.setBusy(false);
          }
        },
      }, '烘焙变换并重新落地'),
    );
  }

  function orientCard() {
    const inst = store.selectedInstance;
    if (!inst) return null;
    const resultHost = h('div');
    const run = () => {
      store.setBusy(true, '姿态扫描', 5);
      client.orient(deserializeMesh(inst.workMesh), store.project.supportParams.overhangAngle, 15,
        (pct, label) => store.setProgress(pct, label))
        .then(({ scores, best }) => {
          const rows = scores.slice(0, 5).map((sc, i) => h('tr', {
            style: i === 0 ? 'background:#243049' : '',
            onclick: () => applyChoice(sc),
          },
            h('td', {}, i === 0 ? '★ 最优' : `#${i + 1}`),
            h('td', {}, `${sc.rotX}° / ${sc.rotY}°`),
            h('td', {}, fmt(sc.overhangArea)),
            h('td', {}, fmt(sc.suctionArea)),
            h('td', {}, fmt(sc.cost, 3)),
          ));
          mount(resultHost, h('div', {},
            h('table', { class: 'table-wrap' },
              h('thead', {}, h('tr', {}, h('th', {}, '排名'), h('th', {}, 'Rx/Ry'), h('th', {}, '悬垂面积'), h('th', {}, '吸盘面积'), h('th', {}, '成本'))),
              h('tbody', {}, ...rows),
            ),
            h('div', { class: 'muted', style: 'margin-top:8px' }, '点击任一行应用该姿态；成本=悬垂+吸盘+高度加权，越小越好。'),
          ));
          toast(`最优姿态 ${best.rotX}°/${best.rotY}°，悬垂面积 ${fmt(best.overhangArea)} mm²`, 'ok');
        })
        .catch(e => toast(e.message, 'error'))
        .finally(() => store.setBusy(false));
    };
    const applyChoice = (sc: { rotX: number; rotY: number }) => {
      store.setBusy(true, '应用姿态', 50);
      client.applyOrient(deserializeMesh(inst.workMesh), sc.rotX, sc.rotY).then(mesh => {
        store.updateInstance(inst.id, {
          workMesh: serializeMesh(mesh), rotX: 0, rotY: 0, rotZ: 0, x: 0, y: 0,
          orientRotX: sc.rotX, orientRotY: sc.rotY, support: undefined,
        });
        syncScene(vp); renderSide();
        toast(`已应用姿态 ${sc.rotX}°/${sc.rotY}° 并落地`, 'ok');
      }).catch(e => toast(e.message, 'error')).finally(() => store.setBusy(false));
    };

    return h('div', { class: 'card' },
      h('h3', {}, '自动摆角'),
      h('p', { class: 'muted', style: 'margin:0 0 10px;line-height:1.7' },
        '扫描全部姿态，按悬垂面积（朝下三角面）与吸盘效应（封闭凹腔朝上杯底）加权找最优倾角，兼顾成型高度。'),
      h('button', { class: 'primary', style: 'width:100%', onclick: run }, '开始姿态扫描'),
      h('div', { style: 'margin-top:12px' }, resultHost),
    );
  }

  renderSide();
}
