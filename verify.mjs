/**
 * dsh-image-preview self-check (零外部依赖).
 *
 * 校验四层契约：
 *   1) bundle 自注册契约（__ModuleLoader__.load、零 React 依赖、无失效 inject）
 *   2) Manifest 与 dsh 0.2.x–0.9.x 兼容性校验（engines.dsh、cordis.patch.yml）
 *   3) DOM 观察增强行为与清理契约：
 *        - 精准识别官方 ImageLightbox（不依赖 CSS module hash，不误伤其他 dialog）
 *        - 不改动 stage 自身子节点数量（工具条挂载到 backdrop）
 *        - 滚轮与双指捏合灵敏度温和、限幅防暴冲、wheeling 状态自动恢复
 *        - 左键放大拖拽平移、不拦截右键（保留原生右键菜单）、缩回自动归零
 *        - 双击切换 200%/100%、旋转角度连续累加不回绕、复位走最短路径
 *        - 快捷键 (+/-/0/,/.) 生效，不拦截 Escape/Tab，忽略组合键与输入/菜单焦点
 *        - Lightbox 卸载与插件 dispose 时彻底清理监听器、DOM 和 <style>
 *   4) 根目录 index.json（DSH 插件市场索引 format 1）契约校验
 */
import assert from "node:assert";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8"));
const patchYml = readFileSync(path.join(root, "cordis.patch.yml"), "utf8");

