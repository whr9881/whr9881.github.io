/* ==========================================================
   页面跳转动画（背景左右滑动）
   - 入场：纯 CSS（style.css 里页面内容淡入），无需脚本
   - 出场：拦截站内链接，插入两层全屏背景层：
           旧背景向一侧滑出，目标页背景从另一侧滑入，
           滑完后跳转；新页面加载后的背景与滑入终点一致，无缝衔接
   - 方向：按顶部目录的横向顺序判断，目标栏目在当前栏目右侧 -> 向左滑
           目标栏目在当前栏目左侧 -> 向右滑
           同一栏目内进入子页（武器详情 / 兵工省份页）-> 向左滑，返回 -> 向右滑
           无法判断时左右交替
   - 同背景不滑动：目标页与当前页背景图相同 -> 不做任何滑动动画，直接跳转
   - 背景图不写死任何文件名：实时读取 style.css 里 body / body.page-xxx
     的真实规则；目标页的类名优先从目标页面 HTML 里读。
     图片没解码完就只滑出旧背景，绝不猜图；读不到规则时同样走滑出效果。
   ========================================================== */
(function () {
  var SLIDE_MS = 460;                       // 背景滑动时长（需与脚本内跳转延时一致）
  var SAFETY_MS = 2500;                     // 兜底：万一跳转没发生，恢复页面显示

  // 仅在读不到目标页面 HTML 时兜底（类名是结构性的，不涉及背景图名）
  var CLASS_BY_PREFIX = [
    ['rifle',   'page-rifles'],
    ['smg',     'page-smg'],
    ['carbine', 'page-carbine'],
    ['lmg',     'page-lmg'],
    ['hmg',     'page-hmg'],
    ['pistol',  'page-pistol'],
    ['mauser',  'page-mauser'],
    ['map',     'page-map']
  ];

  var reduce = window.matchMedia &&
               window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  var bgRuleCache = {};   // 类名 -> { value, url }；每个类只做一次样式计算
  var decodeCache = {};   // 背景图地址 -> Promise，同一张图只解码一次

  /* ---------- 读取某一 body 类名对应的真实背景（带缓存） ---------- */
  /* 不遍历 cssRules（file:// 下浏览器禁止读取样式规则），
     而是临时把当前 body 的类名换成目标类名，直接问浏览器要计算后的背景样式：
     规则、图片路径、层叠顺序都与目标页完全一致，CSS 改了背景图也会自动跟着变。
     结果按类名缓存（7 个分类 + 默认共 8 个），点击时不再触发样式计算。 */
  function readBg(className) {
    var key = className || '';
    if (key in bgRuleCache) return bgRuleCache[key];

    var body = document.body;
    if (!body) return null;

    var prevClass = body.className;
    var prevInline = body.style.backgroundImage;

    // 只保留非 page-* 的类，再挂上目标页的 page-* 类（没有就留空 -> 默认 body 规则）
    var rest = prevClass.split(/\s+/).filter(function (c) { return c && !/^page-/.test(c); });
    if (className) rest.push(className);
    body.className = rest.join(' ');
    body.style.backgroundImage = '';

    var value = window.getComputedStyle(body).backgroundImage;

    body.className = prevClass;
    body.style.backgroundImage = prevInline;

    var url = (value && value !== 'none') ? urlOf(value) : '';
    var result = url ? { value: value, url: url } : null;
    bgRuleCache[key] = result;
    return result;
  }

  var pageBgValue = null;
  function getPageBg() {
    if (pageBgValue === null) pageBgValue = window.getComputedStyle(document.body).backgroundImage;
    return pageBgValue;
  }

  /* ---------- 目标页面的 body 类名 ---------- */
  var classCache = {};

  function classFor(a) {
    if (classCache[a.href]) return classCache[a.href];
    if (isProvincePath(a.pathname)) return Promise.resolve(null);

    var name = a.pathname.split('/').pop().toLowerCase();
    var fallback = '';
    for (var i = 0; i < CLASS_BY_PREFIX.length; i++) {
      if (name.indexOf(CLASS_BY_PREFIX[i][0]) === 0) { fallback = CLASS_BY_PREFIX[i][1]; break; }
    }

    var p;
    if (window.fetch && window.location.protocol !== 'file:') {
      p = fetch(a.href)
        .then(function (r) { return r.text(); })
        .then(function (html) {
          var doc = new DOMParser().parseFromString(html, 'text/html');
          var cls = (doc.body && doc.body.className) || '';
          var hit = cls.split(/\s+/).filter(function (c) { return /^page-/.test(c); })[0];
          return hit || '';                      // 没有 page-* 类就用默认 body 背景
        })
        .catch(function () { return fallback; });
    } else {
      p = Promise.resolve(fallback);
    }

    classCache[a.href] = p;
    return p;
  }

  /* ---------- 背景地址工具 ---------- */
  function urlOf(value) {
    if (!value) return '';
    var m = /url\(\s*['"]?([^'")]+)['"]?\s*\)/i.exec(value);
    return m ? m[1] : '';
  }

  function sameUrl(x, y) {
    if (!x || !y) return false;
    try { return decodeURI(x) === decodeURI(y); } catch (err) { return x === y; }
  }

  // 同步兜底：仅凭文件名前缀推断目标页 body 类名（与 classFor 的兜底同一规则），
  // 用于点击当下立即判断“是否同背景”以及目标背景未预载完时也能跟进滑入
  function syncBg(a) {
    if (!a) return null;
    if (isProvincePath(a.pathname)) return '';   // 省份页无背景图（纯白）
    var name = a.pathname.split('/').pop().toLowerCase();
    var cls = '';
    for (var i = 0; i < CLASS_BY_PREFIX.length; i++) {
      if (name.indexOf(CLASS_BY_PREFIX[i][0]) === 0) { cls = CLASS_BY_PREFIX[i][1]; break; }
    }
    var bg = readBg(cls);
    return bg ? bg.value : null;
  }

  /* ---------- 预加载并解码目标背景，点击时才能顺畅滑入 ---------- */
  var bgCache = {};

  function prepare(a) {
    if (bgCache[a.href]) return;
    // 兵工省份页是白底无背景图的页面，不预载、也不猜默认背景
    if (isProvincePath(a.pathname)) return;
    var entry = bgCache[a.href] = { ready: false, value: '' };

    classFor(a).then(function (cls) {
      if (cls === null) { delete bgCache[a.href]; return; }
      var bg = readBg(cls);
      if (!bg) { delete bgCache[a.href]; return; }   // 读不到规则就不猜图

      entry.value = bg.value;
      if (!decodeCache[bg.url]) {
        decodeCache[bg.url] = new Promise(function (resolve, reject) {
          var img = new Image();
          img.src = bg.url;
          if (img.decode) img.decode().then(resolve, reject);
          else { img.onload = resolve; img.onerror = reject; }
        });
      }
      decodeCache[bg.url].then(
        function () { entry.ready = true; },
        function () { delete bgCache[a.href]; }
      );
    });
  }

  /* ---------- 背景滑动 ---------- */
  var layers = [];

  function makeLayer(bgValue, bgColor) {
    var el = document.createElement('div');
    el.className = 'page-bg-layer';
    el.setAttribute('aria-hidden', 'true');
    if (bgValue) el.style.backgroundImage = bgValue;
    if (bgColor) el.style.backgroundColor = bgColor;
    return el;
  }

  function cleanupLayers() {
    for (var i = 0; i < layers.length; i++) {
      if (layers[i].parentNode) layers[i].parentNode.removeChild(layers[i]);
    }
    layers = [];
  }

  function slideTo(entry, targetBg) {
    var body = document.body;
    var dir = directionFor(entry && entry.link);

    // 三层都插到 body 最前面（z-index:0，位于正文之下、目录之下）：
    // 纯色底垫（不透出 body 的旧背景，也不改动 body 自身样式，避免整屏重绘）
    // + 旧背景层 + 目标背景层
    var link = entry && entry.link;
    var tgtProvince = false;
    if (link) {
      try { tgtProvince = isProvincePath(new URL(link.href, window.location.href).pathname); } catch (err) { }
    }
    var pageBgColor = '';
    try { pageBgColor = window.getComputedStyle(body).backgroundColor; } catch (err) { }

    var baseLayer = makeLayer(null, pageBgColor);
    var oldLayer = makeLayer(getPageBg(), pageBgColor);
    // 目标为兵工省份页时是白底无图，用白层承接，避免滑入错误的默认背景图
    var newLayer = targetBg ? makeLayer(targetBg) : (tgtProvince ? makeLayer(null, '#fff') : null);

    var anchor = body.firstChild;
    body.insertBefore(baseLayer, anchor);
    body.insertBefore(oldLayer, anchor);
    if (newLayer) body.insertBefore(newLayer, anchor);
    layers.push(baseLayer, oldLayer);
    if (newLayer) layers.push(newLayer);

    var easing = 'cubic-bezier(0.65, 0, 0.35, 1)';
    var outX = dir === 'left' ? '-100%' : '100%';
    var inX = dir === 'left' ? '100%' : '-100%';

    if (oldLayer.animate) {
      oldLayer.animate(
        [{ transform: 'translate3d(0,0,0)' }, { transform: 'translate3d(' + outX + ',0,0)' }],
        { duration: SLIDE_MS, easing: easing, fill: 'both' }
      );
      if (newLayer) {
        newLayer.animate(
          [{ transform: 'translate3d(' + inX + ',0,0)' }, { transform: 'translate3d(0,0,0)' }],
          { duration: SLIDE_MS, easing: easing, fill: 'both' }
        );
      }
    } else {
      // 老浏览器兜底：直接定到终点（导航随即发生）
      oldLayer.style.transform = 'translate3d(' + outX + ',0,0)';
      if (newLayer) newLayer.style.transform = 'translate3d(0,0,0)';
    }
  }

  /* ---------- 滑动方向 ---------- */
  var lastDir = 'right';

  // 兵工省份专题页：根目录下不在顶部目录里的 .html（均为 body.page-shandong 白底无背景图）
  function isProvincePath(pathname) {
    var lower = String(pathname || '').toLowerCase();
    if (/\/weapons\//.test(lower)) return false;
    var base = lower.split('/').pop();
    if (!/\.html?$/.test(base)) return false;
    return navIndexOf(base) < 0;
  }

  // 目录链接在页面中的栏位序号（按 DOM 顺序：首页 0、步枪 1 … 地图 8）
  function navIndexOf(file) {
    var links = document.querySelectorAll('.toc-menu a[href]');
    for (var i = 0; i < links.length; i++) {
      var p;
      try { p = new URL(links[i].href, window.location.href).pathname.toLowerCase(); } catch (err) { continue; }
      if (p.split('/').pop() === file) return i;
    }
    return -1;
  }

  /* 页面在目录轴上的位置：
     pos   = 所属栏目在顶部目录里的序号（武器详情按文件名前缀归入对应栏目；
             兵工省份页归入「地图」一栏）
     level = 1 目录页本身，2 详情页 / 省份子页
     这样无论从哪个页面出发，点导航里更右的栏目都向左滑、更左的向右滑，
     同栏目进入子页向左、返回向右。 */
  function spotOf(pathname) {
    var lower = String(pathname || '').toLowerCase();
    var base = lower.split('/').pop();
    var navPos = navIndexOf(base);
    if (navPos >= 0) return { pos: navPos, level: 1 };

    var isWeapon = /\/weapons\//.test(lower);
    if (isWeapon) {
      for (var i = 0; i < CLASS_BY_PREFIX.length; i++) {
        if (base.indexOf(CLASS_BY_PREFIX[i][0] + '-') === 0) {
          var col = CLASS_BY_PREFIX[i][1].replace(/^page-/, '') + '.html';
          var p = navIndexOf(col);
          if (p >= 0) return { pos: p, level: 2 };
        }
      }
      return null;
    }

    // 根目录下不在目录里的页面都是兵工省份专题页，归属「地图」栏目之下
    var mapPos = navIndexOf('map.html');
    return mapPos >= 0 ? { pos: mapPos, level: 2 } : null;
  }

  function directionFor(a) {
    if (!a) return lastDir;

    var target;
    try { target = new URL(a.href, window.location.href); } catch (err) { return lastDir; }

    var cur = spotOf(window.location.pathname);
    var tgt = spotOf(target.pathname);
    if (cur && tgt) {
      if (tgt.pos > cur.pos) return 'left';     // 点当前栏目右侧的栏目：向左滑
      if (tgt.pos < cur.pos) return 'right';    // 点当前栏目左侧的栏目：向右滑
      if (tgt.level > cur.level) return 'left'; // 同栏目进入子页：向左滑
      if (tgt.level < cur.level) return 'right';// 同栏目返回上层：向右滑
    }

    // 无法判断时左右交替
    lastDir = lastDir === 'left' ? 'right' : 'left';
    return lastDir;
  }

  // 从浏览器后退缓存（bfcache）恢复时，清掉离场状态与残留背景层
  window.addEventListener('pageshow', function () {
    document.body.classList.remove('is-leaving');
    cleanupLayers();
  });

  // 悬停 / 按下 / 聚焦链接时提前准备目标背景
  function onIntent(e) {
    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (a) prepare(a);
  }
  document.addEventListener('mouseover', onIntent);
  document.addEventListener('pointerdown', onIntent);
  document.addEventListener('touchstart', onIntent, { passive: true });
  document.addEventListener('focusin', onIntent);

  // 页面空闲后预加载站内链接的背景（触屏没有悬停，点击时也能直接滑入）
  function preloadLinks() {
    var links = document.querySelectorAll('a[href]');
    for (var i = 0; i < links.length; i++) {
      var href = links[i].getAttribute('href');
      if (!href || href.charAt(0) === '#') continue;
      if (links[i].target && links[i].target !== '_self') continue;
      try {
        if (new URL(links[i].href, window.location.href).origin !== window.location.origin) continue;
      } catch (err) { continue; }
      prepare(links[i]);
    }
  }
  // 页面就绪后尽快在空闲时预载/解码站内链接的背景（触屏没有悬停，点击时也能直接滑入）。
  // 比原来的 load + 2500ms 更早开始，避免刚打开页面就点链接时目标背景尚未解码而卡首帧。
  function schedulePreload() {
    if (window.requestIdleCallback) window.requestIdleCallback(preloadLinks, { timeout: 600 });
    else window.setTimeout(preloadLinks, 400);
  }
  if (document.readyState === 'complete') schedulePreload();
  else window.addEventListener('load', schedulePreload);

  // 系统开启“减少动态效果”时直接跳转，不拦截
  if (reduce) return;

  var leaving = false;

  document.addEventListener('click', function (e) {
    if (e.defaultPrevented || e.button !== 0) return;
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;

    var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
    if (!a) return;
    if (a.hasAttribute('download')) return;
    if (a.target && a.target !== '_self') return;

    var href = a.getAttribute('href');
    if (!href || href.charAt(0) === '#') return;                 // 锚点链接
    if (/^(mailto:|tel:|javascript:)/i.test(href)) return;

    var url;
    try { url = new URL(a.href, window.location.href); } catch (err) { return; }
    if (url.origin !== window.location.origin) return;           // 站外链接
    // 同一页面（只有锚点不同）交给浏览器自己处理
    if (url.pathname === window.location.pathname && url.search === window.location.search) return;

    if (leaving) return;
    leaving = true;

    e.preventDefault();

    var entry = bgCache[a.href];
    if (!entry) entry = { ready: false, value: '', link: a };
    entry.link = a;

    // 目标背景：优先用已预载解码的结果，否则用同步兜底（结果已按类缓存）
    var targetBg = (entry.ready && entry.value) ? entry.value : syncBg(a);

    // 同背景：不做滑动动画，直接跳转
    if (sameUrl(urlOf(getPageBg()), urlOf(targetBg))) {
      window.location.href = a.href;
      return;
    }

    slideTo(entry, targetBg);
    document.body.classList.add('is-leaving');

    var dest = a.href;
    // 留一帧余量，确保最后几帧动画画完再开始跳转，避免末帧被导航打断
    window.setTimeout(function () {
      window.location.href = dest;
    }, SLIDE_MS + 24);

    window.setTimeout(function () {
      document.body.classList.remove('is-leaving');
      cleanupLayers();
      leaving = false;
    }, SAFETY_MS);
  });
})();
