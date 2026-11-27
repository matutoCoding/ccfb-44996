import { h, toast, fmt, mount } from '../app/dom';
import { store } from '../app/store';
import { client } from '../app/compute-singleton';
import type { ModelRecord } from '../app/store';
import type { MeshData } from '../geo/types';

export function renderLibraryPage(host: HTMLElement) {
  const listHost = h('div');
  const refreshList = () => {
    mount(listHost, h('div', {},
      store.models.length === 0 ? h('div', { class: 'empty-hint' },
        h('div', { class: 'big' }, '模型库为空'),
        h('div', {}, '导入 STL / OBJ，或用下方按钮生成测试模型'))
        : h('div', {}, ...store.models.map(m => modelCard(m, refreshList))),
    ));
  };

  const fileInput = h('input', {
    type: 'file', accept: '.stl,.obj', style: 'display:none', multiple: 'true',
    onchange: async () => {
      const files = Array.from((fileInput as HTMLInputElement).files ?? []);
      for (const file of files) await importOne(file);
      (fileInput as HTMLInputElement).value = '';
      refreshList();
    },
  }) as HTMLInputElement;

  const importOne = async (file: File) => {
    store.setBusy(true, `解析 ${file.name}`, 5);
    try {
      const buffer = await file.arrayBuffer();
      const { mesh, warnings } = await client.parse(file.name, buffer);
      const report = await client.inspect(mesh);
      const rec = await store.saveModel(file.name.replace(/\.(stl|obj)$/i, ''), mesh, 'import', report);
      toast(`已导入 ${rec.name}：${fmt(rec.triangleCount, 0)} 面${warnings.length ? `（${warnings.length} 条警告）` : ''}`, 'ok');
      if (report.issues.length && report.issues[0] !== '未发现缺陷') {
        toast(`体检发现：${report.issues.slice(0, 2).join('；')}`, 'error', 5000);
      }
    } catch (e) {
      toast(`导入失败：${(e as Error).message}`, 'error', 5000);
    } finally {
      store.setBusy(false);
    }
  };

  const genProcedural = async (kind: 'bust' | 'dental' | 'hollow', label: string) => {
    store.setBusy(true, `生成${label}`, 30);
    try {
      const mesh = await client.procedural(kind, 40);
      const report = await client.inspect(mesh);
      const rec = await store.saveModel(label, mesh, 'procedural', report);
      toast(`${label} 已加入模型库（${fmt(rec.triangleCount, 0)} 面）`, 'ok');
      refreshList();
    } catch (e) {
      toast((e as Error).message, 'error');
    } finally {
      store.setBusy(false);
    }
  };

  const page = h('div', { class: 'page-body' },
    h('div', { class: 'sidebar wide scroll' },
      h('div', { class: 'card' },
        h('h3', {}, '导入模型'),
        h('p', { class: 'muted', style: 'margin:0 0 12px;line-height:1.7' },
          '支持二进制/ASCII STL 与 OBJ（多边形面自动三角化）。导入后自动体检：坏面、非流形、边界边、法线朝向、重复面、连通壳。'),
        h('button', { class: 'primary', style: 'width:100%', onclick: () => fileInput.click() }, '选择 STL / OBJ 文件'),
        fileInput,
      ),
      h('div', { class: 'card' },
        h('h3', {}, '程序化测试模型'),
        h('p', { class: 'muted', style: 'margin:0 0 12px' }, '内置三个覆盖典型难点的测试件，无需外部文件。'),
        h('div', { class: 'field-row' },
          h('button', { style: 'flex:1', onclick: () => genProcedural('bust', '带悬垂人像胸像') }, '人像'),
          h('button', { style: 'flex:1', onclick: () => genProcedural('dental', '牙模') }, '牙模'),
          h('button', { style: 'flex:1', onclick: () => genProcedural('hollow', '空心杯体件') }, '空心件'),
        ),
      ),
      h('div', { class: 'card' },
        h('h3', {}, '模型库'),
        h('div', { class: 'muted', style: 'margin-bottom:10px' }, `共 ${store.models.length} 个模型，存于 IndexedDB`),
        listHost,
      ),
    ),
    h('div', { class: 'main-area' },
      h('div', { class: 'empty-hint' },
        h('div', { class: 'big' }, '模型库'),
        h('div', {}, '在左侧导入或生成模型；点击模型卡片查看体检报告、修复或加入工程'),
      ),
    ),
  );

  mount(host, page);
  refreshList();
}