// ── 极简 DOM + MutationObserver 测试桩 ─────────────────────────────────────
function createDomHarness() {
  const windowListeners = new Map();
  const observers = new Set();

  function makeEvent(type, init = {}) {
    const ev = {
      type,
      defaultPrevented: false,
      propagationStopped: false,
      cancelable: true,
      ...init,
      preventDefault() { this.defaultPrevented = true; },
      stopPropagation() { this.propagationStopped = true; },
      stopImmediatePropagation() { this.propagationStopped = true; },
    };
    return ev;
  }

  class FakeElement {
    constructor(tagName, ns = null) {
      this.nodeType = 1;
      this.tagName = ns ? tagName : tagName.toUpperCase();
      this.namespaceURI = ns;
      this.attributes = new Map();
      this.style = {};
      this.dataset = {};
      this.children = [];
      this.parentNode = null;
      this.listeners = new Map();
      this.textContent = "";
      this.disabled = false;
      this.type = "";
      this.title = "";
      this.src = "";
      this.alt = "";
      this.isContentEditable = false;
      this.capturedPointerIds = [];
      this.dataset = new Proxy(
        {},
        {
          set: (target, prop, value) => {
            target[prop] = String(value);
            const attrName = "data-" + String(prop).replace(/[A-Z]/g, (m) => "-" + m.toLowerCase());
            this.attributes.set(attrName, String(value));
            return true;
          },
          get: (target, prop) => target[prop],
        },
      );
    }
    get isConnected() {
      let cur = this;
      while (cur) {
        if (cur === doc.documentElement) return true;
        cur = cur.parentNode;
      }
      return false;
    }
    get className() { return this.attributes.get("class") ?? ""; }
    set className(v) { this.attributes.set("class", String(v)); }
    setAttribute(name, value) {
      const str = String(value);
      this.attributes.set(name, str);
      if (name === "type") this.type = str;
      if (name === "title") this.title = str;
      if (name === "src") {
        const changed = this.src !== str;
        this.src = str;
        if (changed) notifyObservers({ type: "attributes", target: this, attributeName: "src" });
      }
    }
    getAttribute(name) {
      return this.attributes.has(name) ? this.attributes.get(name) : null;
    }
    removeAttribute(name) {
      this.attributes.delete(name);
    }
    appendChild(child) {
      if (child.parentNode) child.parentNode.removeChild(child);
      child.parentNode = this;
      this.children.push(child);
      notifyObservers({
        type: "childList",
        target: this,
        addedNodes: [child],
        removedNodes: [],
      });
      return child;
    }
    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx === -1) return child;
      this.children.splice(idx, 1);
      child.parentNode = null;
      notifyObservers({
        type: "childList",
        target: this,
        addedNodes: [],
        removedNodes: [child],
      });
      return child;
    }
    remove() {
      if (this.parentNode) this.parentNode.removeChild(this);
    }
    addEventListener(type, fn) {
      let set = this.listeners.get(type);
      if (!set) { set = new Set(); this.listeners.set(type, set); }
      set.add(fn);
    }
    removeEventListener(type, fn) {
      this.listeners.get(type)?.delete(fn);
    }
    dispatchEvent(typeOrEvent, init) {
      const ev = typeof typeOrEvent === "string" ? makeEvent(typeOrEvent, init) : typeOrEvent;
      if (!ev.target) ev.target = this;
      let cur = this;
      while (cur) {
        ev.currentTarget = cur;
        for (const fn of [...(cur.listeners.get(ev.type) ?? [])]) fn(ev);
        if (ev.propagationStopped) break;
        cur = cur.parentNode;
      }
      return ev;
    }
    setPointerCapture(id) { this.capturedPointerIds.push(id); }
    releasePointerCapture(id) { this.capturedPointerIds = this.capturedPointerIds.filter((x) => x !== id); }
    matches(selector) {
      const parts = selector.split(",").map((s) => s.trim()).filter(Boolean);
      for (const sel of parts) {
        if (sel.startsWith("[") && sel.endsWith("]")) {
          const inner = sel.slice(1, -1);
          const eq = inner.indexOf("=");
          if (eq === -1) {
            if (this.getAttribute(inner) !== null) return true;
          } else {
            const k = inner.slice(0, eq).trim();
            const v = inner.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
            if (this.getAttribute(k) === v) return true;
          }
        } else if (sel.startsWith(".")) {
          const cls = sel.slice(1);
          if (this.className.split(/\s+/).includes(cls)) return true;
        } else {
          const m = sel.match(/^([a-zA-Z0-9_-]+)\[([^\]=]+)="([^"]*)"\]$/);
          if (m && this.tagName.toLowerCase() === m[1].toLowerCase() && this.getAttribute(m[2]) === m[3]) {
            return true;
          }
          if (this.tagName.toLowerCase() === sel.toLowerCase()) return true;
        }
      }
      return false;
    }
    closest(selector) {
      let cur = this;
      while (cur && cur.nodeType === 1) {
        if (cur.matches(selector)) return cur;
        cur = cur.parentNode;
      }
      return null;
    }
    querySelectorAll(selector) {
      const out = [];
      const visit = (node) => {
        for (const c of node.children) {
          if (c.matches(selector)) out.push(c);
          visit(c);
        }
      };
      visit(this);
      return out;
    }
    querySelector(selector) {
      return this.querySelectorAll(selector)[0] ?? null;
    }
  }

  class FakeMutationObserver {
    constructor(cb) {
      this.cb = cb;
      this.target = null;
      this.options = null;
    }
    observe(target, options = {}) {
      this.target = target;
      this.options = options;
      observers.add(this);
    }
    disconnect() {
      observers.delete(this);
      this.target = null;
    }
  }

  function notifyObservers(record) {
    for (const obs of [...observers]) {
      if (obs.target !== record.target) continue;
      if (record.type === "childList" && obs.options?.childList) obs.cb([record]);
      if (record.type === "attributes" && obs.options?.attributes) {
        const filter = obs.options.attributeFilter;
        if (!filter || filter.includes(record.attributeName)) obs.cb([record]);
      }
    }
  }

  const doc = {
    documentElement: new FakeElement("html"),
    head: new FakeElement("head"),
    body: new FakeElement("body"),
    activeElement: null,
    createElement: (tag) => new FakeElement(tag),
    createElementNS: (ns, tag) => new FakeElement(tag, ns),
    querySelector: (sel) => doc.documentElement.querySelector(sel),
    querySelectorAll: (sel) => doc.documentElement.querySelectorAll(sel),
  };
  doc.documentElement.lang = "zh-CN";
  doc.documentElement.appendChild(doc.head);
  doc.documentElement.appendChild(doc.body);

  const win = {
    addEventListener(type, fn) {
      let set = windowListeners.get(type);
      if (!set) { set = new Set(); windowListeners.set(type, set); }
      set.add(fn);
    },
    removeEventListener(type, fn) {
      windowListeners.get(type)?.delete(fn);
    },
    dispatchEvent(type, init = {}) {
      const ev = makeEvent(type, { target: doc.body, ...init });
      for (const fn of [...(windowListeners.get(type) ?? [])]) fn(ev);
      return ev;
    },
    listenerCount(type) {
      return windowListeners.get(type)?.size ?? 0;
    },
  };

  return { doc, win, MutationObserver: FakeMutationObserver, makeEvent };
}

