const VERSION = 'xXb9ce5NQcmz2YP1TUjiJBw9EBJtqRLrDDjvWhFg4rg';
const FILES = [{"path":"index.html","size":5973,"sha256":"hGBVf--NRyv7qlALF2fnJHq4aP73ZNjF-2HBFOGELL4"},{"path":"style.css","size":7201,"sha256":"rvRRxwXNroDycOW2zESZvXqhX-Jscrt_qG1w6iEpag4"},{"path":"app.js","size":45100,"sha256":"ZoIUexuUIpqE1sVOR1gt20qeictdWb0ogKA7-iSotr0"},{"path":"engine.js","size":23776,"sha256":"Jwe4qvFWq6BCljmfBpuTB1TNPWJJqiv7kiOBxF4dbNw"},{"path":"moves.js","size":11370,"sha256":"Jz2IWe-dzzmrc5WjWtv2Mzy0WEBb1PckkUQQ9BU_Cfc"},{"path":"session.js","size":3430,"sha256":"6jEPjYr9Hf483-qGDMdmPuuja4ViDvkkYRFCcWZhyX4"},{"path":"planlink.js","size":4709,"sha256":"GH3zijWf-eyaRXI_sn6nj2mf5LNHZrYRVz_Ho9GLHfE"},{"path":"offline.js","size":1682,"sha256":"GFV0BmmJe7GO0QGxMRQ217SXY4VPDFphHn0N5e1OHQk"},{"path":"voice.js","size":4889,"sha256":"LhhIucQelXxkAmXip1K3fI2M0O9XbXuvf0qrkSCSBw0"},{"path":"voice/index.json","size":10049,"sha256":"JEEAhgrKm4vS0im2dJOY0OiTSPLeixu3q3GXwYmbWUQ"},{"path":"voice/pack.bin","size":1924637,"sha256":"pRduuiJ7Bg77qJ3CNTCiWJPVmHw5NTpXrYCe9ziBLSU"},{"path":"manifest.webmanifest","size":448,"sha256":"tcasOm6ah_7n2Kkqju4fp9kirMGiGGYkX4eABY_Kaj4"},{"path":"icons/icon-180.png","size":10188,"sha256":"gzwlmixMIRZIZELtPtdgAVZSsbsw764joncbCBKHYOY"},{"path":"icons/icon-192.png","size":10923,"sha256":"x24UK6U3JQTrzslXUCH7WFyoNpyv2EmJ9Ui9_pErdp0"},{"path":"icons/icon-512.png","size":30028,"sha256":"AUT34aYVKOObcEhCtMFC4SvffiuKas0gv134-tshwwU"},{"path":"vendor/tasks-vision/vision_bundle.mjs","size":167615,"sha256":"x4bLbCgx5l6VzV0jdv63wZ_xM8d3Ydn1tgg8xokBA6s"},{"path":"vendor/tasks-vision/wasm/vision_wasm_internal.js","size":345233,"sha256":"Z7StZ5RJcSs3EfKXmlgPiTmA4F5szsdMiRSQlDh-2LQ"},{"path":"vendor/tasks-vision/wasm/vision_wasm_internal.wasm","size":13793926,"sha256":"GaUhI_EwEbwQZVbVxA9d7aki4BIg67msypsscpK9ASI"},{"path":"vendor/tasks-vision/LICENSE","size":12331,"sha256":"hwfu8FM5h-_FsVXWR2HutuIHk_ULm9Gmja0c9HGdDtg"},{"path":"vendor/tasks-vision/NOTICE","size":1385978,"sha256":"RCEJF-b5fsYtUP31kQMld5-mGzAHy-r2iEduvv_QQ9s"},{"path":"models/pose_landmarker_lite.task","size":5777746,"sha256":"WZKeHR7pUodzXd2DOxnPSsRtKbx6_du_Z1PEWWkNV0o"},{"path":"models/pose_landmarker_full.task","size":9398198,"sha256":"Tqpet6mDZSIQh2k_zChjNM8IWOLrbhW1BqpKfs3OxK0"},{"path":"README.md","size":720,"sha256":"oVMTQ8BCIUBxjGli7ifrMzJXT8818LyQ3oRGQY8NSmk"},{"path":".nojekyll","size":0,"sha256":"47DEQpj8HBSa-_TImW-5JCeuQeRkm5NMpJWZG3hSuFU"}];
// 构建时在前两行写入 VERSION 和 FILES。文件地址一律相对当前仓库。
const scope = self.registration.scope;
const prefix = 'live-coach:' + encodeURIComponent(scope) + ':';
const cacheName = prefix + VERSION;
const workerURL = new URL('sw.js', scope).href;
const indexURL = new URL('index.html', scope).href;
const resources = new Set(FILES.map(file => new URL(file.path, scope).href));
resources.add(workerURL);

const message = (state, percent) => ({type:'offline', state, percent, version:VERSION});
let progress, stored = false, repair;
function isPage(client) {
  if (!client?.url) return false;
  const url = new URL(client.url);
  if (url.searchParams.has('src')) return false;
  url.search = url.hash = '';
  return url.href === scope || url.href === indexURL;
}
async function report(state, percent) {
  if (progress?.state === state && progress.percent === percent) return;
  progress = message(state, percent);
  try {
    const pages = await self.clients.matchAll({type:'window', includeUncontrolled:true});
    for (const page of pages) if (isPage(page)) page.postMessage(progress);
  } catch { /* 页面可能已关闭，不中断预存。 */ }
}

