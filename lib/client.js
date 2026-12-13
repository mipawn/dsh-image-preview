/**
 * dsh-image-preview 客户端插件（浏览器端）。
 *
 * 以 window.__ModuleLoader__.load({ id, factory }) 自注册，id 等于 bundle 名
 * "@alger-ai/dsh-image-preview"。factory 返回 { apply, inject: [] }。
 *
 * 设计（dsh 0.2.x / 0.3.x 无侵入增强）：
 * - 不再接管 read_image / message.images / user.images 等任何 slot，也不拦截
 *   Markdown 图片或 present 卡片点击，完整保留 dsh 原生缩略图、右键菜单
 *   （复制/下载/另存为/应用打开）、拖拽导出以及侧栏图片预览。
 * - 只通过 MutationObserver 观测 document.body 挂载的官方 ImageLightbox
 *   （backdrop[role="dialog"][aria-modal="true"] > stage > [mask, img, close]），
 *   在不改动 stage 子结构的前提下，向 backdrop 注入悬浮工具条，并为官方 <img>
 *   叠加平滑缩放、放大后左键拖拽平移、旋转、双击缩放与快捷键。
 */
window.__ModuleLoader__.load({
  id: "@alger-ai/dsh-image-preview",
  factory: () => {
    const CSS_TAG = "@alger-ai/dsh-image-preview";
    const LOCALE_NS = "dsh-image-preview";
    const SVG_NS = "http://www.w3.org/2000/svg";

    // 缩放、滚轮灵敏度与旋转参数（比旧版更柔和可控，避免触控板/高速滚轮暴冲）
    const ZOOM_MIN = 0.25;
    const ZOOM_MAX = 8;
    const ZOOM_STEP = 1.2;
    const DOUBLE_CLICK_ZOOM = 2;
    const WHEEL_LINE_HEIGHT = 16;
    const WHEEL_PAGE_HEIGHT = 240;
    const WHEEL_MAX_DELTA = 100;
    const WHEEL_ZOOM_SENSITIVITY = 0.0012;
    const PINCH_ZOOM_SENSITIVITY = 0.005;
    const WHEEL_IDLE_MS = 150;

    const LABELS_ZH = {
      toolbar: "图片工具栏",
      zoomOut: "缩小 (-)",
      zoomIn: "放大 (+)",
      zoomReset: "重置视图 (0)",
      rotateLeft: "逆时针旋转 90° (,)",
      rotateRight: "顺时针旋转 90° (.)",
    };
    const LABELS_EN = {
      toolbar: "Image tools",
      zoomOut: "Zoom out (-)",
      zoomIn: "Zoom in (+)",
      zoomReset: "Reset view (0)",
      rotateLeft: "Rotate left (,)",
      rotateRight: "Rotate right (.)",
    };
    const LABEL_KEYS = Object.keys(LABELS_EN);

    const CSS = `
[data-dip-stage="true"]{overflow:hidden}
[data-dip-image="true"]{transform-origin:center center;will-change:transform;transition:transform .12s ease-out;user-select:none}
[data-dip-image="true"][data-dip-zoomable="true"]{cursor:grab;-webkit-user-drag:none}
[data-dip-image="true"][data-dip-dragging="true"]{cursor:grabbing;transition:none}
[data-dip-image="true"][data-dip-wheeling="true"]{transition:none}
.dip-toolbar{z-index:2;border:1px solid var(--dsw-alias-border-l2-darkmode-thin,#2a3242);background:var(--dsw-specific-input-major,#171d29);box-shadow:var(--dsw-elevation-prominent,0 12px 40px rgba(0,0,0,.35));border-radius:999px;align-items:center;gap:2px;padding:4px 6px;display:flex;position:fixed;top:calc(var(--dsh-frame-chrome-top,0px) + 20px);left:50%;transform:translateX(-50%)}
.dip-tool{border:none;background:transparent;color:var(--dsw-alias-label-primary,#e7ecf5);cursor:pointer;width:32px;height:32px;border-radius:999px;place-items:center;display:grid;flex:none}
.dip-tool:hover:not(:disabled){background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.10))}
.dip-tool:disabled{opacity:.35;cursor:default}
.dip-tool:focus-visible,.dip-zoom:focus-visible{outline:var(--dsw-focus-ring-width,2px) solid var(--dsw-focus-ring-color,var(--dsw-alias-state-business-primary,#4d82ff));outline-offset:2px}
.dip-zoom{border:none;background:transparent;color:var(--dsw-alias-label-secondary,#b9c3d4);cursor:pointer;font-size:12px;line-height:18px;min-width:48px;height:28px;padding:0 6px;border-radius:999px;text-align:center;user-select:none;font-variant-numeric:tabular-nums;font-family:inherit}
.dip-zoom:hover{color:var(--dsw-alias-label-primary,#e7ecf5);background:var(--dsw-alias-interactive-bg-hover,rgba(128,128,128,.10))}
.dip-toolbar-sep{background:var(--dsw-alias-border-l2-darkmode-thin,#2a3242);width:1px;height:18px;margin:0 4px;flex:none}
`;

    function fallbackLabels() {
      const lang = typeof document !== "undefined" ? (document.documentElement?.lang || "") : "";
      return lang.toLowerCase().startsWith("zh") ? LABELS_ZH : LABELS_EN;
    }

    function injectStyles() {
      if (typeof document === "undefined" || !document.head) return () => {};
      const existing = document.querySelector(`style[data-plugin-css="${CSS_TAG}"]`);
      if (existing !== null) return () => {};
      const tag = document.createElement("style");
      tag.dataset.plugin = CSS_TAG;
      tag.dataset.pluginCss = CSS_TAG;
      tag.textContent = CSS;
      document.head.appendChild(tag);
      return () => {
        if (typeof tag.remove === "function") tag.remove();
        else if (tag.parentNode) tag.parentNode.removeChild(tag);
      };
    }

    /** 将不同 deltaMode 的滚轮事件归一化为限幅后的像素位移，并计算连续指数缩放倍率。 */
    function wheelZoomFactor(e) {
      const rawY = typeof e?.deltaY === "number" && Number.isFinite(e.deltaY) ? e.deltaY : 0;
      if (rawY === 0) return 1;
      const unit = e.deltaMode === 1 ? WHEEL_LINE_HEIGHT : e.deltaMode === 2 ? WHEEL_PAGE_HEIGHT : 1;
      const clamped = Math.max(-WHEEL_MAX_DELTA, Math.min(WHEEL_MAX_DELTA, rawY * unit));
      const sensitivity = e.ctrlKey === true ? PINCH_ZOOM_SENSITIVITY : WHEEL_ZOOM_SENSITIVITY;
      return Math.exp(-clamped * sensitivity);
    }

    /** 把角度归一到 (-180, 180]，使复位旋转沿最短路径过渡。 */
    function nearestEquivalent(deg) {
      const wrapped = ((deg % 360) + 360) % 360;
      return wrapped > 180 ? wrapped - 360 : wrapped;
    }

    function elementChildren(node) {
      const out = [];
      const list = node?.children ?? node?.childNodes ?? [];
      for (let i = 0; i < list.length; i += 1) {
        const child = list[i];
        if (child && child.nodeType === 1) out.push(child);
      }
      return out;
    }

    function tagOf(el) {
      return typeof el?.tagName === "string" ? el.tagName.toLowerCase() : "";
    }

    /**
     * 精准识别 dsh 官方 ImageLightbox（dsh-client-ui-primitives）：
     *   div[role="dialog"][aria-modal="true"] (无 data-shortcut-modal)
     *     └─ div (stage)
     *          ├─ div[aria-hidden="true"] (mask)
     *          ├─ img (image)
     *          └─ button[type="button"] (closeButton)
     * 不依赖 CSS module hash 或本地化文案。
     */
    function matchOfficialLightbox(node) {
      if (!node || node.nodeType !== 1) return null;
      if (typeof node.getAttribute !== "function") return null;
      if (node.getAttribute("role") !== "dialog") return null;
      if (node.getAttribute("aria-modal") !== "true") return null;
      if (node.getAttribute("data-shortcut-modal") !== null) return null;

      const topChildren = elementChildren(node).filter(
        (el) => el.getAttribute("data-dip-toolbar") !== "true",
      );
      if (topChildren.length !== 1) return null;

      const stage = topChildren[0];
      if (tagOf(stage) !== "div") return null;

      const stageChildren = elementChildren(stage);
      if (stageChildren.length !== 3) return null;

      let mask = null;
      let image = null;
      let closeButton = null;
      for (const child of stageChildren) {
        const tag = tagOf(child);
        if (tag === "div" && child.getAttribute("aria-hidden") === "true" && mask === null) {
          mask = child;
        } else if (tag === "img" && image === null) {
          image = child;
        } else if (tag === "button" && (child.getAttribute("type") === "button" || child.type === "button") && closeButton === null) {
          closeButton = child;
        } else {
          return null;
        }
      }
      if (mask === null || image === null || closeButton === null) return null;
      return { backdrop: node, stage, mask, image, closeButton };
    }

    function isEditableTarget(el) {
      if (!el || el.nodeType !== 1) return false;
      const tag = tagOf(el);
      if (tag === "input" || tag === "textarea" || tag === "select") return true;
      return el.isContentEditable === true || el.getAttribute?.("contenteditable") === "true";
    }

    function insideMenu(el) {
      return typeof el?.closest === "function" && el.closest('[data-menu-popup], [role="menu"]') !== null;
    }

    function makeIcon(paths) {
      const svg = document.createElementNS(SVG_NS, "svg");
      svg.setAttribute("width", "16");
      svg.setAttribute("height", "16");
      svg.setAttribute("viewBox", "0 0 16 16");
      svg.setAttribute("fill", "none");
      svg.setAttribute("aria-hidden", "true");
      for (const attrs of paths) {
        const p = document.createElementNS(SVG_NS, "path");
        for (const [k, v] of Object.entries(attrs)) p.setAttribute(k, v);
        svg.appendChild(p);
      }
      return svg;
    }

    function setAttr(el, name, enabled) {
      if (enabled) el.setAttribute(name, "true");
      else el.removeAttribute(name);
    }

    function attachLightbox(parts, getLabels) {
      const { backdrop, stage, image } = parts;
      const labels = getLabels();

      let zoom = 1;
      let rotation = 0;
      let offset = { x: 0, y: 0 };
      let dragging = false;
      let wheeling = false;
      let dragOrigin = null;
      let wheelTimer = null;
      let cleaned = false;

      // 记录进入前状态，清理时精确还原
      const prevTransform = image.style.transform || "";
      backdrop.setAttribute("data-dip-enhanced", "true");
      stage.setAttribute("data-dip-stage", "true");
      image.setAttribute("data-dip-image", "true");

      const toolbar = document.createElement("div");
      toolbar.className = "dip-toolbar";
      toolbar.setAttribute("data-dip-toolbar", "true");
      toolbar.setAttribute("role", "toolbar");
      toolbar.setAttribute("aria-label", labels.toolbar);

      const makeButton = (action, label, iconPaths) => {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "dip-tool";
        btn.setAttribute("data-dip-action", action);
        btn.title = label;
        btn.setAttribute("aria-label", label);
        btn.appendChild(makeIcon(iconPaths));
        return btn;
      };

      const zoomOutBtn = makeButton("zoom-out", labels.zoomOut, [
        { d: "M4 8h8", stroke: "currentColor", "stroke-width": "1.6", "stroke-linecap": "round" },
      ]);
      const zoomValBtn = document.createElement("button");
      zoomValBtn.type = "button";
      zoomValBtn.className = "dip-zoom";
      zoomValBtn.setAttribute("data-dip-action", "zoom-reset");
      zoomValBtn.title = labels.zoomReset;
      zoomValBtn.setAttribute("aria-label", labels.zoomReset);

      const zoomInBtn = makeButton("zoom-in", labels.zoomIn, [
        { d: "M8 4v8M4 8h8", stroke: "currentColor", "stroke-width": "1.6", "stroke-linecap": "round" },
      ]);
      const sep = document.createElement("span");
      sep.className = "dip-toolbar-sep";
      sep.setAttribute("aria-hidden", "true");

      const rotateLeftBtn = makeButton("rotate-left", labels.rotateLeft, [
        { d: "M3.2 6.5h3.6V2.9M3.5 6.2a5 5 0 1 1-.6 4.2", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round", "stroke-linejoin": "round" },
      ]);
      const rotateRightBtn = makeButton("rotate-right", labels.rotateRight, [
        { d: "M12.8 6.5H9.2V2.9M12.5 6.2a5 5 0 1 0 .6 4.2", stroke: "currentColor", "stroke-width": "1.5", "stroke-linecap": "round", "stroke-linejoin": "round" },
      ]);

      toolbar.appendChild(zoomOutBtn);
      toolbar.appendChild(zoomValBtn);
      toolbar.appendChild(zoomInBtn);
      toolbar.appendChild(sep);
      toolbar.appendChild(rotateLeftBtn);
      toolbar.appendChild(rotateRightBtn);
      backdrop.appendChild(toolbar);

      function syncView() {
        if (cleaned) return;
        const isUnmodified = zoom === 1 && rotation === 0 && offset.x === 0 && offset.y === 0;
        image.style.transform = isUnmodified
          ? prevTransform
          : `translate(${offset.x}px, ${offset.y}px) scale(${zoom}) rotate(${rotation}deg)`;
        setAttr(image, "data-dip-zoomable", zoom > 1);
        setAttr(image, "data-dip-dragging", dragging);
        setAttr(image, "data-dip-wheeling", wheeling);
        zoomValBtn.textContent = `${Math.round(zoom * 100)}%`;
        zoomOutBtn.disabled = zoom <= ZOOM_MIN;
        zoomInBtn.disabled = zoom >= ZOOM_MAX;
      }

      function releaseDragCapture() {
        if (dragOrigin === null) return;
        const { pointerId } = dragOrigin;
        dragOrigin = null;
        dragging = false;
        if (typeof image.releasePointerCapture === "function" && pointerId !== undefined) {
          try { image.releasePointerCapture(pointerId); } catch {}
        }
      }

      function setZoom(nextZoom) {
        const clamped = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, nextZoom));
        if (clamped === zoom) return;
        zoom = clamped;
        if (zoom <= 1) {
          offset = { x: 0, y: 0 };
          releaseDragCapture();
        }
        syncView();
      }

      function zoomBy(factor) {
        setZoom(zoom * factor);
      }

      function rotateBy(deg) {
        rotation += deg;
        syncView();
      }

      function resetView() {
        zoom = 1;
        rotation = rotation - nearestEquivalent(rotation);
        offset = { x: 0, y: 0 };
        releaseDragCapture();
        syncView();
      }

      // 工具条点击 / 按下不冒泡到 mask/backdrop
      const onToolbarMouseDown = (e) => { e.stopPropagation(); };
      const onZoomOutClick = () => zoomBy(1 / ZOOM_STEP);
      const onZoomInClick = () => zoomBy(ZOOM_STEP);
      const onResetClick = () => resetView();
      const onRotateLeftClick = () => rotateBy(-90);
      const onRotateRightClick = () => rotateBy(90);

      toolbar.addEventListener("mousedown", onToolbarMouseDown);
      zoomOutBtn.addEventListener("click", onZoomOutClick);
      zoomInBtn.addEventListener("click", onZoomInClick);
      zoomValBtn.addEventListener("click", onResetClick);
      rotateLeftBtn.addEventListener("click", onRotateLeftClick);
      rotateRightBtn.addEventListener("click", onRotateRightClick);

      // 滚轮缩放（挂载到 backdrop，覆盖图片和空白遮罩；右键菜单打开时放行菜单滚动）
      const onWheel = (e) => {
        if (insideMenu(e.target)) return;
        if (typeof document.querySelector === "function" && document.querySelector('[data-menu-popup], [role="menu"]') !== null) return;
        e.preventDefault();
        const factor = wheelZoomFactor(e);
        if (factor === 1) return;
        zoomBy(factor);
        if (!wheeling) {
          wheeling = true;
          syncView();
        }
        if (wheelTimer !== null) clearTimeout(wheelTimer);
        wheelTimer = setTimeout(() => {
          wheelTimer = null;
          wheeling = false;
          syncView();
        }, WHEEL_IDLE_MS);
      };
      backdrop.addEventListener("wheel", onWheel, { passive: false });

      // 放大后左键拖拽平移；右键不拦截以保留官方右键菜单，未放大时保留原生拖拽导出
      const onPointerDown = (e) => {
        if (zoom <= 1 || e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        dragOrigin = { x: e.clientX - offset.x, y: e.clientY - offset.y, pointerId: e.pointerId };
        dragging = true;
        if (typeof image.setPointerCapture === "function" && e.pointerId !== undefined) {
          try { image.setPointerCapture(e.pointerId); } catch {}
        }
        syncView();
      };
      const onPointerMove = (e) => {
        if (dragOrigin === null) return;
        if (dragOrigin.pointerId !== undefined && e.pointerId !== undefined && e.pointerId !== dragOrigin.pointerId) return;
        offset = { x: e.clientX - dragOrigin.x, y: e.clientY - dragOrigin.y };
        syncView();
      };
      const endDrag = (e) => {
        if (dragOrigin === null) return;
        if (dragOrigin.pointerId !== undefined && e?.pointerId !== undefined && e.pointerId !== dragOrigin.pointerId) return;
        releaseDragCapture();
        syncView();
      };
      const onDragStart = (e) => {
        if (zoom > 1) e.preventDefault();
      };
      const onDblClick = (e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        if (zoom !== 1 || nearestEquivalent(rotation) !== 0 || offset.x !== 0 || offset.y !== 0) {
          resetView();
        } else {
          setZoom(DOUBLE_CLICK_ZOOM);
        }
      };

      image.addEventListener("pointerdown", onPointerDown);
      image.addEventListener("dragstart", onDragStart);
      image.addEventListener("dblclick", onDblClick);
      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", endDrag);
      window.addEventListener("pointercancel", endDrag);

      // 快捷键（绝不拦截 Escape / Tab，留给官方 ImageLightbox 处理关闭与焦点环）
      const onKeyDown = (e) => {
        if (e.defaultPrevented || e.metaKey || e.ctrlKey || e.altKey) return;
        if (isEditableTarget(e.target) || isEditableTarget(document.activeElement)) return;
        if (insideMenu(e.target) || insideMenu(document.activeElement)) return;
        if (e.key === "+" || e.key === "=") {
          e.preventDefault();
          zoomBy(ZOOM_STEP);
        } else if (e.key === "-" || e.key === "_") {
          e.preventDefault();
          zoomBy(1 / ZOOM_STEP);
        } else if (e.key === "0") {
          e.preventDefault();
          resetView();
        } else if (e.key === ",") {
          e.preventDefault();
          rotateBy(-90);
        } else if (e.key === ".") {
          e.preventDefault();
          rotateBy(90);
        }
      };
      window.addEventListener("keydown", onKeyDown);

      // 若同一 Lightbox 内图片 src 发生变化，重置变换状态
      let srcObserver = null;
      if (typeof MutationObserver === "function") {
        srcObserver = new MutationObserver(() => {
          resetView();
        });
        srcObserver.observe(image, { attributes: true, attributeFilter: ["src"] });
      }

      syncView();

      return () => {
        if (cleaned) return;
        cleaned = true;
        releaseDragCapture();
        if (wheelTimer !== null) {
          clearTimeout(wheelTimer);
          wheelTimer = null;
        }
        if (srcObserver !== null) {
          srcObserver.disconnect();
          srcObserver = null;
        }
        toolbar.removeEventListener("mousedown", onToolbarMouseDown);
        zoomOutBtn.removeEventListener("click", onZoomOutClick);
        zoomInBtn.removeEventListener("click", onZoomInClick);
        zoomValBtn.removeEventListener("click", onResetClick);
        rotateLeftBtn.removeEventListener("click", onRotateLeftClick);
        rotateRightBtn.removeEventListener("click", onRotateRightClick);
        backdrop.removeEventListener("wheel", onWheel);
        image.removeEventListener("pointerdown", onPointerDown);
        image.removeEventListener("dragstart", onDragStart);
        image.removeEventListener("dblclick", onDblClick);
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", endDrag);
        window.removeEventListener("pointercancel", endDrag);
        window.removeEventListener("keydown", onKeyDown);

        if (typeof toolbar.remove === "function") toolbar.remove();
        else if (toolbar.parentNode) toolbar.parentNode.removeChild(toolbar);

        backdrop.removeAttribute("data-dip-enhanced");
        stage.removeAttribute("data-dip-stage");
        image.removeAttribute("data-dip-image");
        image.removeAttribute("data-dip-zoomable");
        image.removeAttribute("data-dip-dragging");
        image.removeAttribute("data-dip-wheeling");
        image.style.transform = prevTransform;
      };
    }

    function apply(ctx) {
      let getLabels = fallbackLabels;

      // 可选接入 dsh locale（若宿主尚未提供 locale 或 API 变化，自动回退到 fallbackLabels）
      const bindLocale = (targetCtx, locale) => {
        if (!locale || typeof locale.register !== "function" || typeof locale.bind !== "function") return undefined;
        const regDispose = locale.register(LOCALE_NS, { zh: LABELS_ZH, en: LABELS_EN });
        const t = locale.bind(LOCALE_NS);
        getLabels = () => {
          const out = {};
          for (const key of LABEL_KEYS) {
            const val = t(key);
            out[key] = typeof val === "string" && val !== "" && val !== key && val !== `${LOCALE_NS}.${key}`
              ? val
              : fallbackLabels()[key];
          }
          return out;
        };
        const cleanupLocale = () => {
          getLabels = fallbackLabels;
          if (typeof regDispose === "function") regDispose();
        };
        if (typeof targetCtx?.effect === "function") {
          targetCtx.effect(() => cleanupLocale, "dsh-image-preview: locale");
        }
        return cleanupLocale;
      };

      if (ctx?.locale !== undefined) {
        bindLocale(ctx, ctx.locale);
      } else if (typeof ctx?.inject === "function") {
        ctx.inject(["locale"], (child) => {
          if (child?.locale !== undefined) return bindLocale(child, child.locale);
          return undefined;
        });
      }

      const removeStyles = injectStyles();
      const active = new Map();

      const tryAttach = (node) => {
        if (active.has(node)) return;
        const parts = matchOfficialLightbox(node);
        if (parts === null) return;
        active.set(node, attachLightbox(parts, getLabels));
      };

      const detach = (node) => {
        const cleanup = active.get(node);
        if (cleanup === undefined) return;
        active.delete(node);
        cleanup();
      };

      const scanBody = () => {
        if (typeof document === "undefined" || !document.body) return;
        for (const node of Array.from(active.keys())) {
          if (!node.isConnected) detach(node);
        }
        for (const child of elementChildren(document.body)) {
          tryAttach(child);
        }
      };

      let observer = null;
      if (typeof document !== "undefined" && document.body && typeof MutationObserver === "function") {
        scanBody();
        observer = new MutationObserver((records) => {
          for (const record of records) {
            for (const removed of record.removedNodes ?? []) detach(removed);
            for (const added of record.addedNodes ?? []) tryAttach(added);
          }
          for (const node of Array.from(active.keys())) {
            if (!node.isConnected) detach(node);
          }
        });
        observer.observe(document.body, { childList: true });
      }

      const teardown = () => {
        if (observer !== null) {
          observer.disconnect();
          observer = null;
        }
        for (const node of Array.from(active.keys())) detach(node);
        removeStyles();
      };

      if (typeof ctx?.effect === "function") {
        ctx.effect(() => teardown, "dsh-image-preview: lightbox observer");
        return undefined;
      }
      return teardown;
    }

    return { apply, inject: [] };
  },
});