function parseTransform(str) {
  const m = (str || "").match(/translate\(([^p]+)px,\s*([^p]+)px\)\s*scale\(([^)]+)\)\s*rotate\(([^d]+)deg\)/);
  if (!m) return { x: 0, y: 0, scale: 1, rotate: 0 };
  return { x: Number(m[1]), y: Number(m[2]), scale: Number(m[3]), rotate: Number(m[4]) };
}

function buildOfficialLightbox(doc, src = "blob:test-image-1") {
  const backdrop = doc.createElement("div");
  backdrop.className = "DnuTXq_backdrop";
  backdrop.setAttribute("role", "dialog");
  backdrop.setAttribute("aria-modal", "true");
  backdrop.setAttribute("aria-label", "Image preview");

  const stage = doc.createElement("div");
  stage.className = "DnuTXq_stage";

  const mask = doc.createElement("div");
  mask.className = "DnuTXq_mask";
  mask.setAttribute("aria-hidden", "true");

  const img = doc.createElement("img");
  img.className = "DnuTXq_image";
  img.setAttribute("src", src);
  img.alt = "demo.png";

  const close = doc.createElement("button");
  close.setAttribute("type", "button");
  close.className = "DnuTXq_close";
  close.setAttribute("aria-label", "Close");

  stage.appendChild(mask);
  stage.appendChild(img);
  stage.appendChild(close);
  backdrop.appendChild(stage);
  return { backdrop, stage, mask, img, close };
}

// ── 1) bundle 自注册契约 ─────────────────────────────────────────────────
let loadedSpec;
globalThis.window = { __ModuleLoader__: { load: (s) => { loadedSpec = s; } } };
globalThis.document = undefined;
await import(pathToFileURL(path.join(root, "lib/client.js")).href);

assert.ok(loadedSpec, "lib/client.js 必须调用 window.__ModuleLoader__.load({ id, factory })");
assert.equal(loadedSpec.id, "dsh-image-preview", "id 必须等于 bundle 名");
assert.equal(typeof loadedSpec.factory, "function", "factory 必须是函数");

const plugin = loadedSpec.factory((id) => {
  throw new Error(`新版客户端插件不应 require 外部模块，实际尝试 require: ${id}`);
});
assert.equal(typeof plugin.apply, "function", "factory 必须返回 apply()");
assert.deepEqual(plugin.inject, [], "inject 应为空数组，避免强依赖已变更或未启用的服务");
console.log("✅ 1/5 自注册契约通过 (零 React / 零外部依赖)");

// ── 2) Manifest 与 dsh 0.2.x–0.9.x 兼容校验 ─────────────────────────────
assert.equal(pkg.name, "dsh-image-preview");
assert.equal(pkg.engines?.dsh, ">=0.2.0-0 <1.0.0-0", "engines.dsh 必须覆盖 dsh 0.2.x–0.9.x");
assert.ok(!pkg.peerDependencies?.react, "peerDependencies 不应再声明 react");
assert.ok(patchYml.includes("name: 'dsh-image-preview'"), "cordis.patch.yml 必须指向 dsh-image-preview");
console.log(`✅ 2/5 Manifest 校验通过 (name=${pkg.name}, version=${pkg.version}, engines.dsh="${pkg.engines.dsh}")`);