function modelCard(m: ModelRecord, changed: () => void) {
  const reportBlock = () => {
    if (!m.report) return h('div', { class: 'muted' }, '无体检数据');
    const r = m.report;
    const healthy = r.boundaryEdges === 0 && r.nonManifoldEdges === 0 && !r.normalsInward;
    return h('div', {},
      h('div', { class: 'hstack', style: 'margin:6px 0' },
        h('span', { class: `tag ${healthy ? 'ok' : 'bad'}` }, healthy ? '体检通过' : '存在缺陷'),
        h('span', { class: `tag ${m.source === 'import' ? 'import' : 'procedural'}` }, m.source === 'import' ? '导入' : '程序生成'),
      ),
      h('div', { class: 'meta' },
        h('div', {}, `边界边 ${r.boundaryEdges} · 非流形边 ${r.nonManifoldEdges} · 重复面 ${r.duplicatedFaces}`),
        h('div', {}, `连通壳 ${r.shells} · 法线${r.normalsInward ? '朝内 ⚠' : '朝外'} · 体积 ${fmt(Math.abs(r.signedVolume), 1)} mm³`),
        h('div', { style: 'margin-top:4px' }, ...r.issues.map(s => h('div', { class: healthy ? 'dim' : 'badge-danger' }, `· ${s}`))),
      ),
    );
  };

  const detail = h('div', { style: 'display:none;margin-top:10px' }, reportBlock());
  const toggle = h('span', { class: 'tag', style: 'cursor:pointer' }, '详情');
  toggle.addEventListener('click', e => {
    e.stopPropagation();
    detail.style.display = detail.style.display === 'none' ? 'block' : 'none';
  });

  const repair = h('button', {
    class: 'small', onclick: async (e: Event) => {
      e.stopPropagation();
      store.setBusy(true, '修复网格', 20);
      try {
        const mesh: MeshData = store.meshOf(m);
        const result = await client.repair(mesh);
        await store.saveModel(`${m.name}(已修复)`, result.mesh, m.source, result.reportAfter);
        toast(`修复完成：${result.fixed.join('、')}`, 'ok', 4500);
        changed();
      } catch (err) {
        toast((err as Error).message, 'error');
      } finally {
        store.setBusy(false);
      }
    },
  }, '一键修复');

  const addToProject = h('button', {
    class: 'small primary', onclick: (e: Event) => {
      e.stopPropagation();
      store.addInstance(m);
      toast(`已把 ${m.name} 加入工程，可前往摆放页调整`, 'ok');
    },
  }, '加入工程');

  const del = h('button', {
    class: 'small danger', onclick: async (e: Event) => {
      e.stopPropagation();
      if (!confirm(`删除模型 ${m.name}？`)) return;
      await store.deleteModel(m.id);
      changed();
      toast('已删除', 'info');
    },
  }, '删除');

  return h('div', { class: 'model-card' },
    h('div', { class: 'name' }, h('span', {}, m.name), toggle),
    h('div', { class: 'meta' },
      `${fmt(m.triangleCount, 0)} 面 · ${fmt(m.vertexCount, 0)} 顶点 · 尺寸 ${fmt(m.sizeX)}×${fmt(m.sizeY)}×${fmt(m.sizeZ)} mm`),
    detail,
    h('div', { class: 'hstack', style: 'margin-top:10px' }, addToProject, repair, h('span', { class: 'grow' }), del),
  );
}
