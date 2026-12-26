/* 素材管理独立页逻辑：自旧版 assets/app.js media 段迁出（原样），三源扫描/上传/回收机制见 docs/site.md 与 assets/media-fsa.js 头注释。
   主站 #media 与工作台「素材管理」tab 都 iframe 本页面，这里是素材页唯一属主。 */
(() => {
  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];

  const MEDIA_KIND_LABELS = { 全部: "全部", image: "图片", video: "视频", audio: "音频", text: "文本" };
  const MEDIA_SOURCES = [
    { id: "canvas", label: "画布" },
    { id: "story", label: "剧情导演台" },
    { id: "motion", label: "数字人视频" },
    { id: "workshop", label: "图片工坊" },
    { id: "voices", label: "音色库" },
  ];
  const FSA_SCANNERS = { story: "scanStory", motion: "scanMotion", workshop: "scanWorkshop", voices: "scanVoices" };
  const ROOT_DOMAINS = { workshop: "图片工坊", voices: "音色库" }; // 单层根（wroot:/vroot:），无项目概念

  const state = {
    mediaKind: "全部",
    mediaItems: [],
    mediaRoots: [],
    mediaLoaded: false,
    mediaLoading: false,
    mediaActive: null,
    mediaShown: [], // 当前源+类型过滤后的渲染数组（卡片按位置索引取 item）
    mediaSelected: new Set(), // 勾选删除的 item 引用集
    mediaSource: "canvas", // canvas=服务器根枚举；其余=授权目录 FSA 只读
    mediaFsa: {
      story: { items: [], loaded: false, loading: false, noAuth: [], errors: [] },
      motion: { items: [], loaded: false, loading: false, noAuth: [], errors: [] },
      workshop: { items: [], loaded: false, loading: false, noAuth: [], errors: [] },
      voices: { items: [], loaded: false, loading: false, noAuth: [], errors: [] },
    },
  };

  const MEDIA_FSA = () => window.__MS_MEDIA_FSA__ || null;

  let toastTimer = 0;
  function showToast(message) {
    const toast = $("#toast");
    const text = $("#toastText");
    if (!toast || !text) return;
    text.textContent = message;
    toast.classList.add("is-visible");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => toast.classList.remove("is-visible"), 2600);
  }

  function escapeHtml(value) {
    return String(value)
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  function currentMediaItems() {
    if (state.mediaSource === "canvas") return state.mediaItems;
    return state.mediaFsa[state.mediaSource].items;
  }

  function mediaSrc(item) {
    const encoded = String(item.path)
      .split("/")
      .map(encodeURIComponent)
      .join("/");
    return `/__media/${encoded}?root=${item.root}`;
  }

  function formatBytes(size) {
    if (!Number.isFinite(size)) return "";
    if (size < 1024) return `${size} B`;
    if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
    return `${(size / 1024 / 1024).toFixed(1)} MB`;
  }

  function formatDate(seconds) {
    const date = new Date(seconds * 1000);
    const pad = (n) => String(n).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
  }

  async function loadMedia() {
    if (state.mediaLoading) return;
    state.mediaLoading = true;
    const grid = $("#mediaGrid");
    if (grid) grid.innerHTML = `<div class="media-empty">正在扫描本地生成目录…</div>`;
    try {
      const response = await fetch("/__media_index/", { cache: "no-store" });
      const data = await response.json();
      if (!data.ok) throw new Error(data.error || "扫描失败");
      state.mediaItems = data.items || [];
      state.mediaRoots = data.roots || [];
      state.mediaLoaded = true;
      if (data.truncated) showToast("文件较多，仅显示前 4000 个");
    } catch (error) {
      state.mediaItems = [];
      state.mediaLoaded = false;
      if (grid) {
        grid.innerHTML = `<div class="media-empty">扫描失败：${escapeHtml(error.message)}。请确认本地服务（server.py）正在运行。</div>`;
      }
    } finally {
      state.mediaLoading = false;
      renderMediaFilter();
      renderMediaGrid();
    }
  }

  // FSA 源（剧情导演台/数字人视频）：只读扫描项目授权目录；首次进入才扫，重扫先 revoke 旧 blob URL。
  async function loadMediaFsa(source) {
    const fsa = MEDIA_FSA();
    const slot = state.mediaFsa[source];
    if (!fsa) {
      slot.loaded = true;
      slot.errors = ["目录授权模块未加载，请刷新页面"];
      renderMediaFilter();
      renderMediaGrid();
      return;
    }
    if (slot.loading) return;
    slot.loading = true;
    const grid = $("#mediaGrid");
    if (grid) grid.innerHTML = `<div class="media-empty">正在读取项目目录…</div>`;
    try {
      const result = await fsa[FSA_SCANNERS[source]]();
      slot.items = result.items;
      slot.noAuth = result.noAuth;
      slot.errors = result.errors;
      slot.loaded = true;
    } catch (error) {
      slot.items = [];
      slot.loaded = false;
      slot.errors = [(error && error.message) || String(error)];
    } finally {
      slot.loading = false;
      renderMediaFilter();
      renderMediaGrid();
    }
  }

  function renderMediaSources() {
    const bar = $("#mediaSources");
    if (!bar) return;
    const hasFsa = !!MEDIA_FSA();
    bar.innerHTML = MEDIA_SOURCES.map(
      (s) => {
        const disabled = s.id !== "canvas" && !hasFsa;
        return `
          <button class="filter-chip ${s.id === state.mediaSource ? "is-active" : ""}"
            type="button" data-media-source="${s.id}" ${disabled ? "disabled title=\"目录授权模块未加载\"" : ""}>${s.label}</button>
        `;
      },
    ).join("");
    // 三源都可上传（画布→uploads 根；项目源→选项目落「上传/」），按钮常驻。
  }

  // 上传按钮：画布源直接开文件框；项目源先弹项目选择（写句柄需用户手势，选完点「选择文件」再开框）；
  // 根域源（工坊/音色）无项目概念，直接开框落根「上传/」。
  async function onMediaUploadClick() {
    const input = $("#mediaUploadInput");
    if (state.mediaSource === "canvas") {
      if (input) input.accept = "image/*,video/*,audio/*,.json,.txt,.md"; // 画布源保留文本类
      input?.click();
      return;
    }
    if (input) input.accept = "image/*,video/*,audio/*"; // 项目源只收媒体（与列表口径一致）
    const fsa = MEDIA_FSA();
    if (!fsa) { showToast("目录授权模块未加载，请刷新页面"); return; }
    if (ROOT_DOMAINS[state.mediaSource]) {
      input?.click(); // 无项目概念：直接开框，落根「上传/」（未授权时 writeBinary 抛中文错并 toast）
      return;
    }
    const box = $("#mediaUploadPick");
    const select = $("#mediaUploadProject");
    const empty = $("#mediaPickEmpty");
    const choose = $("#mediaPickChoose");
    if (!box || !select) return;
    const projects = await fsa.listAuthedProjects();
    select.innerHTML = projects.map((p) => `<option value="${escapeHtml(p.token)}">${escapeHtml(p.name)}</option>`).join("");
    const has = projects.length > 0;
    if (empty) empty.hidden = has;
    select.style.display = has ? "" : "none";
    document.querySelector(".media-pick-field").style.display = has ? "" : "none";
    if (choose) choose.disabled = !has;
    box.classList.add("is-open");
    box.setAttribute("aria-hidden", "false");
    document.body.classList.add("is-locked");
  }

  function closeMediaPick() {
    const box = $("#mediaUploadPick");
    if (!box) return;
    box.classList.remove("is-open");
    box.setAttribute("aria-hidden", "true");
    if (!$("#mediaLightbox")?.classList.contains("is-open")) {
      document.body.classList.remove("is-locked");
    }
  }

  // 项目源上传：逐个 writeBinary 落「上传/」，成功就地并入当前源 items（不整源重扫）。
  // 根域源（工坊/音色）＝落根「上传/」，无项目选择。
  async function uploadMediaToFsa(files) {
    const fsa = MEDIA_FSA();
    const rootDomain = ROOT_DOMAINS[state.mediaSource];
    const sel = $("#mediaUploadProject");
    const token = rootDomain ? null : sel?.value;
    if (!fsa || (!rootDomain && !token)) return;
    const slot = state.mediaFsa[state.mediaSource];
    // 项目名直接取下拉选中项（同步，不再 await listAuthedProjects 走 IDB）
    const project = rootDomain ? ROOT_DOMAINS[state.mediaSource] : sel.options[sel.selectedIndex]?.textContent || "项目";
    let ok = 0;
    const failed = [];
    for (let index = 0; index < files.length; index += 1) {
      const file = files[index];
      setUploadBar(true, `上传中 ${index + 1}/${files.length}：${file.name}`, index / files.length);
      try {
        const info = rootDomain ? await fsa.uploadToRoot(rootDomain, file) : await fsa.uploadToProject(token, file);
        slot.items.push({
          source: "fsa", token: info.token, project, group: `${project} · 上传`,
          path: info.path, name: info.name, kind: fsa.kindOf(info.name), size: info.size, mtime: info.mtime,
        });
        ok += 1;
      } catch (error) {
        failed.push(`${file.name}（${(error && error.message) || error}）`);
      }
    }
    setUploadBar(false, "", 0);
    slot.loaded = true;
    renderMediaFilter();
    renderMediaGrid();
    if (ok) showToast(`已上传 ${ok} 个文件到《${project}》${failed.length ? `，${failed.length} 个失败` : ""}`);
    if (failed.length) console.warn("项目素材上传失败：", failed);
  }

  async function switchMediaSource(source) {
    if (source === state.mediaSource) return;
    state.mediaSource = source;
    state.mediaKind = "全部";
    clearMediaSelection();
    renderMediaSources();
    if (source !== "canvas") {
      const slot = state.mediaFsa[source];
      if (!slot.loaded && !slot.loading) await loadMediaFsa(source);
    }
    renderMediaFilter();
    renderMediaGrid();
  }

  function renderMediaFilter() {
    const bar = $("#mediaFilter");
    if (!bar) return;
    const items = currentMediaItems();
    const counts = { 全部: items.length };
    items.forEach((item) => {
      counts[item.kind] = (counts[item.kind] || 0) + 1;
    });
    bar.innerHTML = Object.keys(MEDIA_KIND_LABELS)
      .filter((kind) => kind === "全部" || counts[kind])
      .map(
        (kind) => `
          <button class="filter-chip ${kind === state.mediaKind ? "is-active" : ""}"
            type="button" data-media-kind="${kind}">${MEDIA_KIND_LABELS[kind]}${counts[kind] ? ` ${counts[kind]}` : ""}</button>
        `,
      )
      .join("");
  }

  function renderMediaGrid() {
    const grid = $("#mediaGrid");
    if (!grid) return;

    const isCanvas = state.mediaSource === "canvas";
    const slot = isCanvas ? null : state.mediaFsa[state.mediaSource];
    if (isCanvas && !state.mediaLoaded) {
      grid.innerHTML = `<div class="media-empty">尚未扫描。点右上角「重新扫描」读取本地生成目录。</div>`;
      return;
    }
    if (!isCanvas && slot && !slot.loaded) {
      grid.innerHTML = `<div class="media-empty">${slot.loading ? "正在读取项目目录…" : escapeHtml((slot.errors[0]) || "尚未扫描。")}</div>`;
      return;
    }

    const items = currentMediaItems()
      .filter((item) => state.mediaKind === "全部" || item.kind === state.mediaKind)
      .sort((a, b) => b.mtime - a.mtime);
    state.mediaShown = items; // 卡片按位置索引取回，避免跨源 indexOf 错乱

    if (!items.length) {
      let empty = "这个来源暂时没有可显示的文件。";
      if (isCanvas) {
        empty = state.mediaItems.length
          ? "这个类型暂时没有文件。"
          : "生成目录里还没有可管理的图片、视频或音频。去画布跑一次生成，再回来看看。";
      } else if (ROOT_DOMAINS[state.mediaSource]) {
        empty = slot.noAuth.length
          ? `未授权${ROOT_DOMAINS[state.mediaSource]}根目录（去${ROOT_DOMAINS[state.mediaSource]}页完成一次根目录授权）`
          : `还没有可显示的文件。去${ROOT_DOMAINS[state.mediaSource]}跑一次生成，或点「上传素材」落根「上传/」。`;
      } else if (slot.noAuth.length) {
        empty = `未授权项目：${slot.noAuth.join("、")}（去剧情导演台/数字人视频打开一次项目即可授权）`;
      }
      grid.innerHTML = `<div class="media-empty">${escapeHtml(empty)}</div>`;
      return;
    }

    grid.innerHTML = items
      .map((item, pos) => {
        const placeholder = item.kind === "image" ? "▦" : item.kind === "video" ? "▶" : item.kind === "audio" ? "♪" : "T";
        const preview = isCanvas
          ? item.kind === "image"
            ? `<img class="media-thumb-img" src="${mediaSrc(item)}" alt="" loading="lazy" />`
            : item.kind === "video"
              ? `<video class="media-thumb-img" src="${mediaSrc(item)}#t=0.5" muted preload="metadata"></video>`
              : `<span class="media-thumb-icon">${placeholder}</span>`
          : `<span class="media-thumb-icon">${placeholder}</span>`; // FSA 缩略图渲染后异步换真图
        const groupLine = item.group ? `<p class="media-card-group" title="${escapeHtml(item.path)}">${escapeHtml(item.group)}</p>` : "";
        const checked = state.mediaSelected.has(item);
        return `
          <article class="media-card ${checked ? "is-selected" : ""}" data-media-pos="${pos}" tabindex="0">
            <label class="media-check" title="选择">
              <input type="checkbox" data-media-check="${pos}" ${checked ? "checked" : ""} />
            </label>
            <div class="media-thumb">${preview}<span class="media-kind">${MEDIA_KIND_LABELS[item.kind] || item.kind}</span></div>
            <div class="media-card-info">
              ${groupLine}
              <h3 title="${escapeHtml(item.path)}">${escapeHtml(item.name)}</h3>
              <div class="media-card-foot">
                <p>${formatDate(item.mtime)} · ${formatBytes(item.size)}</p>
                <button class="media-del" type="button" data-media-del="${pos}" title="删除" aria-label="删除 ${escapeHtml(item.name)}">
                  <svg class="icon"><use href="#icon-trash"></use></svg>
                </button>
              </div>
            </div>
          </article>
        `;
      })
      .join("");

    renderMediaSelectBar();
    if (!isCanvas) fillFsaThumbs(grid, items);
  }

  // 选择态：Set 存 item 引用（跨源切换清空；删除后重渲染自然收敛）。
  function renderMediaSelectBar() {
    const bar = $("#mediaSelectBar");
    if (!bar) return;
    const count = state.mediaSelected.size;
    bar.hidden = !count;
    const label = $("#mediaSelectCount");
    if (label) label.textContent = `已选 ${count} 项`;
  }

  function clearMediaSelection() {
    state.mediaSelected.clear();
    renderMediaSelectBar();
  }

  // 单件删除：画布＝server move 进根 .trash；FSA＝trashMove 复制进项目 .trash/ 再删原件。
  // 成功从当前源数组移除并返回 true，抛错由调用方兜住。
  async function removeOneMediaItem(item) {
    if (item.source === "fsa") {
      await MEDIA_FSA().trashMove(item);
      const slot = state.mediaFsa[state.mediaSource];
      slot.items = slot.items.filter((e) => e !== item);
    } else {
      const response = await fetch("/__media_index/", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "move", root: item.root, path: item.path }),
      });
      const data = await response.json();
      if (!data.ok) throw new Error(data.error || "移入回收失败");
      state.mediaItems = state.mediaItems.filter((e) => !(e.root === item.root && e.path === item.path));
    }
    state.mediaSelected.delete(item);
    return true;
  }

  async function deleteSelectedMedia() {
    const items = [...state.mediaSelected];
    if (!items.length) return;
    const isCanvas = state.mediaSource === "canvas";
    const names = items.slice(0, 5).map((i) => i.name).join("、");
    const more = items.length > 5 ? ` 等 ${items.length} 项` : "";
    const tip = isCanvas
      ? `将 ${items.length} 个文件移入回收目录（可恢复）：${names}${more}`
      : `将 ${items.length} 个文件移入项目 .trash/ 目录（保原路径，可手动找回；大视频较慢）：${names}${more}`;
    if (!window.confirm(tip)) return;

    let ok = 0;
    const failed = [];
    for (const item of items) {
      try {
        await removeOneMediaItem(item);
        ok += 1;
      } catch (error) {
        failed.push(`${item.name}（${(error && error.message) || error}）`);
      }
    }
    renderMediaFilter();
    renderMediaGrid();
    if (ok) showToast(`已移入回收 ${ok} 项${failed.length ? `，${failed.length} 项失败` : ""}`);
    if (failed.length) console.warn("素材删除失败：", failed);
  }

  // 卡片单件删除：确认文案按源区分，成功后就地重渲染。
  async function deleteOneMediaFromCard(item) {
    const isCanvas = item.source !== "fsa";
    const tip = isCanvas
      ? `将「${item.name}」移入回收目录（可恢复）？`
      : `将「${item.name}」移入项目 .trash/ 目录（保原路径，可手动找回；大视频较慢）？`;
    if (!window.confirm(tip)) return;
    try {
      await removeOneMediaItem(item);
      if (state.mediaActive === item) closeMediaLightbox();
      renderMediaFilter();
      renderMediaGrid();
      showToast(`《${item.name}》已移入回收`);
    } catch (error) {
      showToast(`删除失败：${(error && error.message) || error}`);
    }
  }

  // FSA 缩略图：blob URL 由 media-fsa 缓存（懒句柄不占内存），逐卡异步填，失败留图标。
  async function fillFsaThumbs(grid, items) {
    const fsa = MEDIA_FSA();
    if (!fsa) return;
    const cards = [...grid.querySelectorAll(".media-card")];
    await Promise.all(
      items.map(async (item, i) => {
        if (item.kind !== "image" && item.kind !== "video") return;
        const thumb = cards[i]?.querySelector(".media-thumb");
        if (!thumb) return;
        const url = await fsa.srcFor(item);
        if (!url || !thumb.isConnected) return;
        const node =
          item.kind === "image"
            ? Object.assign(document.createElement("img"), { className: "media-thumb-img", src: url, alt: "", loading: "lazy" })
            : Object.assign(document.createElement("video"), { className: "media-thumb-img", src: `${url}#t=0.5`, muted: true, preload: "metadata" });
        thumb.prepend(node);
      }),
    );
  }

  async function openMediaLightbox(item) {
    const box = $("#mediaLightbox");
    const stage = $("#mediaLightboxStage");
    if (!box || !stage || !item) return;
    state.mediaActive = item;
    const isCanvas = item.source !== "fsa";
    const url = isCanvas ? mediaSrc(item) : await (MEDIA_FSA()?.srcFor(item) || Promise.resolve(null));

    let media = "";
    if (!url) media = `<pre class="media-text-preview">文件读取失败（可能已被移动或删除）</pre>`;
    else if (item.kind === "image") media = `<img src="${url}" alt="${escapeHtml(item.name)}" />`;
    else if (item.kind === "video") media = `<video src="${url}" controls autoplay></video>`;
    else if (item.kind === "audio") media = `<audio src="${url}" controls autoplay></audio>`;
    else media = `<pre class="media-text-preview" id="mediaTextPreview">加载中…</pre>`;
    stage.innerHTML = media;

    $("#mediaLightboxTitle").textContent = item.name;
    $("#mediaLightboxMeta").textContent = isCanvas
      ? `${state.mediaRoots[item.root] || ""}/${item.path} · ${formatBytes(item.size)} · ${formatDate(item.mtime)}`
      : `${item.project} · ${item.path} · ${formatBytes(item.size)} · ${formatDate(item.mtime)}`;

    const dl = $("#mediaDownload");
    if (dl) {
      dl.href = url || "#";
      dl.download = item.name;
      dl.style.display = url ? "" : "none";
    }
    $("#mediaCopyPath")?.style.setProperty("display", url ? "" : "none");
    $("#mediaOpenFolder")?.style.setProperty("display", isCanvas ? "" : "none");
    $("#mediaTrash")?.style.setProperty("display", isCanvas ? "" : "none");

    box.classList.add("is-open");
    box.setAttribute("aria-hidden", "false");
    document.body.classList.add("is-locked");

    if (url && isCanvas && item.kind === "text") {
      fetch(url)
        .then((r) => r.text())
        .then((text) => {
          const pre = $("#mediaTextPreview");
          if (pre) pre.textContent = text.slice(0, 4000) + (text.length > 4000 ? "\n…（截断）" : "");
        })
        .catch(() => {
          const pre = $("#mediaTextPreview");
          if (pre) pre.textContent = "文本读取失败";
        });
    }
    window.setTimeout(() => box.querySelector(".media-lightbox-close")?.focus(), 80);
  }

  function copyActiveMediaPath() {
    const item = state.mediaActive;
    if (!item) return;
    const text = item.source === "fsa" ? `${item.project}/${item.path}` : `${state.mediaRoots[item.root] || ""}/${item.path}`;
    const done = () => showToast("路径已复制");
    if (navigator.clipboard?.writeText) navigator.clipboard.writeText(text).then(done, () => window.prompt("复制路径：", text));
    else window.prompt("复制路径：", text);
  }

  function closeMediaLightbox() {
    const box = $("#mediaLightbox");
    if (!box) return;
    box.classList.remove("is-open");
    box.setAttribute("aria-hidden", "true");
    const stage = $("#mediaLightboxStage");
    if (stage) stage.innerHTML = ""; // 停掉播放
    state.mediaActive = null;
    if (!$("#mediaUploadPick")?.classList.contains("is-open")) {
      document.body.classList.remove("is-locked");
    }
  }

  function uploadOneMedia(file, onProgress, name, dir) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      const params = `name=${encodeURIComponent(name || file.name)}${dir ? `&dir=${encodeURIComponent(dir)}` : ""}`;
      xhr.open("POST", `/__media_upload/?${params}`);
      xhr.responseType = "text";
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && onProgress) onProgress(event.loaded / event.total);
      };
      xhr.onload = () => {
        let data = null;
        try {
          data = JSON.parse(xhr.responseText);
        } catch {
          /* 非 JSON 响应按失败处理 */
        }
        if (xhr.status >= 200 && xhr.status < 300 && data && data.ok) resolve(data);
        else reject(new Error((data && data.error) || `HTTP ${xhr.status}`));
      };
      xhr.onerror = () => reject(new Error("网络错误"));
      xhr.send(file);
    });
  }

  function setUploadBar(visible, text, ratio) {
    const bar = $("#mediaUploadBar");
    const label = $("#mediaUploadText");
    const fill = $("#mediaUploadFill");
    if (bar) bar.hidden = !visible;
    if (label && text != null) label.textContent = text;
    if (fill && ratio != null) fill.style.width = `${Math.round(ratio * 100)}%`;
  }

  async function uploadMediaFiles(files) {
    const list = [...files];
    if (!list.length) return;
    let ok = 0;
    const failed = [];
    for (let index = 0; index < list.length; index += 1) {
      const file = list[index];
      setUploadBar(true, `上传中 ${index + 1}/${list.length}：${file.name}`, 0);
      try {
        await uploadOneMedia(file, (ratio) =>
          setUploadBar(true, `上传中 ${index + 1}/${list.length}：${file.name} ${Math.round(ratio * 100)}%`, ratio),
        );
        ok += 1;
      } catch (error) {
        failed.push(`${file.name}（${error.message}）`);
      }
    }
    setUploadBar(false, "", 0);
    await loadMedia();
    if (ok) showToast(`已上传 ${ok} 个文件${failed.length ? `，${failed.length} 个失败` : ""}`);
    if (failed.length) console.warn("素材上传失败：", failed);
  }

  async function trashActiveMedia() {
    const item = state.mediaActive;
    if (!item) return;
    const isCanvas = item.source !== "fsa";
    const tip = isCanvas
      ? `将「${item.name}」移入回收目录（可恢复）？`
      : `将「${item.name}」移入项目 .trash/ 目录（保原路径，可手动找回；大视频较慢）？`;
    if (!window.confirm(tip)) return;
    try {
      await removeOneMediaItem(item);
      closeMediaLightbox();
      renderMediaFilter();
      renderMediaGrid();
      showToast(`《${item.name}》已移入回收`);
    } catch (error) {
      showToast(`操作失败：${(error && error.message) || error}`);
    }
  }

  function openActiveMediaFolder() {
    const item = state.mediaActive;
    const root = item && state.mediaRoots[item.root];
    if (!root) return;
    fetch("/__open_folder", {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Manshiguang-Action": "open-folder" },
      body: JSON.stringify({ folder: root.replace(/\//g, "\\") }),
    })
      .then((r) => r.json())
      .then((data) => showToast(data.ok ? `已打开 ${root}` : `打开失败：${data.error || "未知错误"}`))
      .catch((error) => showToast(`打开失败：${error.message}`));
  }

  function setupEvents() {
    $("#mediaRefresh")?.addEventListener("click", () => {
      if (state.mediaSource === "canvas") { loadMedia(); return; }
      MEDIA_FSA()?.dispose();
      const slot = state.mediaFsa[state.mediaSource];
      slot.loaded = false;
      slot.errors = [];
      loadMediaFsa(state.mediaSource);
    });

    $("#mediaUploadBtn")?.addEventListener("click", onMediaUploadClick);
    $("#mediaPickChoose")?.addEventListener("click", () => {
      if (!$("#mediaUploadProject")?.value) return;
      closeMediaPick();
      $("#mediaUploadInput")?.click(); // 仍在本次点击手势链内，FSA 写句柄可用
    });

    $("#mediaUploadInput")?.addEventListener("change", (event) => {
      const files = event.target.files;
      if (files && files.length) {
        if (state.mediaSource === "canvas") uploadMediaFiles(files);
        else uploadMediaToFsa(files);
      }
      event.target.value = "";
    });

    $("#mediaFilter")?.addEventListener("click", (event) => {
      const chip = event.target.closest("[data-media-kind]");
      if (!chip) return;
      state.mediaKind = chip.dataset.mediaKind || "全部";
      $$("#mediaFilter .filter-chip").forEach((item) =>
        item.classList.toggle("is-active", item === chip),
      );
      renderMediaGrid();
    });

    $("#mediaSources")?.addEventListener("click", (event) => {
      const chip = event.target.closest("[data-media-source]");
      if (!chip || chip.disabled) return;
      switchMediaSource(chip.dataset.mediaSource);
    });

    $("#mediaGrid")?.addEventListener("click", (event) => {
      if (event.target.closest(".media-check")) return; // 勾选框自己处理，不开预览
      const del = event.target.closest("[data-media-del]");
      if (del) {
        const item = (state.mediaShown || [])[Number(del.dataset.mediaDel)];
        if (item) deleteOneMediaFromCard(item);
        return;
      }
      const card = event.target.closest("[data-media-pos]");
      if (!card) return;
      const item = (state.mediaShown || [])[Number(card.dataset.mediaPos)];
      if (item) openMediaLightbox(item);
    });

    // 勾选委托在 change（checkbox 语义），同步卡片选中态与操作栏
    $("#mediaGrid")?.addEventListener("change", (event) => {
      const box = event.target.closest("[data-media-check]");
      if (!box) return;
      const item = (state.mediaShown || [])[Number(box.dataset.mediaCheck)];
      if (!item) return;
      if (box.checked) state.mediaSelected.add(item);
      else state.mediaSelected.delete(item);
      box.closest(".media-card")?.classList.toggle("is-selected", box.checked);
      renderMediaSelectBar();
    });

    $("#mediaSelectAll")?.addEventListener("click", () => {
      (state.mediaShown || []).forEach((item) => state.mediaSelected.add(item));
      renderMediaGrid();
    });
    $("#mediaSelectNone")?.addEventListener("click", () => {
      clearMediaSelection();
      renderMediaGrid();
    });
    $("#mediaDeleteSel")?.addEventListener("click", deleteSelectedMedia);

    $("#mediaOpenFolder")?.addEventListener("click", openActiveMediaFolder);
    $("#mediaTrash")?.addEventListener("click", trashActiveMedia);
    $("#mediaCopyPath")?.addEventListener("click", copyActiveMediaPath);

    document.addEventListener("click", (event) => {
      if (event.target.closest("[data-close-media]")) {
        closeMediaLightbox();
        return;
      }
      if (event.target.closest("[data-close-pick]")) {
        closeMediaPick();
      }
    });

    document.addEventListener("keydown", (event) => {
      if (event.key !== "Escape") return;
      if ($("#mediaUploadPick")?.classList.contains("is-open")) closeMediaPick();
      else if ($("#mediaLightbox")?.classList.contains("is-open")) closeMediaLightbox();
    });
  }

  // 独立页无 showPage 触发：直接初始化并首扫画布源。
  renderMediaSources();
  setupEvents();
  loadMedia();
})();