// ── 3) DOM 精准识别、防误伤与交互测试 ───────────────────────────────────
const harness = createDomHarness();
globalThis.document = harness.doc;
globalThis.MutationObserver = harness.MutationObserver;
Object.assign(globalThis.window, harness.win);

const cleanups = [];
// 严格复刻 Cordis 4.2 Context Proxy：未注入的服务属性访问即抛 "cannot get property ... without inject"
const strictCtx = new Proxy(
  {
    effect(fn) {
      const dispose = fn();
      if (typeof dispose === "function") cleanups.push(dispose);
    },
  },
  {
    get(target, prop, receiver) {
      if (prop in target) return Reflect.get(target, prop, receiver);
      throw new Error(`cannot get property "${String(prop)}" without inject`);
    },
  },
);
const applyReturn = plugin.apply(strictCtx);
assert.equal(applyReturn, undefined, "有 ctx.effect 时 apply() 不应重复返回 teardown");
assert.equal(cleanups.length, 1, "主 ctx.effect 应只注册一次 teardown");

const styleEl = harness.doc.querySelector('style[data-plugin-css="dsh-image-preview"]');
assert.ok(styleEl, "应注入插件样式");
assert.ok(
  styleEl.textContent.includes('[data-dip-image="true"][data-dip-zoomable="true"]{cursor:grab;-webkit-user-drag:none}'),
  "-webkit-user-drag:none 必须只挂在放大态，100% 保留原生拖拽导出",
);
assert.ok(
  !styleEl.textContent.includes('[data-dip-image="true"]{transform-origin:center center;will-change:transform;transition:transform .12s ease-out;user-select:none;-webkit-user-drag:none}'),
  "100% 态不能有 -webkit-user-drag:none",
);

// 3a. 非 Lightbox 的 modal 不应被增强
const fakeModal = harness.doc.createElement("div");
fakeModal.setAttribute("role", "dialog");
fakeModal.setAttribute("aria-modal", "true");
const modalInner = harness.doc.createElement("div");
modalInner.appendChild(harness.doc.createElement("p"));
fakeModal.appendChild(modalInner);
harness.doc.body.appendChild(fakeModal);
assert.equal(fakeModal.getAttribute("data-dip-enhanced"), null, "非 Lightbox 对话框绝不能被增强");
assert.equal(fakeModal.querySelector(".dip-toolbar"), null);

const shortcutModal = buildOfficialLightbox(harness.doc).backdrop;
shortcutModal.setAttribute("data-shortcut-modal", "settings");
harness.doc.body.appendChild(shortcutModal);
assert.equal(shortcutModal.getAttribute("data-dip-enhanced"), null, "带 data-shortcut-modal 的弹窗绝不能被增强");

// 3b. 挂载官方 ImageLightbox
const lb = buildOfficialLightbox(harness.doc);
harness.doc.body.appendChild(lb.backdrop);

assert.equal(lb.backdrop.getAttribute("data-dip-enhanced"), "true", "应识别并增强官方 ImageLightbox");
assert.equal(lb.stage.children.length, 3, "绝不能修改 stage 的 3 个原生子节点");
const toolbar = lb.backdrop.querySelector('[data-dip-toolbar="true"]');
assert.ok(toolbar, "应在 backdrop 内挂载悬浮工具条");
const zoomLabel = toolbar.querySelector('[data-dip-action="zoom-reset"]');
const zoomOutBtn = toolbar.querySelector('[data-dip-action="zoom-out"]');
const zoomInBtn = toolbar.querySelector('[data-dip-action="zoom-in"]');
const rotLeftBtn = toolbar.querySelector('[data-dip-action="rotate-left"]');
const rotRightBtn = toolbar.querySelector('[data-dip-action="rotate-right"]');
assert.equal(zoomLabel.textContent, "100%");

