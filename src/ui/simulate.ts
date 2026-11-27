import { h, mount, toast, fmt, fmtDuration } from '../app/dom';
import { store } from '../app/store';
import type { SliceLayer, SliceResult } from '../geo/types';

export function renderSimulatePage(host: HTMLElement) {
  const slice: SliceResult | null = store.project.lastSlice ?? null;
  const canvasHost = h('div', { class: 'slice-canvas-host' });
  const layerCanvas = h('canvas') as HTMLCanvasElement;
  const side = h('div', { class: 'sidebar scroll' });
  let layerIdx = 0;
  let playing = false;
  let timer: number | null = null;
  let speed = 8; // 层/秒

  const toolbar = h('div', { class: 'layer-toolbar' },
    h('button', { class: 'small primary', id: 'play-btn' }, '▶ 播放'),
    h('button', { class: 'small', id: 'prev' }, '‹'),
    h('input', { type: 'range', id: 'slider', min: '0', max: slice ? String(slice.layerCount - 1) : '0' }) as HTMLInputElement,
    h('button', { class: 'small', id: 'next' }, '›'),
    h('select', { id: 'speed' },
      h('option', { value: '4' }, '4 层/秒'),
      h('option', { value: '8', selected: 'true' }, '8 层/秒'),
      h('option', { value: '20' }, '20 层/秒'),
      h('option', { value: '50' }, '50 层/秒'),
    ),
    h('button', { class: 'small', id: 'jump-max' }, '定位最大剥离力层'),
  );

  const page = h('div', { class: 'page-body' }, side,
    h('div', { class: 'main-area' }, toolbar, canvasHost));
  mount(host, page);
  canvasHost.append(layerCanvas);

  if (!slice) {
    mount(side, h('div', { class: 'card' },
      h('h3', {}, '打印推演'),
      h('div', { class: 'muted' }, '还没有切片结果。请先到「切片预览」页完成切片。'),
    ));
    canvasHost.append(h('div', { class: 'empty-hint' },
      h('div', { class: 'big' }, '无切片数据'),
      h('div', {}, '切片后可在此逐层回放固化与剥离过程')));
    return;
  }
  const sl: SliceResult = slice;

  function drawLayer(layer: SliceLayer, cumulative: boolean) {
    const img = layer.diagImage;
    if (!img) return;
    layerCanvas.width = img.width;
    layerCanvas.height = img.height;
    const ctx = layerCanvas.getContext('2d')!;
    const data = ctx.createImageData(img.width, img.height);
    const decode = (rle: number[]) => {
      const mask = new Uint8Array(img.width * img.height);
      let row = -1, k = 0;
      while (k < rle.length) {
        if (rle[k] === -1) { row++; k++; continue; }
        const start = rle[k], len = rle[k + 1]; k += 2;
        for (let x = start; x < start + len && x < img.width; x++) mask[row * img.width + x] = 1;
      }
      return mask;
    };
    const solid = decode(img.solidRLE);
    const support = decode(img.supportRLE);
    const unsupported = decode(img.unsupportedRLE);
    for (let i = 0; i < solid.length; i++) {
      const o = i * 4;
      // 回放模式：已固化实体用亮色，未支撑红色警示
      if (unsupported[i]) { data.data[o] = 224; data.data[o + 1] = 90; data.data[o + 2] = 82; }
      else if (support[i] && solid[i]) { data.data[o] = 217; data.data[o + 1] = 164; data.data[o + 2] = 65; }
      else if (solid[i]) {
        data.data[o] = cumulative ? 96 : 111; data.data[o + 1] = cumulative ? 132 : 147; data.data[o + 2] = cumulative ? 196 : 214;
      } else if (support[i]) { data.data[o] = 150; data.data[o + 1] = 120; data.data[o + 2] = 70; }
      else { data.data[o] = 18; data.data[o + 1] = 20; data.data[o + 2] = 26; }
      data.data[o + 3] = 255;
    }
    ctx.putImageData(data, 0, 0);
    // 层信息角标
    ctx.fillStyle = 'rgba(0,0,0,0.65)';
    ctx.fillRect(8, 8, 250, 52);
    ctx.fillStyle = '#e6e9ef'; ctx.font = '13px sans-serif';
    ctx.fillText(`第 ${layerIdx + 1}/${sl.layerCount} 层  z=${fmt(layer.z, 2)} mm`, 18, 29);
    ctx.fillStyle = layer.peelForce > sl.layers[sl.maxPeelLayer].peelForce * 0.8 ? '#ff8f88' : '#9aa4b4';
    ctx.fillText(`剥离力 ${fmt(layer.peelForce, 2)} N · 面积 ${fmt(layer.area, 1)} mm²`, 18, 50);
  }

  function renderSide() {
    const layer = sl.layers[layerIdx];
    const maxLayer = sl.layers[sl.maxPeelLayer];
    const resin = store.selectedResin;
    const bottomLayers = resin.bottomLayers;
    mount(side, h('div', {},
      h('div', { class: 'card' },
        h('h3', {}, '回放控制'),
        h('div', { class: 'muted', style: 'line-height:1.8' },
          h('div', {}, `当前：第 ${layerIdx + 1} 层 / 共 ${sl.layerCount} 层`),
          h('div', {}, `层高：${fmt(sl.layerHeight, 3)} mm`),
          h('div', {}, layerIdx < bottomLayers
            ? h('span', { class: 'tag warn' }, `底基层（${layerIdx + 1}/${bottomLayers}，曝光 ${resin.bottomExposureSec}s）`)
            : h('span', { class: 'tag ok' }, `普通层（曝光 ${resin.normalExposureSec}s）`)),
        ),
      ),
      h('div', { class: 'card' },
        h('h3', {}, '剥离力分析'),
        h('div', { class: 'stat-grid' },
          h('div', { class: 'stat' }, h('div', { class: 'k' }, '最大剥离力'), h('div', { class: 'v badge-danger' }, `${fmt(maxLayer.peelForce, 2)} N`)),
          h('div', { class: 'stat' }, h('div', { class: 'k' }, '出现层'), h('div', { class: 'v' }, `#${sl.maxPeelLayer + 1}`)),
          h('div', { class: 'stat' }, h('div', { class: 'k' }, '该层面积'), h('div', { class: 'v' }, `${fmt(maxLayer.area, 1)} mm²`)),
          h('div', { class: 'stat' }, h('div', { class: 'k' }, '该层周长'), h('div', { class: 'v' }, `${fmt(maxLayer.perimeter, 1)} mm`)),
        ),
        h('p', { class: 'muted', style: 'margin:10px 0 0;line-height:1.7;font-size:12px' },
          '剥离力 = 面积项（含大截面吸盘惩罚）+ 周长项。最大剥离力层是掉板风险最高的位置，应确认该层孤岛全部有支撑。'),
      ),
      h('div', { class: 'card' },
        h('h3', {}, '打印进度'),
        h('div', { class: 'stat-grid' },
          h('div', { class: 'stat' }, h('div', { class: 'k' }, '已完成高度'), h('div', { class: 'v' }, `${fmt(layer.z, 1)} mm`)),
          h('div', { class: 'stat' }, h('div', { class: 'k' }, '进度'), h('div', { class: 'v' }, `${fmt((layerIdx + 1) / sl.layerCount * 100, 1)}%`)),
          h('div', { class: 'stat' }, h('div', { class: 'k' }, '预计总时间'), h('div', { class: 'v', style: 'font-size:13px' }, sl.timeEstimateSec ? fmtDuration(sl.timeEstimateSec) : '-')),
          h('div', { class: 'stat' }, h('div', { class: 'k' }, '已用约'), h('div', { class: 'v', style: 'font-size:13px' }, sl.timeEstimateSec ? fmtDuration(sl.timeEstimateSec * (layerIdx + 1) / sl.layerCount) : '-')),
        ),
      ),
      h('div', { class: 'card' },
        h('h3', {}, '本层孤岛'),
        layer.islands.length === 0 ? h('div', { class: 'muted' }, '空层') : h('div', {},
          ...layer.islands.map((isl, k) => h('div', { class: 'list-item', style: 'font-size:11px' },
            h('span', { class: 'name' }, `#${k} 面积 ${fmt(isl.area, 1)}mm²`),
            h('span', { class: `tag ${isl.supported ? 'ok' : 'bad'}` }, isl.supported ? '已支撑' : '漏'),
          ))),
      ),
    ));
  }

  const update = () => {
    drawLayer(sl.layers[layerIdx], true);
    (toolbar.querySelector('#slider') as HTMLInputElement).value = String(layerIdx);
    renderSide();
  };

  const stop = () => {
    playing = false;
    if (timer !== null) { clearInterval(timer); timer = null; }
    (toolbar.querySelector('#play-btn') as HTMLElement).textContent = '▶ 播放';
  };
  const play = () => {
    playing = true;
    (toolbar.querySelector('#play-btn') as HTMLElement).textContent = '⏸ 暂停';
    timer = window.setInterval(() => {
      if (layerIdx >= sl.layerCount - 1) { stop(); return; }
      layerIdx++; update();
    }, 1000 / speed);
  };

  toolbar.querySelector('#play-btn')!.addEventListener('click', () => playing ? stop() : play());
  toolbar.querySelector('#prev')!.addEventListener('click', () => { layerIdx = Math.max(0, layerIdx - 1); update(); });
  toolbar.querySelector('#next')!.addEventListener('click', () => { layerIdx = Math.min(sl.layerCount - 1, layerIdx + 1); update(); });
  (toolbar.querySelector('#slider') as HTMLInputElement).addEventListener('input', e => {
    layerIdx = parseInt((e.target as HTMLInputElement).value, 10); update();
  });
  (toolbar.querySelector('#speed') as HTMLSelectElement).addEventListener('change', e => {
    speed = parseInt((e.target as HTMLSelectElement).value, 10);
    if (playing) { stop(); play(); }
  });
  toolbar.querySelector('#jump-max')!.addEventListener('click', () => {
    layerIdx = sl.maxPeelLayer; update();
    toast(`已定位到最大剥离力层 #${sl.maxPeelLayer + 1}（${fmt(sl.layers[sl.maxPeelLayer].peelForce, 2)} N）`, 'warn', 4000);
  });

  update();
  (host as HTMLElement & { __cleanup?: () => void }).__cleanup = () => stop();
}
