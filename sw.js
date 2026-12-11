/* 可搜 Service Worker —— 离线优先
 * 策略：
 *   - 应用外壳（HTML / manifest / 图标 / 依赖库）：安装时预缓存
 *   - 页面导航：缓存优先，秒开；后台再连服务器检查更新（不阻塞打开）
 *   - 同源资源：缓存优先，后台更新
 *   - CDN 兜底资源：stale-while-revalidate（首次联网后即可离线）
 *   - 检测到新版本时给页面发消息，页面右下角提示“点此刷新”
 */
const VERSION = 'kesou-v1.2.6';
const CORE_CACHE = 'kesou-core-' + VERSION;
const RUNTIME_CACHE = 'kesou-runtime-' + VERSION;

const SHELL_URL = './可搜.html';
const SHELL_ABS = new URL(SHELL_URL, self.location.href).href;

const CORE_ASSETS = [
  './index.html',
  './可搜.html',
  './manifest.webmanifest',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon.png',
  './lib/pdf.min.js',
  './lib/pdf.worker.min.js',
  './lib/jszip.min.js',
  './lib/xlsx.full.min.js',
  './lib/mammoth.browser.min.js'
];

/* 常用中日韩 CMap（PDF 中文字体需要） */
const CMAPS = [
  'Adobe-GB1-UCS2', 'Adobe-CNS1-UCS2', 'Adobe-Japan1-UCS2', 'Adobe-Korea1-UCS2',
  'UniGB-UCS2-H', 'UniGB-UCS2-V', 'UniGB-UTF16-H', 'UniGB-UTF16-V', 'UniGB-UTF8-H', 'UniGB-UTF8-V',
  'UniCNS-UCS2-H', 'UniCNS-UCS2-V', 'UniCNS-UTF16-H', 'UniCNS-UTF16-V', 'UniCNS-UTF8-H', 'UniCNS-UTF8-V',
  'UniJIS-UCS2-H', 'UniJIS-UCS2-V', 'UniJIS-UTF16-H', 'UniJIS-UTF16-V', 'UniJIS-UTF8-H', 'UniJIS-UTF8-V',
  'UniKS-UCS2-H', 'UniKS-UCS2-V', 'UniKS-UTF16-H', 'UniKS-UTF16-V', 'UniKS-UTF8-H', 'UniKS-UTF8-V'
].map(name => './lib/cmaps/' + name + '.bcmap');

const STANDARD_FONTS = [
  'FoxitDingbats.pfb', 'FoxitFixed.pfb', 'FoxitFixedBold.pfb', 'FoxitFixedBoldItalic.pfb',
  'FoxitFixedItalic.pfb', 'FoxitSerif.pfb', 'FoxitSerifBold.pfb', 'FoxitSerifBoldItalic.pfb',
  'FoxitSerifItalic.pfb', 'FoxitSymbol.pfb', 'LiberationSans-Bold.ttf',
  'LiberationSans-BoldItalic.ttf', 'LiberationSans-Italic.ttf', 'LiberationSans-Regular.ttf'
].map(name => './lib/standard_fonts/' + name);

const PRECACHE = CORE_ASSETS.concat(CMAPS, STANDARD_FONTS);

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CORE_CACHE);
    // 逐个添加：个别文件缺失不影响整体安装
    await Promise.all(PRECACHE.map(url =>
      cache.add(new Request(url, { cache: 'reload' })).catch(() => {})
    ));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.map(key => {
      if (key !== CORE_CACHE && key !== RUNTIME_CACHE) return caches.delete(key);
    }));
    await self.clients.claim();
  })());
});

/* 内容指纹：用来判断“服务器上的页面”和“缓存里的页面”是否不同。
   不依赖手动改版本号，HTML 内容一变就能识别。 */
function quickHash(text){
  let h = 5381;
  for (let i = 0; i < text.length; i++) {
    h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  }
  return (h >>> 0).toString(36) + ':' + text.length;
}

async function notifyUpdate(version){
  try{
    const clients = await self.clients.matchAll({type: 'window', includeUncontrolled: true});
    clients.forEach(c => {
      try{ c.postMessage({type: 'kesou-shell-updated', version: version || ''}); }catch(e){}
    });
  }catch(e){}
}

/* 后台拉取最新页面并写入缓存。
   所有导航都以应用外壳为准（GitHub Pages 根地址也会落到同一个页面），
   所以这里统一检查 ./可搜.html：有变化就更新缓存并通知页面。
   返回网络响应（没有网络时返回 null），调用方可以选择是否等待。 */
async function refreshShell(cache){
  try{
    const res = await fetch(SHELL_ABS, {cache: 'no-cache', credentials: 'same-origin'});
    if(!res || !res.ok) return res || null;

    let newHash = '';
    let oldHash = '';
    try{ newHash = quickHash(await res.clone().text()); }catch(e){}
    const old = await cache.match(SHELL_URL, {ignoreSearch: true});
    if(old){
      try{ oldHash = quickHash(await old.clone().text()); }catch(e){}
    }

    let putOk = true;
    try{ await cache.put(SHELL_URL, res.clone()); }catch(e){ putOk = false; }

    // 只有“旧版本 → 新版本”且缓存写入成功才提示；首次安装不提示
    if(putOk && oldHash && newHash && newHash !== oldHash){
      notifyUpdate(newHash);
    }
    return res;
  }catch(e){
    return null;
  }
}

async function cacheFirst(request, cacheName) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response && (response.ok || response.type === 'opaque')) {
    cache.put(request, response.clone());
  }
  return response;
}

async function staleWhileRevalidate(request) {
  const cache = await caches.open(RUNTIME_CACHE);
  const cached = await cache.match(request);
  const network = fetch(request).then(response => {
    if (response && (response.ok || response.type === 'opaque')) {
      cache.put(request, response.clone());
    }
    return response;
  }).catch(() => null);
  return cached || (await network) || Response.error();
}

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;
  if (request.url.startsWith('chrome-extension://')) return;

  const url = new URL(request.url);

  if (request.mode === 'navigate') {
    const cachePromise = caches.open(CORE_CACHE);
    let networkPromise = null;
    const getNetwork = () => {
      if(!networkPromise){
        networkPromise = cachePromise.then(cache => refreshShell(cache));
      }
      return networkPromise;
    };

    // 页面从缓存秒开；同时后台连服务器检查更新，完全不阻塞打开
    event.waitUntil(getNetwork());

    event.respondWith((async () => {
      const cache = await cachePromise;
      // 1) 本次导航地址的缓存（忽略 ?query）
      let cached = await cache.match(request, {ignoreSearch: true});
      // 2) 兜底：任何同源导航都用应用外壳（例如访问目录根地址）
      if(!cached) cached = await cache.match(SHELL_URL, {ignoreSearch: true});
      if(cached) return cached;

      // 3) 首次访问（还没有缓存）才等网络
      const res = await getNetwork();
      if(res) return res;
      return (await cache.match(SHELL_URL, {ignoreSearch: true})) || Response.error();
    })());
    return;
  }

  if (url.origin === self.location.origin) {
    event.respondWith(cacheFirst(request, CORE_CACHE));
  } else {
    event.respondWith(staleWhileRevalidate(request));
  }
});

/* 页面可以主动要求检查更新（切回前台时用），同样在后台进行 */
self.addEventListener('message', event => {
  const data = event.data || {};
  if(data.type === 'kesou-check-update'){
    event.waitUntil((async () => {
      const cache = await caches.open(CORE_CACHE);
      await refreshShell(cache);
    })());
  }
});