// 工具条 mousedown 不冒泡，避免触发 mask/backdrop 关闭
const tbMouseDown = toolbar.dispatchEvent("mousedown");
assert.equal(tbMouseDown.propagationStopped, true, "工具条 mousedown 必须阻止冒泡");

// 3c. 滚轮与触控板灵敏度测试
const w1 = lb.backdrop.dispatchEvent("wheel", { deltaY: -100, deltaMode: 0 });
assert.equal(w1.defaultPrevented, true);
const t1 = parseTransform(lb.img.style.transform);
assert.ok(t1.scale > 1.1 && t1.scale < 1.15, `普通滚轮 -100 应温和放大，实际=${t1.scale}`);
assert.equal(lb.img.getAttribute("data-dip-wheeling"), "true", "滚轮期间应标记 data-dip-wheeling");

await new Promise((r) => setTimeout(r, 190));
assert.equal(lb.img.getAttribute("data-dip-wheeling"), null, "滚轮停止后应清除 data-dip-wheeling");

// 超大惯性滚轮应被限幅，不会一次直接冲满
zoomLabel.dispatchEvent("click");
assert.equal(zoomLabel.textContent, "100%");
lb.backdrop.dispatchEvent("wheel", { deltaY: -5000, deltaMode: 0 });
const tClamped = parseTransform(lb.img.style.transform);
assert.ok(tClamped.scale > 1.1 && tClamped.scale < 1.15, `超大滚轮 deltaY 应被限幅，实际=${tClamped.scale}`);

// 双指捏合（ctrlKey: true）
zoomLabel.dispatchEvent("click");
lb.backdrop.dispatchEvent("wheel", { deltaY: -20, deltaMode: 0, ctrlKey: true });
const tPinch = parseTransform(lb.img.style.transform);
assert.ok(tPinch.scale > 1.08 && tPinch.scale < 1.13, `触控板捏合 -20 应细腻放大，实际=${tPinch.scale}`);

// deltaMode = 1（行模式）
zoomLabel.dispatchEvent("click");
lb.backdrop.dispatchEvent("wheel", { deltaY: -3, deltaMode: 1 });
const tLine = parseTransform(lb.img.style.transform);
assert.ok(tLine.scale > 1.04 && tLine.scale < 1.08, `行模式 deltaY=-3 应正常归一化，实际=${tLine.scale}`);

// 右键菜单弹出时不应拦截其内滚轮
const fakeMenu = harness.doc.createElement("div");
fakeMenu.setAttribute("role", "menu");
lb.backdrop.appendChild(fakeMenu);
const wMenu = fakeMenu.dispatchEvent("wheel", { deltaY: 40, deltaMode: 0 });
assert.equal(wMenu.defaultPrevented, false, "菜单内的滚轮事件不能被拦截");
fakeMenu.remove();

// 3d. 缩放边界 & 按钮禁用状态
for (let i = 0; i < 30; i += 1) zoomInBtn.dispatchEvent("click");
assert.equal(parseTransform(lb.img.style.transform).scale, 8);
assert.equal(zoomLabel.textContent, "800%");
assert.equal(zoomInBtn.disabled, true);

for (let i = 0; i < 30; i += 1) zoomOutBtn.dispatchEvent("click");
assert.equal(parseTransform(lb.img.style.transform).scale, 0.25);
assert.equal(zoomLabel.textContent, "25%");
assert.equal(zoomOutBtn.disabled, true);
zoomLabel.dispatchEvent("click");

// 3e. 平移、右键保护、原生拖拽与缩回归零
// 未放大时左键拖拽不触发平移，且 dragstart 不被阻止
const drag100 = lb.img.dispatchEvent("dragstart");
assert.equal(drag100.defaultPrevented, false, "100% 时 dragstart 必须放行原生拖拽导出");
lb.img.dispatchEvent("pointerdown", { button: 0, clientX: 100, clientY: 100, pointerId: 1 });
harness.win.dispatchEvent("pointermove", { clientX: 140, clientY: 160, pointerId: 1 });
harness.win.dispatchEvent("pointerup", { pointerId: 1 });
assert.equal(lb.img.style.transform, "", "100% 时左键拖拽不应该产生平移（保留官方拖拽导出）");
assert.deepEqual(lb.img.capturedPointerIds, []);