async function digest(bytes) {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return btoa(String.fromCharCode(...new Uint8Array(hash)))
    .replaceAll('+','-').replaceAll('/','_').replace(/=+$/, '');
}
async function download(url) {
  const response = await fetch(url, {cache:'no-store', mode:'same-origin', redirect:'error'});
  if (!response.ok) throw Error('未取到离线文件');
  return response;
}
async function verified(response, file, onBytes) {
  let bytes;
  if (response.body?.getReader) {
    const reader = response.body.getReader();
    bytes = new Uint8Array(file.size);
    let offset = 0;
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      if (value.length > bytes.length - offset) {
        await reader.cancel();
        throw Error('离线文件过大');
      }
      bytes.set(value, offset);
      offset += value.length;
      if (onBytes) await onBytes(offset);
    }
    if (offset !== file.size) throw Error('离线文件未下完');
  } else bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length !== file.size || await digest(bytes) !== file.sha256) throw Error('离线文件校验失败');
  // 浏览器交付的已是解压后的字节，不能再附带传输时的压缩和长度。
  const headers = new Headers(response.headers);
  for (const name of ['content-encoding','content-length','transfer-encoding','vary']) headers.delete(name);
  return new Response(bytes, {headers});
}
async function store(cache, file, sources, onBytes) {
  const url = new URL(file.path, scope).href;
  // 旧清单不能证明缓存没坏。按新清单核对实际内容，成功才在外层记入进度。
  for (const name of sources) {
    let copy;
    try {
      const entry = await caches.match(url, {cacheName:name, ignoreVary:true});
      if (!entry?.ok) continue;
      copy = await verified(entry, file);
    } catch { continue; }
    if (name !== cacheName) await cache.put(url, copy);
    return;
  }
  // 有的静态站不提供空的点文件。它的内容已知，仍需和清单逐字节核对。
  const response = file.size === 0 ? new Response('') : await download(url);
  await cache.put(url, await verified(response, file, onBytes));
}

async function complete(cache) {
  const keys = new Set((await cache.keys()).map(request => request.url));
  return [...resources].every(url => keys.has(url));
}
async function install(repairing = false) {
  await report('saving', 0);
  try {
    const sources = (await caches.keys().catch(() => [])).filter(name => name.startsWith(prefix)).reverse();
    const cache = await caches.open(cacheName);
    // 先核对当前脚本，再逐个装模型，避免多份大文件同时占用内存。
    const script = await download(workerURL);
    const text = await script.clone().text();
    const template = text.replace(VERSION, '0'.repeat(43));
    if (!text.includes(VERSION) || await digest(new TextEncoder().encode(template)) !== VERSION)
      throw Error('页面正在更新');
    const total = FILES.reduce((sum, file) => sum + file.size, 0);
    let saved = 0;
    for (const file of FILES) {
      const update = bytes => report('saving', Math.min(99, Math.floor(100 * (saved + bytes) / total)));
      await store(cache, file, sources, update);
      await update(file.size);
      saved += file.size;
    }
    await cache.put(workerURL, script);
    if (!await complete(cache)) throw Error('离线文件不全');
    stored = true;
    progress = null;
  } catch (error) {
    if (!repairing) await caches.delete(cacheName).catch(() => {});
    await report('error', 0);
    throw error; // 拒绝这次安装，上一版仍然有效。
  }
}
// 不跳过等待期。旧页面全部关闭后才启用新版，在此之前不删除旧缓存。
self.addEventListener('install', event => event.waitUntil(install()));
self.addEventListener('activate', event => event.waitUntil((async () => {
  try {
    for (const key of await caches.keys()) {
      if (key.startsWith(prefix) && key !== cacheName) await caches.delete(key);
    }
    await self.clients.claim();
  } catch { /* 清理和接管不影响已校验的缓存。 */ }
  await report('ready', 100);
})()));

// 服务线程随时可能被系统回收，重新唤醒后不能只凭内存断言已存好。
self.addEventListener('message', event => {
  if (event.data?.type !== 'status' || !isPage(event.source)) return;
  event.waitUntil((async () => {
    let status = progress;
    const {installing, waiting, active} = self.registration;
    if (!status && (installing || (waiting && !active) || active?.state === 'activating')) {
      status = message('saving', stored ? 99 : 0);
    } else if (status?.state !== 'saving') {
      const ok = await caches.open(cacheName).then(complete).catch(() => false);
      if (!ok && active?.state === 'activated' && !installing && !waiting) {
        // 系统可能单独回收缓存。重新联网打开时补存同版，失败也不删掉剩余文件。
        repair ??= install(true).then(() => report('ready', 100)).catch(() => {})
          .finally(() => { repair = null; });
        await repair;
        status = progress;
      } else status = ok ? message('ready', 100) : message('error', 0);
    }
    event.source.postMessage(status);
  })());
});

async function serve(event, url) {
  const {request, clientId} = event;
  if (clientId && request.mode !== 'navigate') {
    const client = await self.clients.get(clientId).catch(() => null);
    if (client && new URL(client.url).searchParams.has('src')) return fetch(request, {cache:'no-store'});
  }
  const cached = await caches.match(url, {cacheName, ignoreVary:true}).catch(() => null);
  return cached || fetch(request);
}
self.addEventListener('fetch', event => {
  const {request} = event;
  if (request.method !== 'GET' || !request.url.startsWith(scope)) return;
  const url = new URL(request.url);
  if (url.searchParams.has('src') || url.pathname.startsWith(new URL('testclips/', scope).pathname) ||
      url.pathname === new URL('plan.json', scope).pathname) {
    event.respondWith(fetch(request, {cache:'no-store'}));
    return;
  }
  url.search = url.hash = '';
  const key = url.href === scope ? indexURL : url.href;
  if (resources.has(key)) event.respondWith(serve(event, key));
});
