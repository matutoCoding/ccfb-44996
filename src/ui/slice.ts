import { h, mount, toast, fmt, fmtDuration, sliderField } from '../app/dom';
import { store } from '../app/store';
import { client } from '../app/compute-singleton';
import { deserializeMesh } from '../geo/serialize';
import type { SliceLayer, SliceResult } from '../geo/types';

export function renderSlicePage(host: HTMLElement) {
  const canvasHost = h('div', { class: 'slice-canvas-host' });
  const chartHost = h('div', { class: 'chart-host' });
  const side = h('div', { class: 'sidebar scroll' });
  const layerCanvas = h('canvas') as HTMLCanvasElement;
  const chartCanvas = h('canvas') as HTMLCanvasElement;
  let slice: SliceResult | null = store.project.lastSlice ?? null;
  let layerIdx = 0;

  const toolbar = h('div', { class: 'layer-toolbar' },
    h('button', { class: 'small', id: 'prev-layer' }, '‹ 上一层'),
    h('input', { type: 'range', id: 'layer-slider', min: '0', max: '1', value: '0' }) as HTMLInputElement,
    h('button', { class: 'small', id: 'next-layer' }, '下一层 ›'),
    h('span', { id: 'layer-label', class: 'mono dim', style: 'min-width:130px' }, '未切片'),
  );

  const page = h('div', { class: 'page-body' }, side,
    h('div', { class: 'main-area' }, toolbar, canvasHost, chartHost));
  mount(host, page);
  canvasHost.append(layerCanvas);
  chartHost.append(chartCanvas);

  // ---- 单层截面绘制（RLE 解码到 ImageData） ----
  function drawLayer(layer: SliceLayer) {
    const img = layer.diagImage;
    if (!img) { toast('该层无诊断栅格数据', 'error'); return; }
    layerCanvas.width = img.width;
    layerCanvas.height = img.height;
    const ctx = layerCanvas.getContext('2d')!;
    const data = ctx.createImageData(img.width, img.height);
    // RLE 逐行编码，-1 为行首标记
    const decodeRows = (rle: number[]) => {
      const mask = new Uint8Array(img.width * img.height);
      let row = -1, k = 0;
      while (k < rle.length) {
        if (rle[k] === -1) { row++; k++; continue; }
        const start = rle[k], len = rle[k + 1]; k += 2;
        if (row < 0 || row >= img.height) continue;
        for (let x = start; x < start + len && x < img.width; x++) mask[row * img.width + x] = 1;
      }
      return mask;
    };
    const solid = decodeRows(img.solidRLE);
    const support = decodeRows(img.supportRLE);
    const unsupported = decodeRows(img.unsupportedRLE);
    for (let i = 0; i < solid.length; i++) {
      const o = i * 4;
      if (unsupported[i]) { data.data[o] = 224; data.data[o + 1] = 90; data.data[o + 2] = 82; } // 红=未支撑
      else if (support[i] && solid[i]) { data.data[o] = 217; data.data[o + 1] = 164; data.data[o + 2] = 65; } // 橙=支撑覆盖
      else if (solid[i]) { data.data[o] = 111; data.data[o + 1] = 147; data.data[o + 2] = 214; } // 蓝=实体
      else if (support[i]) { data.data[o] = 150; data.data[o + 1] = 120; data.data[o + 2] = 70; } // 暗黄=悬空支撑
      else { data.data[o] = 18; data.data[o + 1] = 20; data.data[o + 2] = 26; }
      data.data[o + 3] = 255;
    }
    ctx.putImageData(data, 0, 0);
  }

  // ---- 面积 / 剥离力曲线 ----
  function drawChart() {
    if (!slice) return;
    const dpr = Math.min(devicePixelRatio, 2);
    const w = chartHost.clientWidth || 800, h = chartHost.clientHeight || 200;
    chartCanvas.width = w * dpr; chartCanvas.height = h * dpr;
    chartCanvas.style.width = `${w}px`; chartCanvas.style.height = `${h}px`;
    const ctx = chartCanvas.getContext('2d')!;
    ctx.scale(dpr, dpr);
    ctx.clearRect(0, 0, w, h);
    const layers = slice.layers;
    const padL = 52, padR = 52, padT = 14, padB = 26;
    const cw = w - padL - padR, ch = h - padT - padB;
    const maxArea = Math.max(...layers.map(l => l.areaWithSupports), 1);
    const maxForce = Math.max(...layers.map(l => l.peelForce), 0.01);
    const xAt = (i: number) => padL + (i / Math.max(1, layers.length - 1)) * cw;

    // 网格 + 轴标签
    ctx.strokeStyle = '#2a303c'; ctx.fillStyle = '#6b7484'; ctx.font = '10px sans-serif'; ctx.lineWidth = 1;
    for (let g = 0; g <= 4; g++) {
      const y = padT + (g / 4) * ch;
      ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
      ctx.fillText(`${fmt(maxArea * (1 - g / 4), 0)}`, 6, y + 3);
    }
    // 面积曲线（蓝）
    ctx.strokeStyle = '#6f93d6'; ctx.lineWidth = 1.6; ctx.beginPath();
    layers.forEach((l, i) => { const x = xAt(i), y = padT + (1 - l.areaWithSupports / maxArea) * ch; i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    ctx.stroke();
    // 剥离力曲线（橙红）
    ctx.strokeStyle = '#e07a5a'; ctx.beginPath();
    layers.forEach((l, i) => { const x = xAt(i), y = padT + (1 - l.peelForce / maxForce) * ch; i ? ctx.lineTo(x, y) : ctx.moveTo(x, y); });
    ctx.stroke();
    // 当前层游标
    const cx = xAt(layerIdx);
    ctx.strokeStyle = '#e6e9ef'; ctx.setLineDash([4, 3]); ctx.beginPath(); ctx.moveTo(cx, padT); ctx.lineTo(cx, padT + ch); ctx.stroke(); ctx.setLineDash([]);
    // 最大剥离力标记
    const mx = xAt(slice.maxPeelLayer);
    ctx.fillStyle = '#ff5b50';
    ctx.beginPath(); ctx.arc(mx, padT + (1 - layers[slice.maxPeelLayer].peelForce / maxForce) * ch, 4, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#ff8f88'; ctx.fillText(`最大剥离力 第${slice.maxPeelLayer + 1}层 ${fmt(layers[slice.maxPeelLayer].peelForce, 2)}N`, mx + 8, padT + 12);
    // 图例
    ctx.fillStyle = '#6f93d6'; ctx.fillText('— 截面积 mm²', padL, h - 8);
    ctx.fillStyle = '#e07a5a'; ctx.fillText('— 剥离力 N（右峰为最大层）', padL + 120, h - 8);
  }

  const updateLayerUI = () => {
    if (!slice) return;
    const layer = slice.layers[layerIdx];
    drawLayer(layer);
    drawChart();
    const slider = toolbar.querySelector('#layer-slider') as HTMLInputElement;
    slider.value = String(layerIdx);
    const label = toolbar.querySelector('#layer-label') as HTMLElement;
    const unsupported = layer.islands.filter(i => !i.supported);
    label.innerHTML = `第 ${layerIdx + 1}/${slice.layerCount} 层 · z=${fmt(layer.z, 2)}mm`;
    renderSide(layer, unsupported.length);
  };

  const renderSide = (layer: SliceLayer, unsupportedCount: number) => {
    const resin = store.selectedResin;
    mount(side, h('div', {},
      h('div', { class: 'card' },
        h('h3', {}, '切片参数'),
        sliderField('层厚 mm', store.project.sliceParams.layerHeight, 0.02, 0.2, 0.01, v => {
          store.project.sliceParams.layerHeight = v; void store.persistProject();
        }),
        sliderField('诊断栅格 mm/px', store.project.sliceParams.gridResolution, 0.2, 1.5, 0.1, v => {
          store.project.sliceParams.gridResolution = v; void store.persistProject();
        }),
        h('button', { class: 'primary', style: 'width:100%;margin-top:8px', onclick: runSlice }, '开始切片'),
      ),
      slice ? h('div', { class: 'card' },
        h('h3', {}, '总体结果'),
        h('div', { class: 'stat-grid' },
          h('div', { class: 'stat' }, h('div', { class: 'k' }, '总层数'), h('div', { class: 'v' }, fmt(slice.layerCount, 0))),
          h('div', { class: 'stat' }, h('div', { class: 'k' }, '模型体积'), h('div', { class: 'v' }, `${fmt(slice.totalVolume / 1000, 2)} cm³`)),
          h('div', { class: 'stat' }, h('div', { class: 'k' }, '支撑体积'), h('div', { class: 'v' }, `${fmt(slice.supportVolume / 1000, 2)} cm³`)),
          h('div', { class: 'stat' }, h('div', { class: 'k' }, '网格体积'), h('div', { class: 'v' }, `${fmt(slice.meshVolume / 1000, 2)} cm³`)),
        ),
        h('div', { class: `field ${slice.volumeCheckError < 0.05 ? 'badge-ok' : 'badge-danger'}`, style: 'margin-top:10px' },
          `截面/网格体积偏差 ${fmt(slice.volumeCheckError * 100, 2)}% ${slice.volumeCheckError < 0.05 ? '✓ 一致' : '⚠ 偏差大（可能含重叠壳）'}`),
        slice.timeEstimateSec ? h('div', { class: 'stat', style: 'margin-top:8px' },
          h('div', { class: 'k' }, `预估打印时间（${resin.name}）`),
          h('div', { class: 'v' }, fmtDuration(slice.timeEstimateSec))) : null,
        slice.massEstimateG ? h('div', { class: 'stat', style: 'margin-top:8px' },
          h('div', { class: 'k' }, '预估耗材质量'), h('div', { class: 'v' }, `${fmt(slice.massEstimateG, 1)} g`)) : null,
      ) : null,
      h('div', { class: 'card' },
        h('h3', {}, '当前层'),
        h('div', { class: 'stat-grid' },
          h('div', { class: 'stat' }, h('div', { class: 'k' }, '截面积'), h('div', { class: 'v' }, `${fmt(layer.area, 1)}`)),
          h('div', { class: 'stat' }, h('div', { class: 'k' }, '周长 mm'), h('div', { class: 'v' }, fmt(layer.perimeter, 1))),
          h('div', { class: 'stat' }, h('div', { class: 'k' }, '剥离力 N'), h('div', { class: 'v' }, fmt(layer.peelForce, 2))),
          h('div', { class: 'stat' }, h('div', { class: 'k' }, '孤岛数'), h('div', { class: 'v' }, fmt(layer.islands.length, 0))),
        ),
        h('div', { style: 'margin-top:10px' },
          h('div', { class: unsupportedCount === 0 ? 'badge-ok' : 'badge-danger', style: 'font-weight:600' },
            unsupportedCount === 0 ? '✓ 本层孤岛全部有支撑/托底' : `⚠ ${unsupportedCount} 个孤岛未被支撑（图中红色）`),
          ...layer.islands.map((isl, k) => h('div', {
            class: 'list-item', style: 'margin-top:6px;font-size:11px',
          },
            h('span', { class: 'name' }, `孤岛#${k} 面积${fmt(isl.area, 1)}mm² 中心(${fmt(isl.cx)},${fmt(isl.cy)})`),
            h('span', { class: `tag ${isl.supported ? 'ok' : 'bad'}` }, isl.supported ? '已支撑' : '漏支撑'),
          )),
        ),
      ),
      h('div', { class: 'card' },
        h('h3', {}, '图例'),
        h('div', { class: 'legend' },
          h('span', {}, h('span', { class: 'dot', style: 'background:#6f93d6' }), '实体截面'),
          h('span', {}, h('span', { class: 'dot', style: 'background:#d9a441' }), '支撑覆盖'),
          h('span', {}, h('span', { class: 'dot', style: 'background:#e05a52' }), '未支撑孤岛'),
        ),
      ),
    ));
  };

  function runSlice() {
    const inst = store.selectedInstance;
    if (!inst) { toast('请先在摆放页选择实例', 'error'); return; }
    store.setBusy(true, '切片中', 5);
    client.slice(deserializeMesh(inst.workMesh), store.project.sliceParams, inst.support, store.selectedResin, store.project.copies,
      (pct, label) => store.setProgress(pct, label))
      .then(result => {
        slice = result;
        store.project.lastSlice = result;
        layerIdx = 0;
        void store.persistProject();
        (toolbar.querySelector('#layer-slider') as HTMLInputElement).max = String(result.layerCount - 1);
        updateLayerUI();
        toast(`切片完成：${result.layerCount} 层，坏环 ${result.brokenLoops}，体积偏差 ${fmt(result.volumeCheckError * 100, 2)}%`, 'ok', 4500);
      })
      .catch(e => toast(e.message, 'error'))
      .finally(() => store.setBusy(false));
  }

  toolbar.querySelector('#prev-layer')!.addEventListener('click', () => {
    if (!slice) return;
    layerIdx = Math.max(0, layerIdx - 1); updateLayerUI();
  });
  toolbar.querySelector('#next-layer')!.addEventListener('click', () => {
    if (!slice) return;
    layerIdx = Math.min(slice.layerCount - 1, layerIdx + 1); updateLayerUI();
  });
  (toolbar.querySelector('#layer-slider') as HTMLInputElement).addEventListener('input', e => {
    layerIdx = parseInt((e.target as HTMLInputElement).value, 10);
    if (slice) updateLayerUI();
  });
  canvasHost.addEventListener('wheel', e => {
    if (!slice) return;
    layerIdx = Math.max(0, Math.min(slice.layerCount - 1, layerIdx + (e.deltaY > 0 ? 1 : -1)));
    updateLayerUI();
  }, { passive: true });
  const onResize = () => { if (slice) drawChart(); };
  window.addEventListener('resize', onResize);
  // 页面切走时由 main.ts 调用，移除窗口监听避免重复绑定
  (host as HTMLElement & { __cleanup?: () => void }).__cleanup = () => window.removeEventListener('resize', onResize);

  if (slice) {
    (toolbar.querySelector('#layer-slider') as HTMLInputElement).max = String(slice.layerCount - 1);
    updateLayerUI();
  } else {
    mount(side, h('div', { class: 'card' }, h('h3', {}, '切片'), h('div', { class: 'muted' }, '设置层厚后点击「开始切片」')));
  }
}