// 放大后左键拖拽平移
zoomInBtn.dispatchEvent("click");
assert.equal(lb.img.getAttribute("data-dip-zoomable"), "true");
const dragZoomed = lb.img.dispatchEvent("dragstart");
assert.equal(dragZoomed.defaultPrevented, true, "放大后 dragstart 应被阻止，避免劫持平移");

// 右键绝不能被拦截（保留官方复制/下载/另存为菜单）
const rightDown = lb.img.dispatchEvent("pointerdown", { button: 2, clientX: 100, clientY: 100, pointerId: 2 });
assert.equal(rightDown.defaultPrevented, false, "右键 pointerdown 不能 preventDefault");
assert.equal(rightDown.propagationStopped, false, "右键 pointerdown 不能 stopPropagation");

const leftDown = lb.img.dispatchEvent("pointerdown", { button: 0, clientX: 100, clientY: 100, pointerId: 3 });
assert.equal(leftDown.defaultPrevented, true);
assert.equal(lb.img.getAttribute("data-dip-dragging"), "true");
assert.deepEqual(lb.img.capturedPointerIds, [3]);
// 另一只手指/pointerId 不应干扰当前拖拽
harness.win.dispatchEvent("pointermove", { clientX: 999, clientY: 999, pointerId: 99 });
assert.equal(parseTransform(lb.img.style.transform).x, 0);
harness.win.dispatchEvent("pointermove", { clientX: 145, clientY: 80, pointerId: 3 });
harness.win.dispatchEvent("pointerup", { pointerId: 3 });
assert.equal(lb.img.getAttribute("data-dip-dragging"), null);
assert.deepEqual(lb.img.capturedPointerIds, []);
const tPan = parseTransform(lb.img.style.transform);
assert.equal(tPan.x, 45);
assert.equal(tPan.y, -20);

// 拖拽途中按 0 复位或缩回 100% 必须释放 PointerCapture
lb.img.dispatchEvent("pointerdown", { button: 0, clientX: 10, clientY: 10, pointerId: 4 });
assert.deepEqual(lb.img.capturedPointerIds, [4]);
zoomOutBtn.dispatchEvent("click");
assert.equal(lb.img.style.transform, "", "缩回 100% 时应归零平移并还原 transform");
assert.deepEqual(lb.img.capturedPointerIds, [], "缩回 100% 中断拖拽时必须释放 PointerCapture");

// 3f. 双击切换 200% / 复位，连续旋转 4 次到 360° 与最短路径复位
lb.img.dispatchEvent("dblclick", { button: 0 });
assert.equal(parseTransform(lb.img.style.transform).scale, 2);
lb.img.dispatchEvent("dblclick", { button: 0 });
assert.equal(lb.img.style.transform, "");

rotRightBtn.dispatchEvent("click");
rotRightBtn.dispatchEvent("click");
rotRightBtn.dispatchEvent("click");
assert.equal(parseTransform(lb.img.style.transform).rotate, 270);
rotRightBtn.dispatchEvent("click");
assert.equal(parseTransform(lb.img.style.transform).rotate, 360, "第 4 次顺时针旋转应累加到 360°，不反向扫回 0°");

// 270° 时复位应停在 360°（最短路径 +90°），而不是倒扫 -270° 回到 0°
rotLeftBtn.dispatchEvent("click"); // 回到 270°
zoomLabel.dispatchEvent("click");
assert.equal(parseTransform(lb.img.style.transform).rotate, 360, "270° 复位应过渡到 360°");

// 3g. 快捷键与 Escape/Tab 放行
const kPlus = harness.win.dispatchEvent("keydown", { key: "+" });
assert.equal(kPlus.defaultPrevented, true);
assert.equal(parseTransform(lb.img.style.transform).scale, 1.2);

