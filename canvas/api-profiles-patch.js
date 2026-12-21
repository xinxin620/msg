(() => {
  "use strict";

  const PROFILES_KEY = "manshiguang:canvas-api-profiles";
  const CANVAS_SETTINGS_KEY = "canvas-api-settings";
  const API_STORAGE_KEY = "manshiguang:canvas-api-storage";
  const API_CONFIG_FILE_NAME = "manshiguang-api-config.json";
  const API_CONFIG_APP_DATA_DIR = "C:\\Users\\liliang\\msg";
  // 浏览器不会暴露目录的 Windows 绝对路径。这里按用户确认的实际位置做
  // 显示层固定标注；它不参与读写，真实读写仍以 File System Access handle 为准。
  const ASSET_DIRECTORY_DISPLAY_PATH = "D:\\data\\workData\\漫时光\\画布\\images";
  const LOCAL_FOLDER_OPEN_PATHS = {
    images: ASSET_DIRECTORY_DISPLAY_PATH,
  };
  const STYLE_ID = "ms-api-profiles-style";
  const ROOT_ID = "ms-api-profiles";
  const STORAGE_CARD_ID = "ms-api-storage-card";
  const DIRECTORY_INSPECTOR_ID = "ms-directory-inspector";
  const BUILTIN_ID = "yunwu";
  const DEFAULT_BASE_URL = "https://api.openlux.ai/v1";
  const BUILTIN_APPLY_URL = "https://api.openlux.ai/register?aff=MYE2";
  const MODEL_FETCH_DEBOUNCE_MS = 700;
  // 原生 bundle 的设置侧栏项叫「API 来源设置」，按用户要求在显示层改为「图片API来源设置」，
  // 不修改压缩代码；两个常量分别是原文本与目标文本。
  const NATIVE_API_SECTION_TITLE = "API 来源设置";
  const API_SECTION_TITLE = "图片API来源设置";

  let profileState = null;
  let apiStorageState = null;
  let renderQueued = false;
  const apiStorageRuntime = {
    timer: null,
    writing: false,
    pending: false,
    busyAction: "",
    profileLoaded: false,
    status: "",
    statusError: false,
    statusTimer: null,
  };
  const modelRuntime = {
    loading: new Set(),
    timers: new Map(),
    attempted: new Map(),
  };
  const modelScrollRuntime = {
    pending: null,
    sequence: 0,
  };
  const wrappedElectronApis = new WeakSet();
  let assetDirectoryDecorateTimers = [];
  let assetDirectoryLocalOpenAvailable = false;

  const escapeHtml = (value) =>
    String(value ?? "").replace(
      /[&<>"']/g,
      (character) =>
        ({
          "&": "&amp;",
          "<": "&lt;",
          ">": "&gt;",
          '"': "&quot;",
          "'": "&#39;",
        })[character],
    );

  function normalizeBaseUrl(raw) {
    const text = String(raw || "").trim();
    if (!text) return "";
    try {
      const url = new URL(text);
      const path = url.pathname
        .replace(/\/v1\/draw\/.*$/i, "")
        .replace(/\/v1\/images(\/.*)?$/i, "")
        .replace(/\/v1\/api(\/.*)?$/i, "")
        .replace(/\/v1\/chat\/completions$/i, "")
        .replace(/\/v1\/models(\/.*)?$/i, "")
        .replace(/\/v1beta(\/.*)?$/i, "")
        .replace(/\/v1$/i, "")
        .replace(/\/models$/i, "")
        .replace(/\/+$/, "");
      return `${url.origin}${path}`;
    } catch {
      return text.replace(/\/+$/, "");
    }
  }

  function uniqueStringList(value) {
    if (!Array.isArray(value)) return [];
    const seen = new Set();
    return value
      .map((item) => (typeof item === "string" ? item.trim() : ""))
      .filter((item) => item && !seen.has(item) && seen.add(item));
  }

  function isImageModel(model) {
    const id = String(model || "");
    if (/embedding|rerank|moderation|whisper|tts|audio|speech|realtime|transcri/i.test(id)) {
      return false;
    }
    return /image|banana|imagen|flux|dall|stable-diffusion|sdxl|seedream|kolors|midjourney|^mj[-_.]|draw|paint|vision/i.test(id);
  }

  const createId = () =>
    `api-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

  function findNativeVendorCard() {
    return [...document.querySelectorAll(".settings-modal__vendors-list .vendor-card")].find(
      (card) => card.querySelector(".vendor-badge")?.textContent?.trim() === BUILTIN_ID,
    );
  }

  function nativeInputs(card) {
    if (!card) return { apiKey: null, baseUrl: null };
    const inputs = [...card.querySelectorAll("input")].filter(
      (input) => input.type !== "checkbox",
    );
    return {
      apiKey: inputs.find((input) => !input.classList.contains("url-input")) || null,
      baseUrl: inputs.find((input) => input.classList.contains("url-input")) || null,
    };
  }

  function createDefaultProfile(nativeCard) {
    const inputs = nativeInputs(nativeCard);
    return {
      id: BUILTIN_ID,
      name: "云雾",
      apiKey: inputs.apiKey?.value || "",
      baseUrl: inputs.baseUrl?.value || "",
      applyUrl: BUILTIN_APPLY_URL,
      builtin: true,
      modelCatalog: [],
      selectedModels: [],
      disabledModels: [],
      modelsFetchedAt: 0,
      modelsError: "",
      modelsBaseUrl: "",
    };
  }

  function normalizeProfile(value, index) {
    if (!value || typeof value !== "object") return null;
    const builtin = value.id === BUILTIN_ID;
    return {
      id:
        typeof value.id === "string" && value.id.trim()
          ? value.id.trim()
          : builtin
            ? BUILTIN_ID
            : createId(),
      name:
        typeof value.name === "string" && value.name.trim()
          ? value.name.trim()
          : builtin
            ? "云雾"
            : `第三方 API ${index + 1}`,
      apiKey: typeof value.apiKey === "string" ? value.apiKey : "",
      baseUrl: typeof value.baseUrl === "string" ? value.baseUrl : "",
      applyUrl:
        typeof value.applyUrl === "string"
          ? value.applyUrl
          : builtin
            ? BUILTIN_APPLY_URL
            : "",
      builtin,
      imageModel: typeof value.imageModel === "string" ? value.imageModel.trim() : "",
      modelCatalog: uniqueStringList(value.modelCatalog),
      selectedModels: uniqueStringList(value.selectedModels),
      // 两态：disabledModels＝勾选中被禁用者（缺省＝全启用，旧数据零迁移）；不变式 disabled ⊆ selected
      disabledModels: (() => {
        const sel = new Set(uniqueStringList(value.selectedModels));
        return uniqueStringList(value.disabledModels).filter((m) => sel.has(m));
      })(),
      modelsFetchedAt: Number.isFinite(Number(value.modelsFetchedAt))
        ? Number(value.modelsFetchedAt)
        : 0,
      modelsError: typeof value.modelsError === "string" ? value.modelsError : "",
      modelsBaseUrl: typeof value.modelsBaseUrl === "string" ? value.modelsBaseUrl : "",
    };
  }

  function readStoredProfiles() {
    try {
      const raw = window.localStorage.getItem(PROFILES_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch {
      return null;
    }
  }

  function normalizeProfileState(value, nativeCard) {
    const stored = value && typeof value === "object" ? value : {};
    const profiles = Array.isArray(stored.profiles)
      ? stored.profiles.map(normalizeProfile).filter(Boolean)
      : [];
    if (!profiles.some((profile) => profile.id === BUILTIN_ID)) {
      profiles.unshift(createDefaultProfile(nativeCard));
    }

    const seen = new Set();
    const uniqueProfiles = profiles.filter((profile) => {
      if (seen.has(profile.id)) return false;
      seen.add(profile.id);
      return true;
    });
    const activeId = uniqueProfiles.some((profile) => profile.id === stored?.activeId)
      ? stored.activeId
      : BUILTIN_ID;

    return { version: 1, activeId, profiles: uniqueProfiles };
  }

  function loadProfileState(nativeCard) {
    return normalizeProfileState(readStoredProfiles(), nativeCard);
  }

  function hydrateBuiltinProfileFromCanvas(state) {
    const builtin = state?.profiles?.find((profile) => profile.id === BUILTIN_ID);
    if (!builtin) return state;

    const inputs = nativeInputs(findNativeVendorCard());
    if (!builtin.apiKey && inputs.apiKey?.value) {
      builtin.apiKey = inputs.apiKey.value;
    }
    if (!builtin.baseUrl && inputs.baseUrl?.value) {
      builtin.baseUrl = inputs.baseUrl.value;
    }

    try {
      const raw = window.localStorage.getItem(CANVAS_SETTINGS_KEY);
      const persisted = raw ? JSON.parse(raw) : null;
      const yunwu = persisted?.state?.vendorConfigs?.[BUILTIN_ID];
      if (!builtin.apiKey && typeof yunwu?.apiKey === "string") {
        builtin.apiKey = yunwu.apiKey;
      }
      if (!builtin.baseUrl && typeof yunwu?.baseUrlOverride === "string") {
        builtin.baseUrl = yunwu.baseUrlOverride;
      }
    } catch {
      // Keep the native input values when the canvas settings cannot be parsed.
    }

    return state;
  }

  function readApiStorageState() {
    let stored = null;
    try {
      const raw = window.localStorage.getItem(API_STORAGE_KEY);
      stored = raw ? JSON.parse(raw) : null;
    } catch {
      stored = null;
    }
    return {
      version: 1,
      mode: "directory",
      directoryToken:
        typeof stored?.directoryToken === "string" ? stored.directoryToken : "",
      directoryName:
        typeof stored?.directoryName === "string" ? stored.directoryName : "",
      lastSavedAt:
        typeof stored?.lastSavedAt === "string" ? stored.lastSavedAt : "",
      lastRestoredAt:
        typeof stored?.lastRestoredAt === "string" ? stored.lastRestoredAt : "",
      // 本浏览器「拥有」的域：恢复过、或存过真实 Key 的域记在这里，
      // 合并保存时只有拥有的域才覆盖文件，未拥有且此刻为空的域保留旧值。
      // 默认空＝全新浏览器任何域都不覆盖（保护别的浏览器存好的配置）；
      // 首次真正保存有 Key 的域时由 collectConfigDomains 自动补记。
      seenDomains: Array.isArray(stored?.seenDomains)
        ? stored.seenDomains.filter((k) => ["image", "text", "video", "voice"].includes(k))
        : [],
    };
  }

  function saveApiStorageState() {
    if (!apiStorageState) return;
    try {
      window.localStorage.setItem(
        API_STORAGE_KEY,
        JSON.stringify(apiStorageState),
      );
    } catch {
      setApiStorageStatus("保存位置设置未能写入浏览器本地存储。", true);
    }
  }

  function saveProfileState(options = {}) {
    if (!profileState) return;
    try {
      window.localStorage.setItem(PROFILES_KEY, JSON.stringify(profileState));
    } catch {
      showStatus("配置已更新，但浏览器未能写入本地存储。", true);
    }
    if (apiStorageRuntime.profileLoaded && !options.skipStorage) {
      scheduleApiStorageWrite();
    }
  }

  function activeProfile() {
    return profileState?.profiles.find(
      (profile) => profile.id === profileState.activeId,
    );
  }

  function setNativeInputValue(input, value) {
    if (!input) return false;
    const nextValue = String(value ?? "");
    if (input.value === nextValue) return false;
    const prototype =
      input instanceof HTMLTextAreaElement
        ? HTMLTextAreaElement.prototype
        : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(prototype, "value")?.set;
    if (setter) setter.call(input, nextValue);
    else input.value = nextValue;
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    return true;
  }

  function persistActiveProfile(profile) {
    try {
      const raw = window.localStorage.getItem(CANVAS_SETTINGS_KEY);
      if (!raw) return;
      const persisted = JSON.parse(raw);
      if (!persisted || typeof persisted !== "object") return;
      const state = persisted.state && typeof persisted.state === "object"
        ? persisted.state
        : {};
      state.vendorConfigs = {
        ...(state.vendorConfigs || {}),
        [BUILTIN_ID]: {
          ...(state.vendorConfigs?.[BUILTIN_ID] || {}),
          enabled: true,
          apiKey: profile.apiKey,
          baseUrlOverride: normalizeBaseUrl(profile.baseUrl),
        },
      };
      persisted.state = state;
      window.localStorage.setItem(CANVAS_SETTINGS_KEY, JSON.stringify(persisted));
    } catch {
      // The native inputs remain the source of truth; persistence will retry on the next edit.
    }
  }

  function syncActiveToCanvas() {
    const profile = activeProfile();
    const nativeCard = findNativeVendorCard();
    if (!profile || !nativeCard) return false;
    const inputs = nativeInputs(nativeCard);
    setNativeInputValue(inputs.apiKey, profile.apiKey);
    setNativeInputValue(inputs.baseUrl, profile.baseUrl);
    window.setTimeout(() => persistActiveProfile(profile), 0);
    return true;
  }

  function installStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `
      .ms-api-native-card { display: none !important; }
      .settings-toggle-row {
        display: inline-flex;
        align-items: center;
        gap: 8px;
        color: var(--text-secondary, #6d5e52);
        font-size: 12px;
        font-weight: 500;
        line-height: 1;
        white-space: nowrap;
        cursor: pointer;
        user-select: none;
      }
      .settings-toggle-row input[type="checkbox"] {
        position: relative;
        width: 36px;
        height: 20px;
        flex: 0 0 auto;
        margin: 0;
        border: 1px solid #c9beb4;
        border-radius: 999px;
        outline: none;
        appearance: none;
        -webkit-appearance: none;
        background: #d8d1ca;
        cursor: pointer;
        transition: background 160ms ease, border-color 160ms ease, box-shadow 160ms ease;
      }
      .settings-toggle-row input[type="checkbox"]::after {
        position: absolute;
        top: 2px;
        left: 2px;
        width: 14px;
        height: 14px;
        border-radius: 50%;
        background: #fff;
        box-shadow: 0 1px 3px #2f251c33;
        content: "";
        transition: transform 160ms ease;
      }
      .settings-toggle-row input[type="checkbox"]:checked {
        border-color: #ff6a1a;
        background: #ff6a1a;
      }
      .settings-toggle-row input[type="checkbox"]:checked::after {
        transform: translateX(16px);
      }
      .settings-toggle-row input[type="checkbox"]:focus-visible {
        box-shadow: 0 0 0 3px #ff6a1a29;
      }
      .settings-toggle-row:has(input[type="checkbox"]:checked) {
        color: #d9530d;
      }
      .ms-api-manager {
        display: flex;
        flex-direction: column;
        gap: 14px;
        margin-bottom: 16px;
      }
      .ms-api-manager__toolbar {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        flex-wrap: wrap;
      }
      .ms-api-manager__status {
        display: flex;
        align-items: center;
        gap: 8px;
        color: #6d5e52;
        font-size: 12px;
        line-height: 1.6;
      }
      .ms-api-manager__dot {
        width: 8px;
        height: 8px;
        border-radius: 999px;
        background: #ff6a1a;
        box-shadow: 0 0 0 4px #ff6a1a1a;
      }
      .ms-api-manager__add {
        height: 32px;
        padding: 0 14px;
        border: 1px solid #ff6a1a;
        border-radius: 999px;
        background: #fff;
        color: #e85c12;
        font-size: 12px;
        font-weight: 700;
        cursor: pointer;
      }
      .ms-api-card {
        display: flex;
        flex-direction: column;
        gap: 16px;
        padding: 18px;
        border: 1px solid #8f7c681f;
        border-radius: 22px;
        background: #ffffff8f;
        box-shadow: inset 0 1px #ffffff80;
      }
      .ms-api-card.is-active {
        border-color: #ff6a1a80;
        box-shadow: inset 0 1px #ffffff80, 0 0 0 3px #ff6a1a12;
      }
      .ms-api-card__header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
      }
      .ms-api-card__identity {
        display: flex;
        align-items: center;
        min-width: 0;
        gap: 8px;
      }
      .ms-api-card__icon {
        color: #ff6a1a;
        font-size: 18px;
        line-height: 1;
      }
      .ms-api-card__name {
        overflow: hidden;
        color: #2f251c;
        font-size: 14px;
        font-weight: 600;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .ms-api-card__badge {
        padding: 3px 8px;
        border-radius: 999px;
        background: #8f7c6814;
        color: #8d7868;
        font-size: 11px;
        white-space: nowrap;
      }
      .ms-api-card__actions {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-shrink: 0;
      }
      .ms-api-card__button {
        height: 30px;
        padding: 0 14px;
        border-radius: 999px;
        font-size: 12px;
        font-weight: 700;
        cursor: pointer;
        transition: transform 160ms ease, background 160ms ease, color 160ms ease;
      }
      .ms-api-card__button:hover:not(:disabled) {
        transform: translateY(-1px);
      }
      .ms-api-card__button--apply {
        border: 1px solid #ff6a1a;
        background: #ff6a1a;
        color: #fff;
      }
      .ms-api-card__button--apply:hover:not(:disabled) {
        border-color: #e85c12;
        background: #e85c12;
      }
      .ms-api-card__button--enable {
        border: 1px solid #d8c9bb;
        background: #fff;
        color: #6d5e52;
      }
      .ms-api-card__button--enable.is-active {
        border-color: #2b9a66;
        background: #e9f7ef;
        color: #217a50;
      }
      .ms-api-card__button:disabled {
        cursor: not-allowed;
        opacity: .55;
      }
      .ms-api-card__form {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 14px;
      }
      .ms-api-card__field {
        display: flex;
        min-width: 0;
        flex-direction: column;
        gap: 7px;
      }
      .ms-api-card__field--wide { grid-column: 1 / -1; }
      .ms-api-card__label {
        color: #5f5146;
        font-size: 12px;
        font-weight: 600;
      }
      .ms-api-card__input {
        width: 100%;
        height: 38px;
        box-sizing: border-box;
        padding: 0 12px;
        border: 1px solid #8f7c6829;
        border-radius: 11px;
        outline: none;
        background: #fff;
        color: #2f251c;
        font: inherit;
        font-size: 13px;
      }
      .ms-api-card__input:focus {
        border-color: #ff6a1a;
        box-shadow: 0 0 0 3px #ff6a1a14;
      }
      .ms-api-card__secret {
        position: relative;
        display: block;
      }
      .ms-api-card__secret .ms-api-card__input {
        padding-right: 44px;
      }
      .ms-api-card__secret-toggle {
        position: absolute;
        top: 50%;
        right: 6px;
        display: grid;
        width: 30px;
        height: 30px;
        padding: 0;
        place-items: center;
        border: 0;
        border-radius: 8px;
        background: transparent;
        color: #8d7868;
        cursor: pointer;
        transform: translateY(-50%);
        transition: background 160ms ease, color 160ms ease, box-shadow 160ms ease;
      }
      .ms-api-card__secret-toggle:hover {
        background: #8f7c6814;
        color: #ff6a1a;
      }
      .ms-api-card__secret-toggle:focus-visible {
        outline: 0;
        box-shadow: 0 0 0 3px #ff6a1a2e;
        color: #ff6a1a;
      }
      .ms-api-card__secret-icon {
        width: 18px;
        height: 18px;
        fill: none;
        stroke: currentColor;
        stroke-width: 1.8;
        stroke-linecap: round;
        stroke-linejoin: round;
        pointer-events: none;
      }
      .ms-api-card__secret-icon--hide { display: none; }
      .ms-api-card__secret-toggle[aria-pressed="true"] .ms-api-card__secret-icon--show {
        display: none;
      }
      .ms-api-card__secret-toggle[aria-pressed="true"] .ms-api-card__secret-icon--hide {
        display: block;
      }
      .ms-api-card__hint {
        color: #8d7868;
        font-size: 11px;
        line-height: 1.6;
      }
      .ms-api-manager__footnote {
        margin: 0;
        padding: 0 4px;
        color: #8d7868;
        font-size: 11px;
        line-height: 1.7;
      }
      .ms-api-manager__message {
        display: none;
        padding: 9px 12px;
        border-radius: 12px;
        background: #e9f7ef;
        color: #217a50;
        font-size: 12px;
      }
      .ms-api-manager__message.is-visible { display: block; }
      .ms-api-manager__message.is-error {
        background: #fff1ee;
        color: #b42318;
      }
      .ms-api-card__models {
        display: flex;
        flex-direction: column;
        gap: 10px;
        padding-top: 14px;
        border-top: 1px solid #8f7c681f;
      }
      .ms-api-models__toolbar {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 12px;
        flex-wrap: wrap;
      }
      .ms-api-models__heading {
        display: flex;
        align-items: baseline;
        gap: 8px;
        flex-wrap: wrap;
      }
      .ms-api-models__title {
        color: #4b3d33;
        font-size: 13px;
        font-weight: 700;
      }
      .ms-api-models__count,
      .ms-api-models__time {
        color: #8d7868;
        font-size: 11px;
      }
      .ms-api-models__actions {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
      }
      .ms-api-models__button {
        height: 28px;
        padding: 0 12px;
        border: 1px solid #d8c9bb;
        border-radius: 999px;
        background: #fff;
        color: #6d5e52;
        font-size: 11px;
        font-weight: 700;
        cursor: pointer;
      }
      .ms-api-models__button--primary {
        border-color: #ff6a1a;
        background: #fff4ec;
        color: #d9530d;
      }
      .ms-api-models__button:disabled {
        cursor: not-allowed;
        opacity: .52;
      }
      .ms-api-models__group {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
        margin-top: 8px;
        padding: 7px 10px;
        border: 1px solid #8f7c681f;
        border-radius: 10px;
        background: #fffaf5;
      }
      .ms-api-models__group > label {
        color: #5f5146;
        font-size: 12px;
        font-weight: 700;
        white-space: nowrap;
      }
      .ms-api-models__group-select {
        height: 28px;
        max-width: 260px;
        padding: 0 8px;
        border: 1px solid #d8c9bb;
        border-radius: 8px;
        background: #fff;
        color: #2f251c;
        font: inherit;
        font-size: 12px;
        cursor: pointer;
      }
      .ms-api-models__group-select:hover { border-color: #ff6a1a; }
      .ms-api-models__group-filter {
        display: inline-flex;
        align-items: center;
        gap: 5px;
        font-size: 12px;
        color: #6b5645;
        cursor: pointer;
        user-select: none;
      }
      .ms-api-models__group-filter:has(input:disabled) { opacity: 0.45; cursor: not-allowed; }
      .ms-api-models__group-filter input { accent-color: #ff6a1a; cursor: inherit; }
      .ms-api-models__group-hint {
        color: #8d7868;
        font-size: 11px;
        line-height: 1.5;
      }
      .ms-yunwu-mine {
        flex-basis: 100%;
        border: 1px dashed #d8c9bb;
        border-radius: 8px;
        background: #fff;
        padding: 0 8px 6px;
      }
      .ms-yunwu-mine > summary {
        cursor: pointer;
        color: #5f5146;
        font-size: 12px;
        font-weight: 600;
        padding: 5px 0;
        list-style: none;
        user-select: none;
      }
      .ms-yunwu-mine > summary::-webkit-details-marker { display: none; }
      .ms-yunwu-mine > summary::before { content: "▸ "; color: #a08a76; }
      .ms-yunwu-mine[open] > summary::before { content: "▾ "; }
      .ms-yunwu-mine > summary:hover { color: #d9530d; }
      .ms-yunwu-mine__tip {
        margin: 2px 0 6px;
        color: #8d7868;
        font-size: 11px;
        line-height: 1.5;
      }
      .ms-yunwu-mine__chips {
        display: flex;
        flex-wrap: wrap;
        gap: 5px;
      }
      .ms-yunwu-mine__chip {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        border: 1px solid #e2d5c8;
        border-radius: 999px;
        padding: 2px 8px;
        font-size: 11px;
        color: #6b5d50;
        cursor: pointer;
        transition: border-color .12s ease, background .12s ease;
      }
      .ms-yunwu-mine__chip:hover { border-color: #ff6a1a; }
      .ms-yunwu-mine__chip.is-on {
        background: #fff1e6;
        border-color: #ffb98a;
        color: #c2410c;
      }
      .ms-yunwu-mine__chip input { accent-color: #ff6a1a; margin: 0; }
      .ms-yunwu-mine__chip em {
        font-style: normal;
        color: #a08a76;
      }
      .ms-yunwu-mine__actions {
        display: flex;
        gap: 6px;
        margin-top: 6px;
      }
      .ms-api-models__list {
        display: grid;
        grid-template-columns: repeat(2, minmax(0, 1fr));
        gap: 7px;
        max-height: 236px;
        overflow: auto;
        overflow-anchor: none;
        padding: 2px;
      }
      .ms-api-model {
        display: flex;
        min-width: 0;
        align-items: center;
        gap: 8px;
        padding: 8px 10px;
        border: 1px solid #8f7c681f;
        border-radius: 10px;
        background: #ffffffa6;
        color: #3a2f27;
        cursor: pointer;
      }
      .ms-api-model:hover {
        border-color: #ff6a1a59;
        background: #fffaf6;
      }
      /* 勾选/启用两态行样式（数值同 comfy 工作流行） */
      .ms-api-model.is-selected {
        border-color: #ff6a1a80;
        background: #fff5ee;
      }
      .ms-api-model.is-off {
        opacity: .6;
      }
      .ms-api-model.is-off .ms-api-model__name {
        text-decoration: line-through;
        text-decoration-color: #8f7c6866;
      }
      .ms-api-model.is-current {
        border-color: #2b9a6666;
      }
      .ms-api-model__toggle {
        flex: 0 0 auto;
        padding: 2px 8px;
        border: 1px solid #8f7c6833;
        border-radius: 999px;
        background: #fff;
        color: #6b5b4d;
        font-size: 10px;
        cursor: pointer;
      }
      .ms-api-model__toggle:hover {
        border-color: #ff6a1a80;
        color: #d9530d;
      }
      .ms-api-model input {
        width: 14px;
        height: 14px;
        margin: 0;
        accent-color: #ff6a1a;
        flex: 0 0 auto;
      }
      .ms-api-model__main {
        display: flex;
        min-width: 0;
        align-items: baseline;
        gap: 7px;
        flex: 1 1 auto;
      }
      .ms-api-model__name {
        min-width: 0;
        overflow: hidden;
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 11px;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      /* 附加信息紧跟模型名同一行：纯文字 + 中点分隔，不做药丸盒（会换行显乱）。
         chips 不压缩，挤压时由模型名省略号吸收——静默裁掉价格比截断名字更坏。 */
      .ms-api-model__chips {
        display: flex;
        align-items: baseline;
        gap: 5px;
        flex: 0 0 auto;
        white-space: nowrap;
      }
      .ms-api-model__chip {
        color: #9a8574;
        font-size: 10px;
        line-height: 1.4;
        white-space: nowrap;
      }
      .ms-api-model__chip + .ms-api-model__chip::before {
        content: "·";
        margin-right: 5px;
        color: #d3c4b6;
      }
      .ms-api-model__chip.is-price {
        color: #c2570b;
        font-weight: 700;
      }
      .ms-api-model__chip.is-res {
        color: #2f5fb3;
      }
      .ms-api-model__chip.is-group {
        color: #6b5d50;
        font-weight: 600;
      }
      .ms-api-model__tag {
        margin-left: auto;
        padding: 2px 6px;
        border-radius: 999px;
        background: #8f7c6814;
        color: #8d7868;
        font-size: 9px;
        line-height: 1.4;
        flex: 0 0 auto;
      }
      .ms-api-model__tag.is-image {
        background: #e9f7ef;
        color: #217a50;
      }
      .ms-api-model__tag.is-selected {
        background: #ff6a1a1a;
        color: #d9530d;
      }
      .ms-api-model__tag.is-off {
        background: #8f7c681f;
        color: #8d7868;
      }
      .ms-api-models__empty,
      .ms-api-models__note {
        padding: 9px 11px;
        border-radius: 10px;
        background: #8f7c680d;
        color: #8d7868;
        font-size: 11px;
        line-height: 1.65;
      }
      .ms-api-models__note.is-error {
        background: #fff1ee;
        color: #b42318;
      }
      .ms-api-models__note.is-warning {
        background: #fff8e7;
        color: #8a5a00;
      }
      .ms-api-card__remove {
        align-self: flex-start;
        padding: 0;
        border: 0;
        background: transparent;
        color: #b42318;
        font-size: 11px;
        cursor: pointer;
      }
      .ms-api-storage-card {
        gap: 14px;
      }
      .ms-api-storage-card__badge {
        padding: 4px 9px;
        border-radius: 999px;
        background: #ff6a1a14;
        color: #d9530d;
        font-size: 11px;
        font-weight: 700;
        white-space: nowrap;
      }
      .ms-api-storage-card__body {
        display: flex;
        flex-direction: column;
        gap: 12px;
      }
      .ms-api-storage-card__row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 14px;
        flex-wrap: wrap;
      }
      .ms-api-storage-card__label {
        color: var(--text-primary, #2f251c);
        font-size: 12px;
        font-weight: 600;
      }
      .ms-api-storage-card__description,
      .ms-api-storage-card__hint,
      .ms-api-storage-card__meta,
      .ms-api-storage-card__warning {
        margin: 0;
        color: var(--text-secondary, #8d7868);
        font-size: 11px;
        line-height: 1.7;
      }
      .ms-api-storage-card__meta {
        color: var(--text-secondary, #8d7868);
        font-size: 11px;
        font-weight: 600;
      }
      .ms-api-storage-card__warning {
        padding: 9px 11px;
        border-radius: 10px;
        background: #fff8e7;
        color: #8a5a00;
      }
      .ms-api-storage-card__directory {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 12px;
        padding: 11px 12px;
        border: 1px solid var(--panel-border, #8f7c6829);
        border-radius: 12px;
        background: var(--panel-bg-muted, #ffffff80);
      }
      .ms-api-storage-card__directory-main {
        display: flex;
        min-width: 0;
        flex-direction: column;
        gap: 3px;
      }
      .ms-api-storage-card__directory-name {
        overflow: hidden;
        color: var(--text-primary, #3a2f27);
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 12px;
        font-weight: 600;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      .ms-api-storage-card__directory-file {
        color: var(--text-secondary, #8d7868);
        font-size: 10px;
      }
      .ms-api-storage-card__directory-meta {
        color: var(--text-secondary, #8d7868);
        font-size: 10px;
        line-height: 1.55;
      }
      .ms-api-storage-card__actions {
        display: flex;
        align-items: center;
        gap: 8px;
        flex-wrap: wrap;
      }
      .ms-api-storage-card__actions .path-picker__btn {
        height: 32px;
        padding: 0 13px;
        border-radius: 999px;
        font-size: 11px;
      }
      .ms-api-storage-card__actions .path-picker__btn:disabled {
        cursor: wait;
        opacity: 0.55;
      }
      .ms-api-storage-card__status {
        display: none;
        padding: 8px 11px;
        border: 1px solid #217a5024;
        border-radius: 10px;
        background: #e9f7ef;
        color: #217a50;
        font-size: 11px;
        font-weight: 600;
        line-height: 1.6;
      }
      .ms-api-storage-card__status.is-visible {
        display: block;
      }
      .ms-api-storage-card__status.is-error {
        border-color: #b4231824;
        background: #fff1ee;
        color: #b42318;
      }
      :root[data-theme="dark"] .ms-api-storage-card__badge {
        background: #f2f5fb1a;
        color: var(--text-primary, #edf1f7);
      }
      :root[data-theme="dark"] .ms-api-storage-card__directory {
        background: var(--panel-bg-soft);
      }
      :root[data-theme="dark"] .ms-api-storage-card__warning {
        background: #ffd16618;
        color: #ffd166;
      }
      :root[data-theme="dark"] .ms-api-storage-card__status {
        background: #2b9a6624;
        color: #7fe0ae;
      }
      :root[data-theme="dark"] .ms-api-storage-card__status.is-error {
        background: #ff6f6118;
        color: #ff8a80;
      }
      .ms-directory-inspector {
        position: fixed;
        inset: 0;
        z-index: 100020;
        display: grid;
        place-items: center;
        padding: 24px;
        background: #1b1613a8;
        backdrop-filter: blur(8px);
        opacity: 0;
        pointer-events: none;
        transition: opacity 160ms ease;
      }
      .ms-directory-inspector.is-visible {
        opacity: 1;
        pointer-events: auto;
      }
      .ms-directory-inspector__panel {
        width: min(620px, 100%);
        max-height: min(720px, calc(100vh - 48px));
        overflow: auto;
        padding: 20px;
        border: 1px solid #8f7c6838;
        border-radius: 18px;
        background: var(--panel-bg, #fffdfb);
        color: var(--text-primary, #2f251c);
        box-shadow: 0 24px 80px #1b161345;
      }
      .ms-directory-inspector__head {
        display: flex;
        align-items: flex-start;
        justify-content: space-between;
        gap: 18px;
      }
      .ms-directory-inspector__title {
        display: flex;
        min-width: 0;
        flex-direction: column;
        gap: 4px;
      }
      .ms-directory-inspector__title strong {
        font-size: 16px;
        line-height: 1.45;
        overflow-wrap: anywhere;
      }
      .ms-directory-inspector__title span,
      .ms-directory-inspector__note {
        color: var(--text-secondary, #8d7868);
        font-size: 11px;
        line-height: 1.7;
      }
      .ms-directory-inspector__close {
        width: 30px;
        height: 30px;
        border: 1px solid #8f7c6833;
        border-radius: 999px;
        background: transparent;
        color: var(--text-secondary, #8d7868);
        font-size: 18px;
        line-height: 1;
        cursor: pointer;
      }
      .ms-directory-inspector__summary {
        display: flex;
        gap: 8px;
        margin: 16px 0 12px;
        flex-wrap: wrap;
      }
      .ms-directory-inspector__pill {
        padding: 5px 9px;
        border-radius: 999px;
        background: #8f7c6814;
        color: var(--text-secondary, #8d7868);
        font-size: 10px;
        font-weight: 600;
      }
      .ms-directory-inspector__note {
        margin: 0 0 12px;
        padding: 10px 12px;
        border-radius: 11px;
        background: #fff8e7;
        color: #8a5a00;
      }
      .ms-directory-inspector__note.is-error {
        background: #fff1ee;
        color: #b42318;
      }
      .ms-directory-inspector__list {
        display: grid;
        max-height: 360px;
        margin: 0;
        padding: 0;
        overflow: auto;
        border: 1px solid #8f7c6829;
        border-radius: 12px;
        list-style: none;
      }
      .ms-directory-inspector__item {
        display: flex;
        align-items: center;
        gap: 9px;
        min-width: 0;
        padding: 9px 12px;
        border-bottom: 1px solid #8f7c681c;
        color: var(--text-primary, #3a2f27);
        font-size: 11px;
      }
      .ms-directory-inspector__item:last-child {
        border-bottom: 0;
      }
      .ms-directory-inspector__kind {
        min-width: 42px;
        color: var(--text-secondary, #8d7868);
        font-size: 9px;
      }
      .ms-directory-inspector__name {
        overflow: hidden;
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        text-overflow: ellipsis;
        white-space: nowrap;
      }
      :root[data-theme="dark"] .ms-directory-inspector__panel {
        border-color: #ffffff24;
      }
      :root[data-theme="dark"] .ms-directory-inspector__close,
      :root[data-theme="dark"] .ms-directory-inspector__list {
        border-color: #ffffff24;
      }
      :root[data-theme="dark"] .ms-directory-inspector__pill {
        background: #ffffff16;
      }
      :root[data-theme="dark"] .ms-directory-inspector__note {
        background: #ffd16618;
        color: #ffd166;
      }
      :root[data-theme="dark"] .ms-directory-inspector__note.is-error {
        background: #ff6f6118;
        color: #ff8a80;
      }
      :root[data-theme="dark"] .ms-directory-inspector__item {
        border-bottom-color: #ffffff14;
      }
      @media (max-width: 640px) {
        .ms-api-card__header { align-items: flex-start; }
        .ms-api-card__actions { flex-wrap: wrap; justify-content: flex-end; }
        .ms-api-card__form { grid-template-columns: 1fr; }
        .ms-api-card__field--wide { grid-column: auto; }
      }
    `;
    document.head.appendChild(style);
  }

  function showStatus(message, isError = false) {
    const root = document.getElementById(ROOT_ID);
    const element = root?.querySelector(".ms-api-manager__message");
    if (!element) return;
    element.textContent = message;
    element.classList.toggle("is-error", isError);
    element.classList.add("is-visible");
    window.clearTimeout(showStatus.timer);
    showStatus.timer = window.setTimeout(
      () => element.classList.remove("is-visible"),
      3200,
    );
  }

  function findGeneralSettingsSection() {
    return [...document.querySelectorAll(".settings-section")].find(
      (section) =>
        section.querySelector(".settings-section__header h3")?.textContent?.trim() ===
        "常规设置",
    );
  }

  function findAssetStorageCard() {
    const section = findGeneralSettingsSection();
    if (!section) return null;
    return [...section.querySelectorAll(".vendor-card")].find(
      (card) =>
        card.querySelector(".vendor-name")?.textContent?.trim() ===
        "资产存储目录",
    );
  }

  function decodeWebdirName(value) {
    const match = /^webdir:[^:]+:(.+)$/.exec(String(value || ""));
    if (!match) return "";
    try {
      return decodeURIComponent(match[1]);
    } catch {
      return match[1];
    }
  }

  function getHardcodedAssetDisplayPath(name) {
    return String(name || "").trim().toLowerCase() === "images"
      ? ASSET_DIRECTORY_DISPLAY_PATH
      : "";
  }

  function getAssetDirectoryName(card) {
    const input = card?.querySelector("input.url-input");
    if (!input) return "";
    if (input.dataset.msDirectoryName) return input.dataset.msDirectoryName;
    return decodeWebdirName(input.dataset.msRawPath || input.value);
  }

  // 浏览器只肯返回目录授权标识（webdir:...），拿不到 Windows 绝对路径。
  // 这里只改显示文字；真实标识仍由画布保存在组件状态中。
  function decorateAssetDirectoryInput() {
    const input = findAssetStorageCard()?.querySelector("input.url-input");
    if (!input) return;
    const raw = input.value;
    if (!raw.startsWith("webdir:")) return;
    if (document.activeElement === input) return;
    const name = decodeWebdirName(raw);
    if (!name) return;
    const displayPath = getHardcodedAssetDisplayPath(name);
    input.dataset.msRawPath = raw;
    input.dataset.msDirectoryName = name;
    input.value = displayPath
      ? `${displayPath}（授权目录：${name}）`
      : `${name}（浏览器授权目录）`;
    input.title = displayPath
      ? `实际保存目录：${displayPath}\n浏览器授权目录名：${name}\n授权标识：${raw}`
      : `浏览器安全限制：页面只能拿到目录名字，无法读取 Windows 绝对路径。授权标识：${raw}`;
  }

  function decorateAssetDirectoryActions() {
    const card = findAssetStorageCard();
    if (!card) return;
    const button = [...card.querySelectorAll(".path-picker__btn")].find(
      (item) => ["打开目录", "查看目录"].includes(item.textContent?.trim()),
    );
    if (!button) return;
    const directoryName = getAssetDirectoryName(card).trim().toLowerCase();
    const canOpenInExplorer =
      assetDirectoryLocalOpenAvailable &&
      Boolean(LOCAL_FOLDER_OPEN_PATHS[directoryName]);
    const nextText = canOpenInExplorer ? "打开目录" : "查看目录";
    const nextTitle = canOpenInExplorer
      ? `在 Windows 资源管理器中打开 ${LOCAL_FOLDER_OPEN_PATHS[directoryName]}`
      : "本地打开服务未启用，改为查看已授权目录中的内容";
    if (button.textContent !== nextText) button.textContent = nextText;
    if (button.title !== nextTitle) button.title = nextTitle;
  }

  async function refreshLocalFolderOpenAvailability() {
    try {
      const response = await window.fetch("/__health", {
        cache: "no-store",
        headers: { Accept: "application/json" },
      });
      const payload = await response.json().catch(() => null);
      assetDirectoryLocalOpenAvailable = Boolean(
        response.ok && payload?.ok && payload?.openFolder,
      );
    } catch {
      assetDirectoryLocalOpenAvailable = false;
    }
    scheduleAssetDirectoryDecoration();
  }

  function scheduleAssetDirectoryDecoration() {
    assetDirectoryDecorateTimers.forEach((timer) => window.clearTimeout(timer));
    assetDirectoryDecorateTimers = [];
    [0, 60, 160, 360, 700, 1200].forEach((delay) => {
      const timer = window.setTimeout(() => {
        decorateAssetDirectoryInput();
        decorateAssetDirectoryActions();
      }, delay);
      assetDirectoryDecorateTimers.push(timer);
    });
  }

  function installAssetDirectoryBridgeWatch() {
    const api = window.electronAPI;
    if (!api?.pickDirectory || wrappedElectronApis.has(api)) return;
    wrappedElectronApis.add(api);
    const pickDirectory = api.pickDirectory.bind(api);
    api.pickDirectory = async (...args) => {
      const result = await pickDirectory(...args);
      if (typeof result === "string" && result.startsWith("webdir:")) {
        // React 会在选择器返回后更新受控输入框，但这个更新不会触发
        // MutationObserver；这里在随后一小段时间内主动刷新显示。
        scheduleAssetDirectoryDecoration();
      }
      return result;
    };
  }

  function closeDirectoryInspector() {
    document.getElementById(DIRECTORY_INSPECTOR_ID)?.classList.remove("is-visible");
  }

  function showDirectoryInspector(detail) {
    let overlay = document.getElementById(DIRECTORY_INSPECTOR_ID);
    if (!overlay) {
      overlay = document.createElement("div");
      overlay.id = DIRECTORY_INSPECTOR_ID;
      overlay.className = "ms-directory-inspector";
      overlay.setAttribute("role", "dialog");
      overlay.setAttribute("aria-modal", "true");
      overlay.setAttribute("aria-label", "已授权的资产目录");
      document.body.appendChild(overlay);
    }
    const directories = Array.isArray(detail?.directories) ? detail.directories : [];
    const files = Array.isArray(detail?.files) ? detail.files : [];
    const total = directories.length + files.length;
    const rows = [
      ...directories.map((name) => ({ name, kind: "文件夹" })),
      ...files.map((name) => ({ name, kind: "文件" })),
    ];
    const listHtml = rows.length
      ? `
          <ul class="ms-directory-inspector__list">
            ${rows
              .map(
                (entry) => `
                  <li class="ms-directory-inspector__item">
                    <span class="ms-directory-inspector__kind">${entry.kind}</span>
                    <span class="ms-directory-inspector__name" title="${escapeHtml(entry.name)}">${escapeHtml(entry.name)}</span>
                  </li>
                `,
              )
              .join("")}
          </ul>
        `
      : "";
    const error = String(detail?.error || "");
    const openError = String(detail?.openError || "");
    const directoryName = String(detail?.directoryName || "").trim();
    const displayPath = getHardcodedAssetDisplayPath(directoryName);
    // detail.title 允许其它卡（设置页导演台/数字人根目录「查看目录」）自定义标题，缺省仍走资产口径。
    const directoryTitle = String(detail?.title || "").trim() || (displayPath
      ? `资产目录：${displayPath}`
      : `资产目录：${directoryName || "未选择"}`);
    const titleHint = displayPath
      ? `浏览器授权目录名：${escapeHtml(directoryName)}；实际路径由页面固定显示。`
      : "浏览器安全限制：网页不能打开 Windows 资源管理器，只能查看已授权目录的内容。";
    const pathNote = displayPath
      ? `实际路径：${escapeHtml(displayPath)}。如需在 Windows 中查看，请按这个路径打开资源管理器。`
      : "如需在 Windows 中查看，请打开资源管理器并进入你刚才授权的文件夹；本页面拿不到完整绝对路径。";
    overlay.innerHTML = `
      <div class="ms-directory-inspector__panel">
        <div class="ms-directory-inspector__head">
          <div class="ms-directory-inspector__title">
            <strong>${escapeHtml(directoryTitle)}</strong>
            <span>${titleHint}</span>
          </div>
          <button type="button" class="ms-directory-inspector__close" data-ms-directory-close aria-label="关闭">×</button>
        </div>
        ${openError ? `<p class="ms-directory-inspector__note is-error">${escapeHtml(openError)}</p>` : ""}
        ${
          error
            ? `<p class="ms-directory-inspector__note is-error">${escapeHtml(error)}</p>`
            : `
              <div class="ms-directory-inspector__summary">
                <span class="ms-directory-inspector__pill">文件夹 ${directories.length}</span>
                <span class="ms-directory-inspector__pill">文件 ${files.length}</span>
                ${detail?.truncated ? `<span class="ms-directory-inspector__pill">仅显示前 ${total} 项</span>` : ""}
              </div>
              <p class="ms-directory-inspector__note">${pathNote}</p>
              ${listHtml || `<p class="ms-directory-inspector__note">这个目录目前是空的。</p>`}
            `
        }
      </div>
    `;
    overlay.classList.add("is-visible");
    window.requestAnimationFrame(() => {
      overlay.querySelector("[data-ms-directory-close]")?.focus();
    });
  }

  function handleDirectoryInspectorClick(event) {
    const target = event.target instanceof Element ? event.target : null;
    const overlay = document.getElementById(DIRECTORY_INSPECTOR_ID);
    if (!overlay?.classList.contains("is-visible")) return;
    if (
      target?.closest("[data-ms-directory-close]") ||
      target === overlay
    ) {
      closeDirectoryInspector();
    }
  }

  function updateApiStorageStatusElement() {
    const element = document.querySelector(
      `#${STORAGE_CARD_ID} .ms-api-storage-card__status`,
    );
    if (!element) return;
    // textContent 赋相同文本也会产生一次 DOM 变更，配合 MutationObserver
    // 会形成每秒 60 次的重绘循环；这里必须比较后再写。
    if (element.textContent !== apiStorageRuntime.status) {
      element.textContent = apiStorageRuntime.status;
    }
    if (element.classList.contains("is-error") !== apiStorageRuntime.statusError) {
      element.classList.toggle("is-error", apiStorageRuntime.statusError);
    }
    element.classList.toggle(
      "is-visible",
      Boolean(apiStorageRuntime.status),
    );
  }

  function setApiStorageStatus(message, isError = false, autoHide = true) {
    apiStorageRuntime.status = String(message || "");
    apiStorageRuntime.statusError = Boolean(isError);
    updateApiStorageStatusElement();
    if (isError) {
      window.requestAnimationFrame(() => {
        document
          .querySelector(`#${STORAGE_CARD_ID} .ms-api-storage-card__status`)
          ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      });
    }
    window.clearTimeout(apiStorageRuntime.statusTimer);
    if (!apiStorageRuntime.status || !autoHide) return;
    apiStorageRuntime.statusTimer = window.setTimeout(() => {
      apiStorageRuntime.status = "";
      apiStorageRuntime.statusError = false;
      updateApiStorageStatusElement();
    }, 4200);
  }

  function formatStorageTime(value) {
    if (!value) return "";
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) return "";
    return date.toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  }

  function setApiStorageBusy(action, message = "", isError = false) {
    apiStorageRuntime.busyAction = action;
    if (message) setApiStorageStatus(message, isError, false);
    renderApiStorageCard();
  }

  function clearApiStorageBusy() {
    if (!apiStorageRuntime.busyAction) return;
    apiStorageRuntime.busyAction = "";
    renderApiStorageCard();
  }

  function renderApiStorageCard() {
    const card = document.getElementById(STORAGE_CARD_ID);
    if (!card) return;
    if (!apiStorageState) apiStorageState = readApiStorageState();
    const isDirectory = apiStorageState.mode === "directory";
    const hasDirectory = Boolean(apiStorageState.directoryToken);
    const directoryName =
      apiStorageState.directoryName || API_CONFIG_APP_DATA_DIR;
    const busyAction = apiStorageRuntime.busyAction;
    const isBusy = Boolean(busyAction || apiStorageRuntime.writing);
    const lastSavedAt = formatStorageTime(apiStorageState.lastSavedAt);
    const lastRestoredAt = formatStorageTime(apiStorageState.lastRestoredAt);
    const directoryMeta = [
      hasDirectory
        ? `已授权文件夹：${apiStorageState.directoryName || "未命名文件夹"}（浏览器安全限制：只显示文件夹名）`
        : "",
      lastSavedAt ? `最近保存：${lastSavedAt}` : "",
      lastRestoredAt ? `最近恢复：${lastRestoredAt}` : "",
    ]
      .filter(Boolean)
      .join(" · ");
    const nextHtml = `
      <div class="vendor-card__header">
        <div class="vendor-card__title">
          <svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" class="lucide lucide-database icon-server" aria-hidden="true">
            <ellipse cx="12" cy="5" rx="8" ry="3"></ellipse>
            <path d="M4 5v6c0 1.7 3.6 3 8 3s8-1.3 8-3V5"></path>
            <path d="M4 11v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6"></path>
          </svg>
          <span class="vendor-name">API 配置存储</span>
        </div>
      </div>
      <div class="ms-api-storage-card__body">
        <div class="ms-api-storage-card__row">
          <span class="ms-api-storage-card__label">保存位置</span>
          <span class="ms-api-storage-card__label">${hasDirectory ? escapeHtml(directoryName) : "应用数据目录"}</span>
        </div>
        <p class="ms-api-storage-card__description">
          ${
            hasDirectory
              ? `图片/文本/视频/语音四套 API 的密钥、接口地址和模型勾选会同步写入已授权文件夹「${escapeHtml(directoryName)}」中的 ${API_CONFIG_FILE_NAME}。`
              : `图片/文本/视频/语音四套 API 的密钥、接口地址和模型勾选会同步写入应用数据目录中的 JSON 文件。目标目录：${escapeHtml(API_CONFIG_APP_DATA_DIR)}，首次保存前需要手动授权一次。`
          }
        </p>
        ${directoryMeta ? `<p class="ms-api-storage-card__meta">${escapeHtml(directoryMeta)}</p>` : ""}
        ${
          isDirectory
            ? `
              <div class="ms-api-storage-card__actions">
                <button type="button" class="path-picker__btn" data-ms-storage-action="save" ${isBusy ? "disabled" : ""}>${busyAction === "save" || apiStorageRuntime.writing ? "保存中…" : "立即保存"}</button>
                <button type="button" class="path-picker__btn" data-ms-storage-action="restore" ${isBusy ? "disabled" : ""}>${busyAction === "restore" ? "读取中…" : "从本地恢复"}</button>
              </div>
              <p class="ms-api-storage-card__hint">点击「立即保存」或「从本地恢复」时，若尚未授权目录，会自动弹出 Windows 目录选择窗口；选定后立即创建或更新 JSON。</p>
              <p class="ms-api-storage-card__warning">本地文件是明文 JSON，会包含 API 密钥，请不要放到公开目录或同步到公共网盘。</p>
            `
            : `
              <p class="ms-api-storage-card__hint">点击「立即保存」或「从本地恢复」时，若尚未授权目录，会弹出 Windows 目录选择窗口；选定后立即创建或更新 JSON。</p>
            `
        }
        <div class="ms-api-storage-card__status" role="status" aria-live="polite"></div>
      </div>
    `;
    // innerHTML 会把 disabled/checked 等布尔属性、空白规范化后再序列化，
    // 用序列化结果与模板比较永远不相等，会导致卡片无限重绘、按钮点不动。
    // 因此改为记住“上一次写入的模板”。
    if (card.__msRenderedHtml !== nextHtml || card.childElementCount === 0) {
      card.innerHTML = nextHtml;
      card.__msRenderedHtml = nextHtml;
    }
    updateApiStorageStatusElement();
  }

  function ensureApiStorageCard() {
    installStyles();
    if (!apiStorageState) apiStorageState = readApiStorageState();
    const assetCard = findAssetStorageCard();
    const existing = document.getElementById(STORAGE_CARD_ID);
    if (!assetCard) {
      existing?.remove();
      return;
    }
    let card = existing;
    if (!card) {
      card = document.createElement("div");
      card.id = STORAGE_CARD_ID;
      card.className = "vendor-card ms-api-storage-card";
    }
    // 设置整页里 settings-page-patch 会在画布卡后注入导演台/数字人根卡；本卡接在根卡链尾，
    // 保持既有顺序 画布→导演台→数字人→API配置。两补丁若都抢画布卡 afterend 会每帧互踢重挂
    // （真鼠标 hover/click 全灭），锚点约定见 settings-page-patch ensureStorageRootsCards 注释。
    const roots = document.querySelectorAll(".ms-roots-card");
    const anchor = roots.length ? roots[roots.length - 1] : assetCard;
    if (card.previousElementSibling !== anchor) {
      anchor.insertAdjacentElement("afterend", card);
    }
    renderApiStorageCard();
  }

  function ensureProfileStateForStorage() {
    if (profileState) return profileState;
    profileState = hydrateBuiltinProfileFromCanvas(
      loadProfileState(findNativeVendorCard()),
    );
    apiStorageRuntime.profileLoaded = true;
    saveProfileState({ skipStorage: true });
    syncActiveToCanvas();
    return profileState;
  }

  // v2 信封：state→domains.image，同时收文本/视频/语音三补丁的内存态。
  // 补丁未加载/未就绪的域直接缺省（不写空壳），恢复端按存在与否分发。
  const CONFIG_DOMAIN_PATCHES = [
    ["text", "__MS_TEXT_API_PATCH__"],
    ["video", "__MS_VIDEO_API_PATCH__"],
    ["voice", "__MS_VOICE_API_PATCH__"],
  ];

  // 域是否「有内容」＝任一配置填了真实 Key，或存在非内置卡
  // （无密钥的本地第三方如 ollama 也算用户配过的内容，不能当空壳保留旧值）。
  function domainHasContent(state) {
    if (!state || !Array.isArray(state.profiles)) return false;
    return state.profiles.some(
      (p) => String(p?.apiKey || "").trim() || p?.builtin === false,
    );
  }

  function markDomainSeen(domain) {
    if (!apiStorageState) apiStorageState = readApiStorageState();
    if (!apiStorageState.seenDomains.includes(domain)) {
      apiStorageState.seenDomains.push(domain);
      saveApiStorageState();
    }
  }

  function collectConfigDomains(imageState) {
    const domains = { image: imageState };
    CONFIG_DOMAIN_PATCHES.forEach(([key, globalName]) => {
      try {
        const state = window[globalName]?.state?.();
        if (state && Array.isArray(state.profiles) && state.profiles.length) {
          domains[key] = state;
        }
      } catch (_) { /* 域缺省 */ }
    });
    // 此刻有真实 Key 的域＝本浏览器拥有，标记 seen（之后即使清空也覆盖文件）。
    Object.keys(domains).forEach((key) => {
      if (domainHasContent(domains[key])) markDomainSeen(key);
    });
    return domains;
  }

  // 合并：本浏览器拥有的域用当前值；未拥有且当前为空的域保留文件旧值，
  // 防止「没配过的浏览器一点保存就把别的浏览器存好的配置冲没」。
  function mergeConfigDomains(current, oldDomains) {
    const merged = {};
    const keys = ["image", "text", "video", "voice"];
    keys.forEach((key) => {
      const cur = current[key];
      const owns = (apiStorageState?.seenDomains || []).includes(key);
      if (cur && (domainHasContent(cur) || owns)) {
        merged[key] = cur;
      } else if (oldDomains && oldDomains[key]) {
        merged[key] = oldDomains[key];
      } else if (cur) {
        merged[key] = cur;
      }
    });
    return merged;
  }

  function apiConfigFileContent(oldDomains) {
    const state = ensureProfileStateForStorage();
    if (!state) {
      throw new Error("尚未加载 API 配置，请先打开「图片API来源设置」并填写一个配置。");
    }
    const domains = mergeConfigDomains(collectConfigDomains(state), oldDomains);
    return JSON.stringify(
      {
        version: 2,
        kind: "manshiguang-api-config",
        savedAt: new Date().toISOString(),
        domains,
      },
      null,
      2,
    );
  }

  async function writeApiConfigToDirectory(manual = false) {
    if (
      !apiStorageState ||
      apiStorageState.mode !== "directory" ||
      !apiStorageState.directoryToken
    ) {
      if (manual) {
        setApiStorageStatus("请先选择应用数据目录。", true);
      }
      return false;
    }
    if (!window.electronAPI?.saveApiConfigFile) {
      setApiStorageStatus("当前画布桥接不支持写入 API 配置文件，请刷新页面后重试。", true);
      return false;
    }
    if (apiStorageRuntime.writing) {
      apiStorageRuntime.pending = true;
      if (manual) setApiStorageStatus("正在保存上一份配置，完成后会自动继续。", false, false);
      return false;
    }

    apiStorageRuntime.writing = true;
    if (manual) {
      setApiStorageStatus("正在保存 API 配置到应用数据目录…", false, false);
      renderApiStorageCard();
    }
    try {
      // 合并保存：先尽力读旧文件，读不到/解析失败就当没有（退化成全量写当前值）。
      let oldDomains = null;
      try {
        const prev = await window.electronAPI.readApiConfigFile({
          targetDir: apiStorageState.directoryToken,
          fileName: API_CONFIG_FILE_NAME,
        });
        if (prev?.content?.trim()) {
          const parsedPrev = JSON.parse(prev.content);
          oldDomains = parsedPrev?.domains || (parsedPrev?.state ? { image: parsedPrev.state } : null);
        }
      } catch (_) { /* 无旧文件或读取失败，按当前值全量写 */ }
      const content = apiConfigFileContent(oldDomains);
      const result = await window.electronAPI.saveApiConfigFile({
        targetDir: apiStorageState.directoryToken,
        fileName: API_CONFIG_FILE_NAME,
        content,
      });
      if (result?.directoryName && result.directoryName !== apiStorageState.directoryName) {
        apiStorageState.directoryName = result.directoryName;
      }
      apiStorageState.lastSavedAt = new Date().toISOString();
      saveApiStorageState();
      renderApiStorageCard();
      setApiStorageStatus(
        `保存成功：已写入「${apiStorageState.directoryName || API_CONFIG_APP_DATA_DIR}」/${result?.fileName || API_CONFIG_FILE_NAME}`,
        false,
        !manual,
      );
      return true;
    } catch (error) {
      setApiStorageStatus(
        `保存失败：${error?.message || String(error)}`,
        true,
        false,
      );
      return false;
    } finally {
      apiStorageRuntime.writing = false;
      if (apiStorageRuntime.pending) {
        apiStorageRuntime.pending = false;
        scheduleApiStorageWrite(260);
      }
    }
  }

  // 文本/视频/语音补丁保存配置后的联动入口：确保图片态已加载再走同一防抖写入，
  // 未授权目录时静默跳过（与图片自身自动续写口径一致）。
  function requestConfigWrite() {
    if (!apiStorageState) apiStorageState = readApiStorageState();
    if (apiStorageState.mode !== "directory" || !apiStorageState.directoryToken) return;
    ensureProfileStateForStorage();
    scheduleApiStorageWrite();
  }

  function scheduleApiStorageWrite(delay = 500) {
    if (
      !apiStorageRuntime.profileLoaded ||
      !apiStorageState ||
      apiStorageState.mode !== "directory" ||
      !apiStorageState.directoryToken
    ) {
      return;
    }
    window.clearTimeout(apiStorageRuntime.timer);
    apiStorageRuntime.timer = window.setTimeout(() => {
      apiStorageRuntime.timer = null;
      void writeApiConfigToDirectory(false);
    }, delay);
  }

  async function chooseApiConfigDirectory(nextAction = "save") {
    if (!window.electronAPI?.pickApiConfigDirectory) {
      setApiStorageStatus("当前浏览器桥接不支持选择应用数据目录，请刷新页面后重试。", true);
      return;
    }
    let result;
    try {
      // Keep showDirectoryPicker in the original click call stack so Chrome/Edge
      // still treats this as a user-authorized directory selection.
      result = await window.electronAPI.pickApiConfigDirectory();
    } catch (error) {
      setApiStorageStatus(
        `选择应用数据目录失败：${error?.message || String(error)}`,
        true,
        false,
      );
      return;
    }
    if (!result?.token) {
      setApiStorageStatus("已取消选择应用数据目录，原来的保存位置没有改变。", false, false);
      return;
    }
    apiStorageState.mode = "directory";
    apiStorageState.directoryToken = result.token;
    apiStorageState.directoryName = result.name || API_CONFIG_APP_DATA_DIR;
    apiStorageState.lastRestoredAt = "";
    saveApiStorageState();
    renderApiStorageCard();
    if (nextAction === "restore") {
      await restoreApiConfigFromDirectory();
    } else {
      await writeApiConfigToDirectory(true);
    }
  }

  async function restoreApiConfigFromDirectory() {
    if (
      !apiStorageState?.directoryToken ||
      !window.electronAPI?.readApiConfigFile
    ) {
      setApiStorageStatus("请先选择应用数据目录。", true);
      return;
    }
    setApiStorageBusy("restore", "正在从本地 JSON 读取 API 配置…");
    try {
      const result = await window.electronAPI.readApiConfigFile({
        targetDir: apiStorageState.directoryToken,
        fileName: API_CONFIG_FILE_NAME,
      });
      if (!result?.content?.trim()) {
        throw new Error("配置文件为空");
      }
      if (result.content.length > 5 * 1024 * 1024) {
        throw new Error("配置文件超过 5 MB，已拒绝读取");
      }
      const parsed = JSON.parse(result.content);
      // v2 读 domains.image；旧 v1（state=图片态）与更早裸结构继续兼容。
      const domains = parsed?.domains || { image: parsed?.state || parsed };
      const restored = normalizeProfileState(
        domains.image,
        findNativeVendorCard(),
      );
      profileState = restored;
      apiStorageRuntime.profileLoaded = true;
      saveProfileState({ skipStorage: true });
      syncActiveToCanvas();
      renderManager(true);
      const restoredDomains = ["image"];
      const skippedDomains = [];
      CONFIG_DOMAIN_PATCHES.forEach(([key, globalName]) => {
        if (!domains[key]) return;
        const patch = window[globalName];
        if (patch && typeof patch.restoreFrom === "function" && patch.restoreFrom(domains[key])) {
          restoredDomains.push(key);
        } else {
          skippedDomains.push(key);
        }
      });
      // 恢复进来的域＝本浏览器从此拥有它们，标记 seen（之后清空保存会写空、不保留旧值）。
      restoredDomains.forEach((key) => markDomainSeen(key));
      apiStorageState.lastRestoredAt = new Date().toISOString();
      saveApiStorageState();
      renderApiStorageCard();
      const domainText = restoredDomains.join("/");
      const skipText = skippedDomains.length
        ? `；${skippedDomains.join("/")} 对应设置未加载，打开后再恢复一次`
        : "";
      setApiStorageStatus(
        `恢复成功：已从「${apiStorageState.directoryName || API_CONFIG_APP_DATA_DIR}」读取 ${domainText} 配置（图片 ${restored.profiles.length} 个）。${skipText}`,
        false,
        false,
      );
    } catch (error) {
      setApiStorageStatus(
        `恢复失败：${error?.message || String(error)}`,
        true,
        false,
      );
    } finally {
      clearApiStorageBusy();
    }
  }

  async function handleStorageAction(action) {
    if (!apiStorageState) apiStorageState = readApiStorageState();
    if (action === "mode-directory") {
      if (!apiStorageState.directoryToken) {
        await chooseApiConfigDirectory("save");
        return;
      }
      apiStorageState.mode = "directory";
      saveApiStorageState();
      renderApiStorageCard();
      await writeApiConfigToDirectory(true);
      return;
    }
    if (action === "choose-directory") {
      await chooseApiConfigDirectory("save");
      return;
    }
    if (action === "save") {
      if (!apiStorageState.directoryToken) {
        setApiStorageStatus(
          `正在打开目录选择窗口，请选择「${API_CONFIG_APP_DATA_DIR}」…`,
          false,
          false,
        );
        await chooseApiConfigDirectory("save");
        return;
      }
      setApiStorageBusy("save", "正在保存 API 配置到应用数据目录…");
      try {
        await writeApiConfigToDirectory(true);
      } finally {
        clearApiStorageBusy();
      }
      return;
    }
    if (action === "restore") {
      if (!apiStorageState.directoryToken) {
        setApiStorageStatus(
          `正在打开目录选择窗口，请选择「${API_CONFIG_APP_DATA_DIR}」…`,
          false,
          false,
        );
        await chooseApiConfigDirectory("restore");
        return;
      }
      await restoreApiConfigFromDirectory();
    }
  }

  // 与文本/视频 API 保持一致：列表只展示图片模型，不再把视频/文本/embedding 一起摊出来。
  // 安全阀：个别第三方（图片模型命名特殊、正则一个都没命中）退回展示全部，避免可用模型被隐藏。
  function imageModelCandidates(models) {
    const images = models.filter(isImageModel);
    return images.length ? images : models;
  }

  function listableModels(profile) {
    return imageModelCandidates(profile.modelCatalog);
  }

  function modelHost(base) {
    try {
      return new URL(base).host;
    } catch {
      return String(base || "");
    }
  }

  // 模型行的附加信息：单价来自「用量统计」的可编辑价目表，分辨率/能力/积分来自本地规格快照。
  // 两者都是**平台控制台抄录**（上游 /v1/models 不返回），查不到就什么都不加——显示裸名，绝不猜。
  function modelInfoLookup(host) {
    const usage = window.__MS_USAGE__;
    if (!host || !usage?.matchPrice) return () => null;
    let prices = [];
    try {
      prices = usage.prices() || [];
    } catch {
      return () => null;
    }
    const openlux = /openlux/i.test(host);
    return (model) => {
      let price = null;
      let spec = null;
      let group = "";
      try {
        price = usage.matchPrice(host, model, prices);
      } catch { /* 价目表异常只丢单价，不影响勾选 */ }
      try {
        // 云雾分辨率不在 grsai 规格表里：按当前计价分组现取 gres（描述点名才显，不编）；
        // 单价也要标出它属于哪个分组（云雾同模型多组差价近 10 倍，光显一个数说不清是啥价）。
        // 模型不支持所选组时价已静默回落最低组——组名标的是回落组，另加「不支持」警示。
        if (openlux) {
          spec = { res: usage.yunwuRes?.(model) || "" };
          group = usage.yunwuPriceGroup?.(model) || "";
          if (group && usage.yunwuSupports && !usage.yunwuSupports(model)) group = `${group}·不支持所选组`;
        } else {
          spec = usage.modelSpec?.(host, model) || null;
        }
      } catch { /* 同上 */ }
      return price || spec?.res ? { price, spec, group } : null;
    };
  }

  // 「Key 开通分组」勾选：云雾公开价目表列全平台分组，个人 Key 通常只开通其中几个。
  // 默认按 Key 拉到的模型反推（见 seedKeyedGroups / fetchModelCatalog）；手动勾选写 MINE_KEY 覆盖。
  // 只影响云雾单价/分辨率的估算口径，不改真实路由。模型若一条勾选分组都不沾 → 显裸名不猜价（见 unit/priceRows 的 null 约定）。
  // details 的展开态存模块变量，随分区重渲染保留（选组/勾组都会重渲染整块）。
  let yunwuMineOpen = false;

  // Key 开通分组：首选云雾计费接口（`/v1/dashboard/billing/subscription` 带 Key，返回体
  // `group` 逗号串＝令牌真实开通组，精确非推断），接口不可用才退回按 /v1/models 模型反推。
  // 结果写 KEYED_KEY（带来源标记）＝硬上限；手动勾选（MINE_KEY）只能在范围内收窄，压不住也放不开它。
  const keyGroupsRuntime = { timer: null, attempted: new Map(), inflight: new Set() };
  async function refreshKeyGroups(profile, fallbackModels) {
    const YW = window.__MS_YUNWU__;
    if (!YW?.billingGroups || !profile) return;
    if (keyGroupsRuntime.inflight.has(profile.id)) return;
    keyGroupsRuntime.inflight.add(profile.id);
    const apiKey = modelFetchKey(profile);
    const base = effectiveBase(profile);
    const signature = `${base}\n${apiKey}`;
    keyGroupsRuntime.attempted.set(profile.id, signature);
    const before = JSON.stringify(YW.readKeyed() || []);
    try {
      let groups = [];
      if (apiKey && base) {
        try {
          const response = await requestModelsUpstream(
            `${base}/v1/dashboard/billing/subscription`,
            { headers: { Accept: "application/json", Authorization: `Bearer ${apiKey}` }, credentials: "omit" },
          );
          if (response.ok) {
            const payload = await response.json().catch(() => null);
            groups = YW.billingGroups(payload?.group);
          }
        } catch { /* 接口失败退回模型反推 */ }
      }
      if (groups.length) {
        YW.writeKeyed(groups, "billing");
      } else if (YW.detectGroups) {
        const models = Array.isArray(fallbackModels) ? fallbackModels : profile.modelCatalog;
        const detected = YW.detectGroups(models);
        if (detected.length) YW.writeKeyed(detected, "detect");
        else if (YW.keyedSource?.() === "detect") localStorage.removeItem(YW.KEYED_KEY);
      }
      if (JSON.stringify(YW.readKeyed() || []) !== before) {
        window.dispatchEvent(new Event("manshiguang:yunwu-group"));
      }
    } finally {
      keyGroupsRuntime.inflight.delete(profile.id);
    }
  }

  // Key/Base URL 改动后防抖重查开通分组（billing 结果只属于查询时那个 Key，换 Key 必须重查）。
  function scheduleKeyGroups(profile, delay = MODEL_FETCH_DEBOUNCE_MS) {
    if (!profile?.builtin || !window.__MS_YUNWU__) return;
    const base = effectiveBase(profile);
    if (!base || !modelFetchKey(profile)) return;
    if (keyGroupsRuntime.attempted.get(profile.id) === `${base}\n${modelFetchKey(profile)}`) return;
    if (keyGroupsRuntime.timer) window.clearTimeout(keyGroupsRuntime.timer);
    keyGroupsRuntime.timer = window.setTimeout(() => {
      keyGroupsRuntime.timer = null;
      const current = profileState?.profiles?.find((item) => item.id === profile.id);
      if (!current) return;
      const currentSig = `${effectiveBase(current)}\n${modelFetchKey(current)}`;
      if (keyGroupsRuntime.attempted.get(current.id) === currentSig) return;
      refreshKeyGroups(current);
    }, delay);
  }

  // 进页面就补一次精确识别（billing）。**老用户 profileState 由存储卡路径先设好，
  // renderManager 的首次分支根本不跑**——所以此函数在每次 renderManager 都调用（自身幂等）：
  // 已有 billing 结果、或本轮已对该 Key 试过（attempted 签名）就直接返回，不会反复发请求。
  function seedKeyedGroups() {
    const YW = window.__MS_YUNWU__;
    if (!YW?.billingGroups) return;
    if (YW.keyedSource?.() === "billing") return;
    const builtin = profileState?.profiles?.find((item) => item.id === BUILTIN_ID);
    if (!builtin) return;
    // 无 Key 时不发请求；有缓存模型列表先反推顶上，有 Key 再走 billing 覆盖。
    if (!modelFetchKey(builtin)) {
      if (!YW.readKeyed()) {
        const detected = YW.detectGroups?.(builtin.modelCatalog) || [];
        if (detected.length) YW.writeKeyed(detected, "detect");
      }
      return;
    }
    const signature = `${effectiveBase(builtin)}\n${modelFetchKey(builtin)}`;
    if (keyGroupsRuntime.attempted.get(builtin.id) === signature) return;
    refreshKeyGroups(builtin);
  }
  function renderMinePanel(YW) {
    const shown = YW.myGroups();
    const source = YW.mineSource ? YW.mineSource() : "all";
    // 硬上限＝Key 开通范围（billing/detect），没识别到才退回全平台。勾选只在这个范围内收窄。
    const ceiling = YW.ceilingGroups ? YW.ceilingGroups() : YW.GROUPS.slice();
    const chips = ceiling.map((g) => {
      const on = shown.includes(g);
      return `<label class="ms-yunwu-mine__chip${on ? " is-on" : ""}">
        <input type="checkbox" data-ms-action="yunwu-mine" data-ms-group="${escapeHtml(g)}" ${on ? "checked" : ""} />
        <span>${escapeHtml(g)}</span><em>${YW.groupCount(g)}</em>
      </label>`;
    }).join("");
    const narrowed = source === "manual";
    const headBase = {
      billing: `你的 Key 开通 ${ceiling.length} 个分组（计费接口，精确）`,
      key: `按你的 Key 拉到的模型识别 ${ceiling.length} 个分组`,
      detect: `按你的 Key 拉到的模型识别 ${ceiling.length} 个分组`,
      all: "未识别到分组 · 暂按全平台计",
    }[narrowed ? (YW.keyedSource?.() || "all") : source] || `已选 ${shown.length} 个分组`;
    const head = narrowed ? `${headBase}，已手动收窄到 ${shown.length} 个` : headBase;
    const tip = {
      billing: "下面就是云雾计费接口返回的、该 Key 真实开通的分组（不是推断）——没开通的组进不了下拉，也不在这里出现。想只看其中几个可取消勾选（只减不增），点「恢复全部」改回全用。",
      key: "计费接口没取到，暂按该 Key 拉到的模型反推（属推断）：某组一个模型都没出现才判没开通；共享同批模型的组（如 Gpt-Image-1/2/3）接口分不出，会一并保留。想只看其中几个可取消勾选，点「恢复全部」改回全用。",
      detect: "计费接口没取到，暂按该 Key 拉到的模型反推（属推断）：某组一个模型都没出现才判没开通；共享同批模型的组（如 Gpt-Image-1/2/3）接口分不出，会一并保留。想只看其中几个可取消勾选，点「恢复全部」改回全用。",
      all: "填好云雾 API 密钥后会自动按该 Key 开通的分组识别；在此之前先按全平台分组，可在此取消勾选只看其中几个。",
    }[narrowed ? (YW.keyedSource?.() || "all") : source] || "";
    return `
      <details class="ms-yunwu-mine"${yunwuMineOpen ? " open" : ""}>
        <summary data-ms-action="yunwu-mine-toggle">计价分组范围：${escapeHtml(head)}</summary>
        <p class="ms-yunwu-mine__tip">${tip} 取消勾选的组进不了上方下拉、也不参与「智能」档最低组估算；模型若一条勾选组都不沾则显裸名不猜价。数字＝该组在全平台支持的模型数。</p>
        <div class="ms-yunwu-mine__chips">${chips}</div>
        <div class="ms-yunwu-mine__actions">
          <button type="button" class="ms-api-models__button" data-ms-action="yunwu-mine-auto">恢复全部</button>
          <button type="button" class="ms-api-models__button" data-ms-action="yunwu-mine-none">全不选</button>
        </div>
      </details>`;
  }

  // 「只看该组支持的模型」开关（跨浏览器记忆，独立于分组本身）：显式分组时把模型列表折叠到价目表点名支持该组的模型。
  const YUNWU_FILTER_KEY = "manshiguang:canvas-yunwu-list-filter";
  // 默认开（无键＝true）：选了具体分组就自动折叠到该组支持的模型，想全看手动关（关态记 "0"）。
  function readYunwuListFilter() {
    try { return localStorage.getItem(YUNWU_FILTER_KEY) !== "0"; } catch { return true; }
  }
  function writeYunwuListFilter(on) {
    try { localStorage.setItem(YUNWU_FILTER_KEY, on ? "1" : "0"); } catch { /* 存不下只影响记忆 */ }
  }
  function visibleModelsFor(profile, models) {
    const YW = window.__MS_YUNWU__;
    const usage = window.__MS_USAGE__;
    if (!profile?.builtin || !YW) return models;
    const g = String(usage?.yunwuGroup?.() || "");
    if (!g || g === YW.AUTO || !readYunwuListFilter()) return models;
    return models.filter((m) => YW.inGroup(m, g));
  }

  // 两态勾选（对齐 ComfyUI 工作流列表 / text/video/voice 补丁）：selected＝已登记，
  // enabled＝selected−disabled 才进节点下拉与接管；disabled 缺省＝全启用，旧数据零迁移。
  function enabledImageModels(profile) {
    const selectable = new Set(listableModels(profile));
    const disabled = new Set(uniqueStringList(profile.disabledModels));
    return uniqueStringList(profile.selectedModels).filter(
      (model) => selectable.has(model) && !disabled.has(model),
    );
  }

  // 「模型名」框失效收口（图片域比其余三域保守：历史上勾选变化从不回写该框——
  // 云雾卡空框＝走内置预设映射，自动填充会凭空开启接管）。只把「∈已勾选但刚被禁用」的
  // 现值重挑到首个启用项（无则清空）；空框与集外手输值一律不碰。
  function syncImageModelField(profile) {
    const enabled = enabledImageModels(profile);
    if (!profile.imageModel || enabled.includes(profile.imageModel)) return;
    const checked = new Set(uniqueStringList(profile.selectedModels));
    if (checked.has(profile.imageModel)) {
      profile.imageModel = enabled[0] || "";
    }
  }

  function renderModelSection(profile) {
    const loading = modelRuntime.loading.has(profile.id);
    const models = listableModels(profile);
    const selectable = new Set(models);
    const selected = new Set(profile.selectedModels.filter((model) => selectable.has(model)));
    const disabled = new Set(uniqueStringList(profile.disabledModels));
    const sourceChanged = Boolean(
      profile.modelsBaseUrl &&
      effectiveBase(profile) !== profile.modelsBaseUrl,
    );
    const infoOf = modelInfoLookup(modelHost(effectiveBase(profile)));
    const usage = window.__MS_USAGE__;
    const YW = window.__MS_YUNWU__;
    const groupNow = profile.builtin ? String(usage?.yunwuGroup?.() || "") : "";
    const filterActive = Boolean(profile.builtin && YW && groupNow && groupNow !== YW.AUTO && readYunwuListFilter());
    const visible = visibleModelsFor(profile, models);
    const hiddenCount = models.length - visible.length;
    let hasInfo = false;
    const rows = visible.map((model) => {
      const image = isImageModel(model);
      const info = infoOf(model);
      if (info) hasInfo = true;
      const credits = Number(info?.spec?.credits);
      const meta = [];
      if (info?.group) meta.push({ cls: "is-group", text: info.group });
      if (info?.price) meta.push({ cls: "is-price", text: `${info.price.unit}${info.price.label}` });
      if (info?.spec?.res) meta.push({ cls: "is-res", text: info.spec.res });
      if (Number.isFinite(credits) && credits > 0) {
        meta.push({ cls: "", text: `${credits.toLocaleString("zh-CN")}积分` });
      }
      const chips = meta.map(
        (m) => `<span class="ms-api-model__chip${m.cls ? " " + m.cls : ""}">${escapeHtml(m.text)}</span>`,
      );
      const title = [model, info?.spec?.note].filter(Boolean).join("\n");
      // 行模板与勾选/启用态无关：初值全空态，渲染后由 syncModelSelectionUi 增量补写
      return `
        <label class="ms-api-model" title="${escapeHtml(title)}">
          <input type="checkbox" data-ms-model="${escapeHtml(model)}" />
          <span class="ms-api-model__main">
            <span class="ms-api-model__name">${escapeHtml(model)}</span>
            ${chips.length ? `<span class="ms-api-model__chips">${chips.join("")}</span>` : ""}
          </span>
          <button type="button" class="ms-api-model__toggle" data-ms-action="model-toggle" data-ms-model-toggle="${escapeHtml(model)}" hidden>启用</button>
          <span class="ms-api-model__tag${image ? " is-image" : ""}">${image ? "图片" : "其他"}</span>
        </label>
      `;
    }).join("");
    const groupRow = profile.builtin && usage?.yunwuGroupOptions
      ? `
      <div class="ms-api-models__group">
        <label for="ms-yunwu-card-group">计价分组</label>
        <select id="ms-yunwu-card-group" class="ms-api-models__group-select" data-ms-action="yunwu-group">
          ${usage.yunwuGroupOptions(usage.yunwuGroup())}
        </select>
        <label class="ms-api-models__group-filter" title="${groupNow && groupNow !== YW?.AUTO ? "只列价目表点名支持该分组的模型（未收录的也隐藏）" : "选具体分组后可用；智能路由档不折叠"}">
          <input type="checkbox" data-ms-action="yunwu-list-filter" ${filterActive ? "checked" : ""} ${groupNow && groupNow !== YW?.AUTO ? "" : "disabled"} />
          <span>只看该组支持的模型</span>
        </label>
        ${YW ? renderMinePanel(YW) : ""}
        <span class="ms-api-models__group-hint">切档后下方列表的单价与分辨率同步重算（分组价＝牌价×倍率×6.7，留 3 位小数）。只改估算口径，不改实际路由。</span>
      </div>`
      : "";
    return `
      <div class="ms-api-models__toolbar">
        <div class="ms-api-models__heading">
          <span class="ms-api-models__title">模型列表</span>
          <span class="ms-api-models__count"></span>
          <span class="ms-api-models__time" data-ms-model-time hidden></span>
        </div>
        <div class="ms-api-models__actions">
          <button type="button" class="ms-api-models__button ms-api-models__button--primary" data-ms-action="models-refresh">拉取全部模型</button>
          <button type="button" class="ms-api-models__button ms-api-models__button--primary" data-ms-action="models-enable" title="把所有已勾选但未启用的模型一次性启用，进节点下拉并参与接管">启用所勾选</button>
          <button type="button" class="ms-api-models__button" data-ms-action="models-images">全选图片</button>
          <button type="button" class="ms-api-models__button" data-ms-action="models-clear">清空</button>
        </div>
      </div>
      ${groupRow}
      ${
        profile.builtin
          ? '<div class="ms-api-models__note">勾选只是登记；点行上「启用」或「启用所勾选」后才进画布节点下拉。云雾出图仍优先走内置预设映射，「模型名」框留空时不受这里启用集影响。</div>'
          : ""
      }
      ${sourceChanged ? '<div class="ms-api-models__note is-warning">接口地址已变更，请重新拉取该地址的模型。</div>' : ""}
      ${hasInfo ? (profile.builtin
        ? `<div class="ms-api-models__note">云雾单价与分辨率按上方「计价分组」实时算（牌价×倍率×6.7），数据抓自云雾公开定价页，会过期；描述没点名的模型显裸名。${filterActive ? `已按「${escapeHtml(groupNow)}」折叠：价目表未点名支持该组的 ${hiddenCount} 个模型不显示。` : ""}</div>`
        : '<div class="ms-api-models__note">单价与规格是平台控制台的本地抄录快照，会过期；悬停模型行看说明。可在「用量统计」里改价。</div>') : ""}
      ${profile.modelsError ? `<div class="ms-api-models__note is-error">拉取失败：${escapeHtml(profile.modelsError)}</div>` : ""}
      ${visible.length
        ? `<div class="ms-api-models__list">${rows}</div>`
        : `<div class="ms-api-models__empty">${
            filterActive && models.length
              ? `没有模型点名支持「${escapeHtml(groupNow)}」（价目表未收录该组的模型已隐藏）。关掉「只看该组支持的模型」看全部。`
              : loading
                ? "正在从平台拉取模型列表…"
                : "填写 API Key 与 Base URL 后会自动拉取；也可以点击「拉取全部模型」。"
          }</div>`}
    `;
  }

  function modelSectionFor(profileId) {
    const card = [...document.querySelectorAll("#" + ROOT_ID + " [data-profile-id]")]
      .find((item) => item.dataset.profileId === profileId);
    return card?.querySelector("[data-ms-model-section]") || null;
  }

  function captureModelScroll(target) {
    const section = target?.closest?.("[data-ms-model-section]");
    const card = section?.closest("[data-profile-id]");
    if (!section || !card) return null;
    return {
      profileId: card.dataset.profileId,
      listTop: section.querySelector(".ms-api-models__list")?.scrollTop || 0,
      modalTop:
        section.closest(".settings-modal__body")?.scrollTop ?? null,
    };
  }

  function restoreModelScroll(snapshot) {
    if (!snapshot) return;
    const modal = document.querySelector(".settings-modal__body");
    if (modal && snapshot.modalTop != null) modal.scrollTop = snapshot.modalTop;
    const list = modelSectionFor(snapshot.profileId)?.querySelector(
      ".ms-api-models__list",
    );
    if (list) list.scrollTop = snapshot.listTop;
  }

  function rememberModelScroll(event) {
    const checkbox =
      event.target?.closest?.("[data-ms-model]") ||
      event.target?.closest?.(".ms-api-model")?.querySelector("[data-ms-model]");
    if (!checkbox) return;
    modelScrollRuntime.pending = captureModelScroll(checkbox);
    checkbox.focus({ preventScroll: true });
  }

  function settleModelScroll(target) {
    if (!modelScrollRuntime.pending) {
      modelScrollRuntime.pending = captureModelScroll(target);
    }
    const snapshot = modelScrollRuntime.pending;
    if (!snapshot) return;
    const sequence = ++modelScrollRuntime.sequence;
    const apply = () => {
      if (sequence === modelScrollRuntime.sequence) restoreModelScroll(snapshot);
    };
    queueMicrotask(apply);
    window.requestAnimationFrame(() => {
      apply();
      window.requestAnimationFrame(apply);
    });
    [50, 180, 360].forEach((delay) => window.setTimeout(apply, delay));
    window.setTimeout(() => {
      if (sequence === modelScrollRuntime.sequence) {
        modelScrollRuntime.pending = null;
      }
    }, 430);
  }

  // 计价分组变了（本页任一入口 / 别的 tab 写键）：只重渲染云雾卡的模型列表分区。
  function refreshBuiltinModelSection() {
    refreshModelSection(BUILTIN_ID);
  }

  function refreshModelSection(profileId) {
    const profile = profileState?.profiles.find((item) => item.id === profileId);
    if (!profile) return;
    const section = modelSectionFor(profileId);
    if (!section) return;
    const snapshot = captureModelScroll(section);
    // 行模板不带勾选/启用态（防状态变化重写整表吞点击），渲染后立刻补一次增量同步
    section.innerHTML = renderModelSection(profile);
    restoreModelScroll(snapshot);
    syncModelSelectionUi(profileId);
    // 卡片整块重渲染会换掉模型名输入框：面板开着则收（旧引用已脱离文档），
    // 且新框由 model-combo 的 MutationObserver 重新增强。
    window.__MS_MODEL_COMBO__?.sync?.();
  }

  // 勾选/启用态一律增量写（同值不写防 observer 永动）；行节点不销毁——
  // 重写整表会让 mousedown/mouseup 跨重写踩到脱离节点、click 被吞（comfy 同款教训）。
  // 计数行唯一口径：renderModelSection 首帧与 syncModelSelectionUi 增量共用（两处算岔＝闪值）
  function modelsCountText(profile, visible) {
    const selected = new Set(uniqueStringList(profile.selectedModels));
    const disabled = new Set(uniqueStringList(profile.disabledModels));
    const visibleSelected = visible.filter((m) => selected.has(m)).length;
    const visibleEnabled = visible.filter((m) => selected.has(m) && !disabled.has(m)).length;
    const YW = window.__MS_YUNWU__;
    const usage = window.__MS_USAGE__;
    const groupNow = profile.builtin ? String(usage?.yunwuGroup?.() || "") : "";
    const filterActive = Boolean(profile.builtin && YW && groupNow && groupNow !== YW.AUTO && readYunwuListFilter());
    const all = listableModels(profile).length;
    const hiddenCount = all - visible.length;
    return `已勾选 ${visibleSelected} 个 · 已启用 ${visibleEnabled} 个 / 共 ${visible.length} 个${filterActive && hiddenCount ? `（另 ${hiddenCount} 个不支持所选组已隐藏）` : ""}`;
  }

  function syncModelSelectionUi(profileId) {
    const profile = profileState?.profiles.find((item) => item.id === profileId);
    if (!profile) return;
    const section = modelSectionFor(profileId);
    if (!section) return;
    const selectable = new Set(listableModels(profile));
    const selected = new Set(profile.selectedModels.filter((model) => selectable.has(model)));
    const disabled = new Set(uniqueStringList(profile.disabledModels));
    const visible = visibleModelsFor(profile, [...selectable]);
    const visibleSet = new Set(visible);
    section.querySelectorAll("[data-ms-model]").forEach((checkbox) => {
      const model = checkbox.dataset.msModel;
      const isChecked = selected.has(model);
      const off = disabled.has(model);
      if (checkbox.checked !== isChecked) checkbox.checked = isChecked;
      const row = checkbox.closest(".ms-api-model");
      if (!row || !visibleSet.has(model)) return;
      row.classList.toggle("is-selected", isChecked);
      row.classList.toggle("is-off", off);
      row.classList.toggle("is-current", model === profile.imageModel);
      const tag = row.querySelector(".ms-api-model__tag");
      if (tag) {
        tag.classList.toggle("is-selected", isChecked && !off);
        tag.classList.toggle("is-off", off);
        const nextTag = isChecked ? (off ? "已勾选" : "已启用") : (isImageModel(model) ? "图片" : "其他");
        if (tag.textContent !== nextTag) tag.textContent = nextTag;
      }
      const toggle = row.querySelector(".ms-api-model__toggle");
      if (toggle) {
        if (toggle.hidden === isChecked) toggle.hidden = !isChecked;
        const nextBtn = off ? "启用" : "禁用";
        if (toggle.textContent !== nextBtn) toggle.textContent = nextBtn;
        const nextTitle = off ? "启用：进节点下拉并参与接管" : "停用：保留勾选记录，但不进下拉、不参与接管";
        if (toggle.title !== nextTitle) toggle.title = nextTitle;
      }
    });
    const modelInput = section.querySelector('[data-ms-field="imageModel"]');
    if (modelInput && modelInput !== document.activeElement && modelInput.value !== (profile.imageModel || "")) {
      modelInput.value = profile.imageModel || "";
    }
    const count = section.querySelector(".ms-api-models__count");
    if (count) {
      const nextCount = modelsCountText(profile, visible);
      if (count.textContent !== nextCount) count.textContent = nextCount;
    }
    const time = section.querySelector("[data-ms-model-time]");
    if (time) {
      const timeText = profile.modelsFetchedAt
        ? `最近拉取 ${new Date(profile.modelsFetchedAt).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" })}`
        : "";
      if (time.textContent !== timeText) time.textContent = timeText;
      if (time.hidden === Boolean(timeText)) time.hidden = !timeText;
    }
    const loading = modelRuntime.loading.has(profile.id);
    const refreshButton = section.querySelector('[data-ms-action="models-refresh"]');
    if (refreshButton) {
      if (refreshButton.disabled !== loading) refreshButton.disabled = loading;
      const nextText = loading ? "拉取中…" : "拉取全部模型";
      if (refreshButton.textContent !== nextText) refreshButton.textContent = nextText;
    }
    const imagesButton = section.querySelector('[data-ms-action="models-images"]');
    if (imagesButton && imagesButton.disabled !== !(selectable.size && !loading)) imagesButton.disabled = !(selectable.size && !loading);
    const clearButton = section.querySelector('[data-ms-action="models-clear"]');
    if (clearButton && clearButton.disabled !== (selected.size === 0)) clearButton.disabled = selected.size === 0;
    const enableButton = section.querySelector('[data-ms-action="models-enable"]');
    if (enableButton) {
      const pending = visible.some((m) => selected.has(m) && disabled.has(m));
      if (enableButton.disabled === pending) enableButton.disabled = !pending;
    }
  }

  function extractModelIds(payload) {
    const raw = Array.isArray(payload)
      ? payload
      : Array.isArray(payload?.data)
        ? payload.data
        : Array.isArray(payload?.models)
          ? payload.models
          : [];
    return uniqueStringList(
      raw.map((item) =>
        typeof item === "string"
          ? item
          : item?.id || item?.name || item?.model || "",
      ),
    );
  }

  // 与文本/视频 API 保持一致：云雾卡 Base URL 留空时回落到默认云雾地址。
  function effectiveBase(profile) {
    return normalizeBaseUrl(profile.baseUrl) || (profile.builtin ? normalizeBaseUrl(DEFAULT_BASE_URL) : "");
  }

  // 与文本/视频 API 保持一致：优先取该卡自己的 Key，云雾卡再回退到画布原生 vendor 配置，
  // 拿到 Key 才发请求（不带 token 时平台返回的是公开全部模型，而不是该 Key 可用的模型）。
  function modelFetchKey(profile) {
    const key = String(profile.apiKey || "").trim();
    if (key) return key;
    if (!profile.builtin) return "";
    try {
      const raw = window.localStorage.getItem(CANVAS_SETTINGS_KEY);
      const persisted = raw ? JSON.parse(raw) : null;
      return String(persisted?.state?.vendorConfigs?.[BUILTIN_ID]?.apiKey || "").trim();
    } catch {
      return "";
    }
  }

  // 浏览器直连常被 CORS 拦掉，失败时改走 server.py 的 /__textapi/ 转发（与文本/视频 API 同一通道）。
  async function requestModelsUpstream(url, init) {
    let directError = null;
    try {
      return await fetch(url, init);
    } catch (error) {
      directError = error;
    }
    const proxied = `/__textapi/proxy?url=${encodeURIComponent(url)}`;
    let response;
    try {
      response = await fetch(proxied, { ...init, mode: "same-origin" });
    } catch (proxyError) {
      throw new Error(
        `请求失败：${directError?.message || directError}；本机转发同样失败（${
          proxyError?.message || proxyError
        }），请确认 start.bat 已启动。`,
      );
    }
    if (response.status === 404) {
      const text = await response.clone().text().catch(() => "");
      if (text.includes("接口不存在")) {
        throw new Error("本机 server.py 还是旧版本，未包含 API 转发接口，请重启 start.bat 后再试。");
      }
    }
    return response;
  }

  async function fetchModelCatalog(profile, force = false, manual = false) {
    const base = effectiveBase(profile);
    if (!base) {
      if (manual) showStatus("请先填写 Base URL，再拉取模型。", true);
      return;
    }
    const apiKey = modelFetchKey(profile);
    if (!apiKey) {
      if (manual) showStatus("请先填写 API 密钥，再拉取模型；不带密钥只能拿到平台公开的全部模型。", true);
      return;
    }
    if (modelRuntime.loading.has(profile.id)) return;
    if (!force && profile.modelsFetchedAt && profile.modelsBaseUrl === base) return;
    modelRuntime.loading.add(profile.id);
    profile.modelsError = "";
    saveProfileState();
    refreshModelSection(profile.id);

    try {
      const headers = { Accept: "application/json", Authorization: `Bearer ${apiKey}` };
      const candidates = [`${base}/v1/models`, `${base}/models`];
      let models = [];
      let lastStatus = 0;
      for (let index = 0; index < candidates.length; index += 1) {
        const response = await requestModelsUpstream(candidates[index], { headers, credentials: "omit" });
        lastStatus = response.status;
        if (!response.ok) {
          if (response.status === 404 && index < candidates.length - 1) continue;
          throw new Error(`HTTP ${response.status} ${response.statusText || ""}`.trim());
        }
        models = extractModelIds(await response.json());
        if (!models.length) throw new Error("平台返回的模型列表为空");
        break;
      }
      if (!models.length) throw new Error(`未找到模型接口（HTTP ${lastStatus || "未知"}）`);

      const sourceChanged = profile.modelsBaseUrl !== base;
      const previous = new Set(profile.selectedModels);
      const retained = models.filter((model) => previous.has(model));
      profile.modelCatalog = models;
      // 云雾：优先按计费接口精确识别该 Key 开通的计价分组，拿不到才用这次拉到的模型反推兜底
      // （手动勾选优先）。refreshKeyGroups 内部变了才广播。
      const keyGroupsTask =
        profile.builtin && window.__MS_YUNWU__ ? refreshKeyGroups(profile, models) : null;
      profile.selectedModels =
        !profile.modelsFetchedAt || sourceChanged
          ? imageModelCandidates(models)
          : retained;
      // 首轮/换址的自动勾选＝登记未启用（与手动勾选同口径）；保留旧勾选时 disabled 裁剪到 ⊆ selected
      profile.disabledModels =
        !profile.modelsFetchedAt || sourceChanged
          ? [...profile.selectedModels]
          : uniqueStringList(profile.disabledModels).filter((m) => profile.selectedModels.includes(m));
      // 模型名框里的值若已不在新列表，清空交回勾选兜底（同 text-api-patch）
      if (profile.imageModel && !models.includes(profile.imageModel)) profile.imageModel = "";
      profile.modelsFetchedAt = Date.now();
      profile.modelsBaseUrl = base;
      profile.modelsError = "";
      saveProfileState();
      refreshModelSection(profile.id);
      if (manual) {
        if (keyGroupsTask) await keyGroupsTask.catch(() => {});
        const YWm = window.__MS_YUNWU__;
        const keyed = YWm?.readKeyed?.();
        const src = YWm?.keyedSource?.();
        const tail = keyed
          ? `${src === "billing" ? "按该 Key 开通" : "按模型反推该 Key 可用"} ${keyed.length} 个计价分组（${keyed.join("、")}），已用于下方估价。`
          : "未能识别该 Key 的计价分组，暂按全平台分组估价。";
        showStatus(`已拉取 ${models.length} 个模型，并默认登记（未启用）其中 ${profile.selectedModels.length} 个图片模型；点「启用所勾选」后才进节点下拉。${tail}`);
      }
    } catch (error) {
      profile.modelsError = error?.message || String(error);
      saveProfileState();
      refreshModelSection(profile.id);
      if (manual) showStatus(`拉取模型失败：${profile.modelsError}`, true);
    } finally {
      modelRuntime.loading.delete(profile.id);
      refreshModelSection(profile.id);
    }
  }

  function scheduleAutoFetch(profile, delay = MODEL_FETCH_DEBOUNCE_MS) {
    if (!profile) return;
    const base = effectiveBase(profile);
    if (!base) return;
    if (!modelFetchKey(profile)) return;
    if (profile.modelsFetchedAt && profile.modelsBaseUrl === base) return;
    const previousTimer = modelRuntime.timers.get(profile.id);
    if (previousTimer) window.clearTimeout(previousTimer);
    const timer = window.setTimeout(() => {
      modelRuntime.timers.delete(profile.id);
      const current = profileState?.profiles.find((item) => item.id === profile.id);
      if (!current) return;
      const currentBase = effectiveBase(current);
      if (!currentBase || (current.modelsFetchedAt && current.modelsBaseUrl === currentBase)) return;
      const signature = `${currentBase}\n${modelFetchKey(current)}`;
      if (modelRuntime.attempted.get(current.id) === signature) return;
      modelRuntime.attempted.set(current.id, signature);
      fetchModelCatalog(current, false, false);
    }, delay);
    modelRuntime.timers.set(profile.id, timer);
  }

  function renderProfileCard(profile, isActive) {
    const badge = profile.builtin ? "内置兼容" : "第三方";
    const canApply = Boolean(profile.applyUrl.trim());
    const defaultBaseUrl = profile.builtin ? DEFAULT_BASE_URL : "";
    return `
      <article class="ms-api-card${isActive ? " is-active" : ""}" data-profile-id="${escapeHtml(profile.id)}">
        <div class="ms-api-card__header">
          <div class="ms-api-card__identity">
            <span class="ms-api-card__icon" aria-hidden="true">☁</span>
            <span class="ms-api-card__name">${escapeHtml(profile.name)}</span>
            <span class="ms-api-card__badge">${badge}</span>
          </div>
          <div class="ms-api-card__actions">
            <button
              type="button"
              class="ms-api-card__button ms-api-card__button--apply"
              data-ms-action="apply"
              title="${canApply ? "打开申请地址" : "请先填写申请地址"}"
              ${canApply ? "" : "disabled"}
            >申请</button>
            <button
              type="button"
              class="ms-api-card__button ms-api-card__button--enable${isActive ? " is-active" : ""}"
              data-ms-action="enable"
              ${isActive ? "disabled" : ""}
            >${isActive ? "已启用" : "启用"}</button>
          </div>
        </div>
        <div class="ms-api-card__form">
          <label class="ms-api-card__field">
            <span class="ms-api-card__label">配置名称</span>
            <input class="ms-api-card__input" data-ms-field="name" value="${escapeHtml(profile.name)}" placeholder="例如：第三方 API A" />
          </label>
          <label class="ms-api-card__field">
            <span class="ms-api-card__label">申请地址（可选）</span>
            <input class="ms-api-card__input" data-ms-field="applyUrl" value="${escapeHtml(profile.applyUrl)}" placeholder="https://example.com/register" />
          </label>
          <div class="ms-api-card__field">
            <label class="ms-api-card__label" for="ms-api-key-${escapeHtml(profile.id)}">API 密钥</label>
            <span class="ms-api-card__secret">
              <input
                id="ms-api-key-${escapeHtml(profile.id)}"
                class="ms-api-card__input"
                data-ms-field="apiKey"
                type="password"
                autocomplete="off"
                value="${escapeHtml(profile.apiKey)}"
                placeholder="sk-..."
              />
              <button
                type="button"
                class="ms-api-card__secret-toggle"
                data-ms-action="toggle-secret"
                aria-label="显示 API 密钥"
                aria-pressed="false"
                title="显示 API 密钥"
              >
                <svg class="ms-api-card__secret-icon ms-api-card__secret-icon--show" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                  <path d="M2.5 12s3.43-6 9.5-6 9.5 6 9.5 6-3.43 6-9.5 6-9.5-6-9.5-6Z"></path>
                  <circle cx="12" cy="12" r="2.75"></circle>
                </svg>
                <svg class="ms-api-card__secret-icon ms-api-card__secret-icon--hide" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
                  <path d="M3 3l18 18"></path>
                  <path d="M10.6 6.2A10.9 10.9 0 0 1 12 6c6.07 0 9.5 6 9.5 6a17.8 17.8 0 0 1-3.1 3.8"></path>
                  <path d="M6.2 6.2C3.9 7.8 2.5 12 2.5 12s3.43 6 9.5 6c1.3 0 2.5-.28 3.55-.72"></path>
                  <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2"></path>
                </svg>
              </button>
            </span>
          </div>
          <label class="ms-api-card__field">
            <span class="ms-api-card__label">接口地址（Base URL）</span>
            <input class="ms-api-card__input" data-ms-field="baseUrl" value="${escapeHtml(profile.baseUrl)}" placeholder="${escapeHtml(defaultBaseUrl || "https://example.com/v1")}" />
          </label>
          <label class="ms-api-card__field">
            <span class="ms-api-card__label">模型名（${profile.builtin ? "云雾出图，留空走内置映射" : "出图默认，需在该卡勾选才生效"}）</span>
            <input class="ms-api-card__input" data-ms-field="imageModel" value="${escapeHtml(profile.imageModel || "")}" placeholder="${profile.builtin ? "从下方模型列表选，或留空" : "例如 nano-banana / gpt-image-1"}" />
          </label>
          <div class="ms-api-card__hint ms-api-card__field--wide">
            ${
              profile.builtin
                ? `留空时使用云雾默认地址：${escapeHtml(DEFAULT_BASE_URL)}`
                : "第三方服务需兼容云雾 / OpenAI 风格接口；画布的模型请求会发往当前启用的 Base URL。"
            }
          </div>
          ${
            profile.builtin
              ? ""
              : '<button type="button" class="ms-api-card__remove" data-ms-action="remove">删除此配置</button>'
          }
        </div>
        <section class="ms-api-card__models" data-ms-model-section>${renderModelSection(profile)}</section>
      </article>
    `;
  }

  function renderManager(force = false) {
    renderQueued = false;
    installStyles();
    const nativeCard = findNativeVendorCard();
    if (!nativeCard) {
      document.getElementById(ROOT_ID)?.remove();
      return;
    }
    // 打字期间绝不重写整块（同 text-api）：否则敲一个字就换掉聚焦框、第二个字符落空。
    // 异步拉到模型的列表刷新走 refreshModelSection 就地更新，不经过这里。
    if (
      !force &&
      document.getElementById(ROOT_ID)?.contains(document.activeElement)
    ) {
      return;
    }
    if (!profileState) {
      // 云雾的 Key/Base URL 由 bundle 原生卡片持有，必须 hydrate 回 Profile，
      // 否则云雾卡永远拿不到 Key，「拉取全部模型」会被拦截或退化成公开全部模型。
      profileState = hydrateBuiltinProfileFromCanvas(loadProfileState(nativeCard));
      saveProfileState();
      syncActiveToCanvas();
      apiStorageRuntime.profileLoaded = true;
    }

    nativeCard.classList.add("ms-api-native-card");
    const list = nativeCard.parentElement;
    let root = document.getElementById(ROOT_ID);
    if (!root || root.parentElement !== list) {
      root = document.createElement("div");
      root.id = ROOT_ID;
      root.className = "ms-api-manager";
      list.insertBefore(root, nativeCard);
    }

    const active = activeProfile();
    const nextHtml = `
      <div class="ms-api-manager__toolbar">
        <div class="ms-api-manager__status">
          <span class="ms-api-manager__dot"></span>
          <span>当前启用：${escapeHtml(active?.name || "未配置")}</span>
        </div>
        <button type="button" class="ms-api-manager__add" data-ms-action="add">＋ 新增第三方 API</button>
      </div>
      <div class="ms-api-manager__message" role="status" aria-live="polite"></div>
      ${profileState.profiles
        .map((profile) =>
          renderProfileCard(profile, profile.id === profileState.activeId),
        )
        .join("")}
      <p class="ms-api-manager__footnote">
        同一时间只会启用一个配置。API Key 仅保存在当前浏览器的本地存储中；切换配置后，后续请求会立即使用新的 Key 与 Base URL。
      </p>
    `;
    if (force || root.__msRenderedHtml !== nextHtml || root.childElementCount === 0) {
      root.innerHTML = nextHtml;
      root.__msRenderedHtml = nextHtml;
      // 整卡重建后行模板是空态：逐卡补写勾选/启用状态（行内增量，不再重写列表）
      profileState.profiles.forEach((profile) => syncModelSelectionUi(profile.id));
    }
    updateSectionCopy(root);
    // 老用户走存储卡路径先设好 profileState，下面首次分支不跑——这里兜底触发一次精确识别。
    // seedKeyedGroups 自带「已有 billing 结果 / 本签名已试过」两道去重，反复渲染也只发一次请求。
    seedKeyedGroups();
    profileState.profiles.forEach((profile) => scheduleAutoFetch(profile, 250));
  }

  function renameApiSectionTitle() {
    const labels = [
      ...document.querySelectorAll(".settings-sidebar__item span"),
      ...document.querySelectorAll(".settings-section__header h3"),
    ];
    for (const label of labels) {
      const text = label.textContent?.trim();
      if (text !== NATIVE_API_SECTION_TITLE && text !== API_SECTION_TITLE) continue;
      if (label.textContent !== API_SECTION_TITLE) label.textContent = API_SECTION_TITLE;
    }
  }

  function updateSectionCopy(root) {
    const description = root
      ?.closest(".settings-section")
      ?.querySelector(".settings-section__header p");
    if (!description) return;
    const copy = "管理云雾与第三方 API 配置。启用一个配置后，画布请求会自动使用它的 API Key 和 Base URL；第三方模型可拉取、勾选后显示在画布中。";
    if (description.textContent !== copy) description.textContent = copy;
  }

  function ensureManagerMounted() {
    renderQueued = false;
    installStyles();
    const nativeCard = findNativeVendorCard();
    const root = document.getElementById(ROOT_ID);
    if (!nativeCard) {
      root?.remove();
      return;
    }
    nativeCard.classList.add("ms-api-native-card");
    if (root && root.parentElement === nativeCard.parentElement) {
      updateSectionCopy(root);
      return;
    }
    renderManager(true);
  }

  function queueRender() {
    if (renderQueued) return;
    renderQueued = true;
    window.requestAnimationFrame(() => {
      ensureApiStorageCard();
      decorateAssetDirectoryInput();
      decorateAssetDirectoryActions();
      renameApiSectionTitle();
      ensureManagerMounted();
    });
  }

  function profileCardFor(target) {
    const card = target.closest("[data-profile-id]");
    if (!card) return null;
    const id = card.dataset.profileId;
    const profile = profileState.profiles.find((item) => item.id === id);
    return profile ? { card, profile } : null;
  }

  async function openApplyUrl(url) {
    if (!url) {
      showStatus("请先填写申请地址。", true);
      return;
    }
    try {
      if (window.electronAPI?.openExternalUrl) {
        await window.electronAPI.openExternalUrl(url);
      } else {
        window.open(url, "_blank", "noopener,noreferrer");
      }
    } catch {
      showStatus("申请页面未能打开，请检查地址或浏览器弹窗权限。", true);
    }
  }

  function handleClick(event) {
    // 云雾卡「Key 开通分组」面板（展开态 / 全选 / 全不选）先走这里，命中即返回。
    if (handleMineClick(event)) return;
    const actionButton = event.target.closest("[data-ms-action]");
    if (!actionButton) return;
    const action = actionButton.dataset.msAction;
    const found = profileCardFor(actionButton);

    if (action === "add") {
      const index = profileState.profiles.filter((profile) => !profile.builtin).length + 1;
      const profile = {
        id: createId(),
        name: `第三方 API ${index}`,
        apiKey: "",
        baseUrl: "",
        applyUrl: "",
        builtin: false,
        imageModel: "",
        modelCatalog: [],
        selectedModels: [],
        disabledModels: [],
        modelsFetchedAt: 0,
        modelsError: "",
        modelsBaseUrl: "",
      };
      profileState.profiles.push(profile);
      saveProfileState();
      renderManager(true);
      showStatus(`已添加「${profile.name}」，填写后点击启用即可使用。`);
      return;
    }

    if (!found) return;
    const { profile } = found;

    if (action === "toggle-secret") {
      const input = actionButton
        .closest(".ms-api-card__field")
        ?.querySelector('[data-ms-field="apiKey"]');
      if (!input) return;
      const visible = input.type === "password";
      input.type = visible ? "text" : "password";
      actionButton.setAttribute("aria-pressed", String(visible));
      const label = visible ? "隐藏 API 密钥" : "显示 API 密钥";
      actionButton.setAttribute("aria-label", label);
      actionButton.title = label;
      return;
    }

    if (action === "models-refresh") {
      fetchModelCatalog(profile, true, true);
      return;
    }

    if (action === "models-images") {
      modelScrollRuntime.pending = captureModelScroll(actionButton);
      // 折叠生效时只勾「看得见」的（隐藏的未点名支持所选组，勾了反而对不上列表）
      // 全选＝全部登记但未启用（避免一键把整表塞进节点下拉），再点「启用所勾选」才生效
      profile.selectedModels = visibleModelsFor(profile, listableModels(profile));
      profile.disabledModels = [...profile.selectedModels];
      syncImageModelField(profile);
      saveProfileState();
      syncModelSelectionUi(profile.id);
      settleModelScroll(actionButton);
      showStatus(`已勾选 ${profile.selectedModels.length} 个图片模型；点「启用所勾选」后才进节点下拉。`);
      return;
    }

    if (action === "models-enable") {
      modelScrollRuntime.pending = captureModelScroll(actionButton);
      const selectable = new Set(profile.selectedModels);
      const pending = uniqueStringList(profile.disabledModels).filter((m) => selectable.has(m));
      if (!pending.length) return;
      profile.disabledModels = [];
      syncImageModelField(profile);
      saveProfileState();
      syncModelSelectionUi(profile.id);
      settleModelScroll(actionButton);
      showStatus(`已启用 ${pending.length} 个图片模型。`);
      return;
    }

    // 行内启用/禁用：钮在 label 内，拦下点击防连带翻转勾选框（删记录）
    if (action === "model-toggle") {
      event.preventDefault();
      event.stopPropagation();
      const model = actionButton.dataset.msModelToggle;
      if (!model) return;
      const disabled = new Set(uniqueStringList(profile.disabledModels));
      if (disabled.has(model)) disabled.delete(model);
      else if (profile.selectedModels.includes(model)) disabled.add(model);
      profile.disabledModels = [...disabled].filter((m) => profile.selectedModels.includes(m));
      syncImageModelField(profile);
      saveProfileState();
      syncModelSelectionUi(profile.id);
      showStatus(disabled.has(model) ? `已禁用「${model}」：保留勾选记录，不进下拉。` : `已启用「${model}」。`);
      return;
    }

    if (action === "models-clear") {
      modelScrollRuntime.pending = captureModelScroll(actionButton);
      profile.selectedModels = [];
      profile.disabledModels = [];
      syncImageModelField(profile);
      saveProfileState();
      syncModelSelectionUi(profile.id);
      settleModelScroll(actionButton);
      showStatus("已清空模型勾选，画布将不再显示该第三方配置的模型。");
      return;
    }

    if (action === "enable") {
      if (profileState.activeId === profile.id) return;
      profileState.activeId = profile.id;
      saveProfileState();
      syncActiveToCanvas();
      renderManager(true);
      showStatus(`已启用「${profile.name}」。`);
      return;
    }

    if (action === "apply") {
      openApplyUrl(profile.applyUrl.trim());
      return;
    }

    if (action === "remove" && !profile.builtin) {
      if (!window.confirm(`确认删除「${profile.name}」？`)) return;
      profileState.profiles = profileState.profiles.filter(
        (item) => item.id !== profile.id,
      );
      if (profileState.activeId === profile.id) {
        profileState.activeId = BUILTIN_ID;
        syncActiveToCanvas();
      }
      saveProfileState();
      renderManager(true);
      showStatus(`已删除「${profile.name}」。`);
    }
  }

  function handleStorageCardClick(event) {
    const target = event.target instanceof Element ? event.target : null;
    const storageButton = target?.closest("[data-ms-storage-action]");
    if (!storageButton?.closest(`#${STORAGE_CARD_ID}`)) return;
    event.preventDefault();
    event.stopPropagation();
    void handleStorageAction(storageButton.dataset.msStorageAction).catch((error) => {
      clearApiStorageBusy();
      setApiStorageStatus(
        `操作失败：${error?.message || String(error)}`,
        true,
        false,
      );
    });
  }

  function handleInput(event) {
    const field = event.target.closest("[data-ms-field]");
    if (!field) return;
    const found = profileCardFor(field);
    if (!found) return;
    const key = field.dataset.msField;
    if (!["name", "apiKey", "baseUrl", "applyUrl", "imageModel"].includes(key)) return;
    found.profile[key] = field.value;
    if (key === "name") {
      const nameElement = found.card.querySelector(".ms-api-card__name");
      if (nameElement) nameElement.textContent = field.value || "未命名 API";
      const statusElement = document.querySelector(
        `#${ROOT_ID} .ms-api-manager__status span:last-child`,
      );
      if (statusElement && profileState.activeId === found.profile.id) {
        statusElement.textContent = `当前启用：${field.value || "未命名 API"}`;
      }
    }
    if (key === "apiKey" || key === "baseUrl") {
      if (profileState.activeId === found.profile.id) syncActiveToCanvas();
    }
    if (key === "applyUrl") {
      const applyButton = found.card.querySelector('[data-ms-action="apply"]');
      if (applyButton) {
        applyButton.disabled = !field.value.trim();
        applyButton.title = field.value.trim()
          ? "打开申请地址"
          : "请先填写申请地址";
      }
    }
    saveProfileState();
    if (key === "apiKey" || key === "baseUrl") {
      scheduleAutoFetch(found.profile);
      scheduleKeyGroups(found.profile);
    }
  }

  // 云雾卡「Key 开通分组」面板的按钮：summary 展开态、全选/全不选。命中返回 true（由 handleClick 提前 return）。
  // `<summary>` 的原生展开（activation behavior）在 click 事件派发给监听器**之后**才跑，
  // 所以这里读到的 `details.open` 仍是旧值，取反即点完后的新态——记进模块变量让分区重渲染后保持展开
  // （toggle 事件不冒泡，委托不到，只能这样预判）。
  function handleMineClick(event) {
    const toggle = event.target.closest?.('[data-ms-action="yunwu-mine-toggle"]');
    if (toggle) {
      const details = toggle.closest("details");
      if (details) yunwuMineOpen = !details.open;
      return true;
    }
    const section = minePanel();
    if (event.target.closest?.('[data-ms-action="yunwu-mine-none"]')) {
      section?.querySelectorAll('[data-ms-action="yunwu-mine"]').forEach((box) => { box.checked = false; });
      applyMineGroups();
      return true;
    }
    if (event.target.closest?.('[data-ms-action="yunwu-mine-auto"]')) {
      // 恢复全部：清掉手动收窄，回到该 Key 开通的完整分组（billing 精确 > 模型反推；皆无＝按全部）。
      // 之前只拿到推断结果的，顺带重试一次计费接口。
      window.__MS_YUNWU__?.writeMine(null);
      const YW = window.__MS_YUNWU__;
      const builtin = profileState?.profiles?.find((item) => item.id === BUILTIN_ID);
      if (YW && builtin && YW.keyedSource?.() !== "billing" && modelFetchKey(builtin)) {
        refreshKeyGroups(builtin);
      }
      yunwuMineOpen = true;
      window.dispatchEvent(new Event("manshiguang:yunwu-group"));
      return true;
    }
    return false;
  }

  // 面板 DOM（云雾卡模型列表分区）；缺卡/缺分区时返回 null，调用方不得改动筛选。
  function minePanel() {
    if (!window.__MS_YUNWU__) return null;
    const section = modelSectionFor(BUILTIN_ID);
    return section?.querySelector(".ms-yunwu-mine") ? section : null;
  }

  // 读回勾选框状态 → 写 MINE_KEY（手动覆盖，原样存，含全勾/全不勾）→ 广播。
  // 不再把「全勾」当清键：清键＝恢复自动（见 yunwu-mine-auto），二者语义不同。
  function applyMineGroups() {
    const section = minePanel();
    if (!section) return;
    const YW = window.__MS_YUNWU__;
    const next = [...section.querySelectorAll('[data-ms-action="yunwu-mine"]')]
      .filter((box) => box.checked)
      .map((box) => box.dataset.msGroup);
    YW.writeMine(next);
    yunwuMineOpen = true;
    window.dispatchEvent(new Event("manshiguang:yunwu-group"));
    if (!next.length) showStatus("已取消全部分组：云雾模型显裸名不猜价。", true);
  }

  function handleChange(event) {
    // 云雾卡「模型列表」计价分组：落盘 + 重渲染该卡（行内单价/分辨率随档变）。
    const groupSelect = event.target.closest?.('[data-ms-action="yunwu-group"]');
    if (groupSelect) {
      // 落盘并广播；重渲染走下面的 manshiguang:yunwu-group 监听（与用量页/别的 tab 同一收口）。
      window.__MS_USAGE__?.yunwuSetGroup?.(groupSelect.value);
      return;
    }
    // 「Key 开通分组」单个勾选：change 时（checkbox 已翻转）重算并广播。
    if (event.target.closest?.('[data-ms-action="yunwu-mine"]')) {
      applyMineGroups();
      return;
    }
    // 「只看该组支持的模型」开关：记忆新值后重渲染云雾卡（列表折叠/展开）。
    if (event.target.closest?.('[data-ms-action="yunwu-list-filter"]')) {
      writeYunwuListFilter(Boolean(event.target.checked));
      refreshModelSection(BUILTIN_ID);
      return;
    }
    const checkbox = event.target.closest("[data-ms-model]");
    if (!checkbox) return;
    const found = profileCardFor(checkbox);
    if (!found) return;
    const allowed = new Set(listableModels(found.profile));
    const model = checkbox.dataset.msModel;
    const selected = new Set(
      found.profile.selectedModels.filter((item) => allowed.has(item)),
    );
    const disabled = new Set(uniqueStringList(found.profile.disabledModels));
    if (checkbox.checked) {
      selected.add(model);
      disabled.add(model); // 新勾选＝登记未启用（与 ComfyUI 工作流同口径）
    } else {
      selected.delete(model);
      disabled.delete(model); // 不变式：disabled ⊆ selected
    }
    found.profile.selectedModels = found.profile.modelCatalog.filter((item) =>
      allowed.has(item) && selected.has(item),
    );
    found.profile.disabledModels = [...disabled].filter((item) => selected.has(item));
    syncImageModelField(found.profile);
    saveProfileState();
    syncModelSelectionUi(found.profile.id);
    settleModelScroll(checkbox);
  }

  // model-combo-patch 用：返回该卡可选图片模型（all）与已启用（selected）——
  // selected 口径＝勾选集减 disabled（节点下拉/接管候选只列已启用，与 text/video/voice 一致）。
  window.__MS_API_PROFILES_PATCH__ = {
    version: "20261211-18",
    requestConfigWrite,
    modelChoices: (id) => {
      const profile = profileState?.profiles.find((item) => item.id === id);
      if (!profile) return { all: [], selected: [] };
      return {
        all: listableModels(profile),
        selected: enabledImageModels(profile),
      };
    },
    // model-patch 云雾节点下拉用：点选模型=写该卡「模型名」框（与设置页同一字段同一落盘），
    // 传空串＝清除接管、云雾回到内置预设映射。节点上选了就是要发它：同步补启用。
    setImageModel: (id, value) => {
      const profile = profileState?.profiles.find((item) => item.id === id);
      if (!profile) return false;
      profile.imageModel = String(value || "").trim();
      if (profile.imageModel && profile.selectedModels.includes(profile.imageModel)) {
        profile.disabledModels = uniqueStringList(profile.disabledModels).filter(
          (m) => m !== profile.imageModel,
        );
      }
      saveProfileState();
      renderManager(false);
      return true;
    },
  };

  function init() {
    installStyles();
    installAssetDirectoryBridgeWatch();
    refreshLocalFolderOpenAvailability();
    const root = document.getElementById("root") || document.documentElement;
    document.addEventListener("click", handleStorageCardClick, true);
    document.addEventListener("click", handleDirectoryInspectorClick, true);
    document.addEventListener("keydown", (event) => {
      if (event.key === "Escape") closeDirectoryInspector();
    });
    window.addEventListener("manshiguang:directory-inspected", (event) => {
      showDirectoryInspector(event.detail);
    });
    window.addEventListener("manshiguang:directory-opened", (event) => {
      showStatus(
        `已在 Windows 资源管理器中打开：${event.detail?.path || ASSET_DIRECTORY_DISPLAY_PATH}`,
      );
    });
    root.addEventListener("click", handleClick);
    root.addEventListener("input", handleInput);
    root.addEventListener("change", handleChange);
    root.addEventListener("pointerdown", rememberModelScroll, true);
    // 跨同源 frame 同步：画布与「设置」各自缓存 profileState（图片 API 管理器 UI）。
    // storage 事件只在「非写入方」frame 触发，重读不会回写、不 ping-pong；
    // 出图请求路径 model-patch 本就实时读 localStorage，这里只让管理器界面同步显示。
    window.addEventListener("storage", (event) => {
      const YW = window.__MS_YUNWU__;
      if (
        event.key === (YW?.GROUP_KEY || "manshiguang:canvas-yunwu-group") ||
        event.key === (YW?.MINE_KEY || "manshiguang:canvas-yunwu-groups") ||
        event.key === (YW?.KEYED_KEY || "manshiguang:canvas-yunwu-key-groups")
      ) {
        refreshBuiltinModelSection();
        return;
      }
      if (event.key !== PROFILES_KEY) return;
      profileState = loadProfileState(findNativeVendorCard());
      renderManager(true);
    });
    // 同页：用量页「云雾计价分组」下拉改了 → 云雾卡模型列表同步重算行内价/分辨率
    window.addEventListener("manshiguang:yunwu-group", refreshBuiltinModelSection);
    const observeTarget = document.body || document.documentElement;
    new MutationObserver(queueRender).observe(observeTarget, {
      childList: true,
      subtree: true,
    });
    queueRender();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init, { once: true });
  } else {
    init();
  }
})();