const kComma = harness.win.dispatchEvent("keydown", { key: "," });
assert.equal(kComma.defaultPrevented, true);
assert.equal(parseTransform(lb.img.style.transform).rotate, 270);

const kEsc = harness.win.dispatchEvent("keydown", { key: "Escape" });
assert.equal(kEsc.defaultPrevented, false, "Escape 不能被插件拦截");
const kTab = harness.win.dispatchEvent("keydown", { key: "Tab" });
assert.equal(kTab.defaultPrevented, false, "Tab 不能被插件拦截");

const kCtrlPlus = harness.win.dispatchEvent("keydown", { key: "+", ctrlKey: true });
assert.equal(kCtrlPlus.defaultPrevented, false, "带 Ctrl/Cmd 组合键应忽略");

// 焦点在输入框或菜单内时应忽略快捷键
const fakeInput = harness.doc.createElement("input");
harness.doc.activeElement = fakeInput;
const kInputPlus = harness.win.dispatchEvent("keydown", { key: "+", target: fakeInput });
assert.equal(kInputPlus.defaultPrevented, false, "输入框焦点时不能拦截快捷键");
harness.doc.activeElement = null;

// src 变更自动复位
lb.img.setAttribute("src", "blob:test-image-2");
assert.equal(parseTransform(lb.img.style.transform).scale, 1, "src 改变时应复位视图");

console.log("✅ 3/5 Lightbox DOM 增强、柔和灵敏度与交互契约通过");

// ── 4) 生命周期卸载与彻底清理校验 ────────────────────────────────────────
lb.backdrop.remove();
assert.equal(harness.win.listenerCount("keydown"), 0, "Lightbox 关闭移除后必须解绑 window keydown");
assert.equal(harness.win.listenerCount("pointermove"), 0, "Lightbox 关闭移除后必须解绑 window pointermove");
assert.equal(lb.backdrop.querySelector('[data-dip-toolbar="true"]'), null, "移除后应清理工具条");
assert.equal(lb.img.getAttribute("data-dip-image"), null, "移除后应还原 img 属性");

// 再次打开并由插件直接 dispose()，验证全局清理与拖拽捕获释放
const lb2 = buildOfficialLightbox(harness.doc, "blob:test-image-3");
harness.doc.body.appendChild(lb2.backdrop);
assert.ok(lb2.backdrop.querySelector('[data-dip-toolbar="true"]'));
lb2.backdrop.querySelector('[data-dip-action="zoom-in"]').dispatchEvent("click");
lb2.img.dispatchEvent("pointerdown", { button: 0, clientX: 20, clientY: 20, pointerId: 5 });
assert.deepEqual(lb2.img.capturedPointerIds, [5]);
for (const fn of cleanups.reverse()) fn();
assert.deepEqual(lb2.img.capturedPointerIds, [], "插件 dispose 时必须释放未结束的 PointerCapture");
assert.equal(harness.win.listenerCount("keydown"), 0, "插件 dispose 后必须解绑所有全局监听");
assert.equal(lb2.backdrop.querySelector('[data-dip-toolbar="true"]'), null, "插件 dispose 后应移除注入的工具条");
assert.equal(harness.doc.querySelector('style[data-plugin-css="dsh-image-preview"]'), null, "插件 dispose 后应移除注入样式");

// documentElement.lang 切英文时，无需 locale 服务即可自动使用英文文案
harness.doc.documentElement.lang = "en";
const enCleanups = [];
const enTeardown = plugin.apply({
  effect(fn) {
    const d = fn();
    if (typeof d === "function") enCleanups.push(d);
  },
});
assert.equal(enTeardown, undefined);
const lb3 = buildOfficialLightbox(harness.doc, "blob:test-image-4");
harness.doc.body.appendChild(lb3.backdrop);
assert.equal(lb3.backdrop.querySelector('[data-dip-toolbar="true"]').getAttribute("aria-label"), "Image tools");
for (const fn of enCleanups.reverse()) fn();
console.log("✅ 4/5 生命周期清理契约通过");

// ── 5) 纯 GitHub 插件索引 index.json (format 1) 契约校验 ───────────────
const marketIndex = JSON.parse(readFileSync(path.join(root, "index.json"), "utf8"));
const SEMVER_EXACT = /^(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)\.(?:0|[1-9]\d*)(?:-(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*)?(?:\+[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*)?$/;
const FULL_COMMIT_SHA = /^[0-9a-f]{40}$/;

assert.equal(marketIndex.format, 1, "index.json format 必须为 1");
assert.ok(
  typeof marketIndex.title === "string"
    ? marketIndex.title.trim() !== ""
    : typeof marketIndex.title?.en === "string" && marketIndex.title.en.trim() !== "",
  "index.json title 必须为非空字符串或包含 en 字段",
);
assert.ok(Array.isArray(marketIndex.plugins), "index.json plugins 必须是数组");

const indexEntry = marketIndex.plugins.find((item) => item.name === pkg.name);
assert.ok(indexEntry, `index.json 必须包含插件条目 ${pkg.name}`);

const repoUrl = new URL(indexEntry.repository?.url);
assert.equal(repoUrl.protocol, "https:", "repository.url 必须使用 https:");
assert.equal(repoUrl.username, "", "repository.url 不能包含凭据");
assert.equal(repoUrl.password, "", "repository.url 不能包含凭据");
assert.equal(repoUrl.search, "", "repository.url 不能包含 query");
assert.equal(repoUrl.hash, "", "repository.url 不能包含 fragment");

if (indexEntry.metadata?.category !== undefined) {
  assert.ok(
    marketIndex.metadata?.categories && Object.hasOwn(marketIndex.metadata.categories, indexEntry.metadata.category),
    `metadata.category "${indexEntry.metadata.category}" 必须在顶层 metadata.categories 中声明`,
  );
}

assert.ok(Array.isArray(indexEntry.versions) && indexEntry.versions.length > 0, "versions 必须为非空数组");
const seenVersions = new Set();
for (const ver of indexEntry.versions) {
  assert.match(ver.version, SEMVER_EXACT, `非法 SemVer 版本: ${ver.version}`);
  assert.ok(!seenVersions.has(ver.version), `重复版本: ${ver.version}`);
  seenVersions.add(ver.version);
  assert.ok(
    Number.isInteger(ver.publishTimestamp) && ver.publishTimestamp >= 0 && ver.publishTimestamp < 1e11,
    `非法 publishTimestamp: ${ver.publishTimestamp}`,
  );
  assert.equal(ver.source?.type, "git", "source.type 必须为 git");
  const srcUrl = new URL(ver.source?.url);
  assert.equal(srcUrl.protocol, "https:", "source.url 必须使用 https:");
  assert.equal(srcUrl.href, ver.source.url, "source.url 必须为规范 URL");
  assert.equal(srcUrl.username, "", "source.url 不能包含凭据");
  assert.equal(srcUrl.password, "", "source.url 不能包含凭据");
  assert.equal(srcUrl.search, "", "source.url 不能包含 query");
  assert.equal(srcUrl.hash, "", "source.url 不能包含 fragment");
  assert.ok(!/\.(?:tgz|tar\.gz)$/i.test(srcUrl.pathname), "source.url 不能指向 tarball");
  assert.match(ver.source?.commit, FULL_COMMIT_SHA, `source.commit 必须是 40 位小写 SHA: ${ver.source?.commit}`);
  if (ver.engines?.dsh !== undefined) {
    assert.ok(
      typeof ver.engines.dsh === "string" && ver.engines.dsh.trim() !== "" && !ver.engines.dsh.startsWith("workspace:"),
      `非法 engines.dsh: ${ver.engines.dsh}`,
    );
  }
}
console.log(`✅ 5/5 插件索引契约通过 (format=1, versions=${indexEntry.versions.map((v) => v.version).join(", ")})`);
