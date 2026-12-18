import { v4 as uuidv4 } from "uuid";
import { derived, writable, type Readable, type Writable } from "svelte/store";
import { api, ApiError } from "../api";
import { configId, localConfigId } from "../configId";
import {
  LocalConfigSchema,
  type BaseConfig,
  type CloudConfig,
  type Config,
  type LocalConfig,
} from "../schemas";
import { parentIframeCommunication } from "../utils";

// The ids of the cloud configs the server found for a search, and the text
// it searched for.
export type CloudHits = { q: string; ids: Set<string> };

export interface ConfigManager {
  cancel(): void;
  configs: Readable<Config[]>;
  // True when the cloud list changed since it was loaded: the dot on Refresh.
  changed: Readable<boolean>;
  cloudHits: Readable<CloudHits | undefined>;
  refresh(): Promise<void>;
  searchCloud(q: string): void;
  // Asks for the state while the node is in view, and once a minute.
  watchState(node: HTMLElement): { destroy(): void };
  complete(config: Config): Promise<Config>;
  saveConfig(config: BaseConfig, createMissingConfigs: boolean): Promise<void>;
  uploadConfig(config: Config): Promise<void>;
  downloadConfig(config: Config): Promise<void>;
  copyConfig(config: Config): Promise<void>;
  deleteConfig(config: Config): Promise<void>;
  changeCloudVisibility(config: Config, visibility: boolean): Promise<void>;
  findLinkedConfig(linkId: string): Promise<Config | undefined>;
  getCurrentOwnerId(): string | undefined;
  getConfigCloudId(config: Config): string | undefined;
  hasLocalFile(config: Config): boolean;
  showConfigInFolder(config: Config): Promise<void>;
}

// The local files as the editor last sent them, shared by every manager,
// and the ids that more than one file holds.
let latestLocalConfigs: LocalConfig[] = [];
let duplicateIds = new Set<string>();
const localConfigsChangeListeners: Set<() => void> = new Set();

// The problems already reported, so a list sent again for another file's
// change does not repeat them. A problem that goes away and comes back is
// reported again.
let reportedProblems = new Set<string>();

function report(problems: string[]) {
  for (const problem of problems) {
    if (!reportedProblems.has(problem)) sendLog("fail", problem);
  }
  reportedProblems = new Set(problems);
}

function whyUnusable(entry: unknown, issue: string) {
  const id = (entry as { id?: unknown })?.id;
  return typeof id === "string" && id !== "" ? issue : "it has no id";
}

// Takes the list the editor sends. A file the element cannot use is skipped
// and named in the log, and the others load. Two files with one id are named
// in the log; the first is shown, and backup skips the id while both hold it.
export function updateLocalConfigs(entries: unknown[]) {
  const problems: string[] = [];
  const configs: LocalConfig[] = [];
  for (const entry of entries) {
    const parsed = LocalConfigSchema.safeParse(entry);
    if (parsed.success) {
      configs.push(parsed.data);
      continue;
    }
    const fileName = (entry as { fileName?: unknown })?.fileName;
    const issue = parsed.error.issues[0];
    problems.push(
      `Skipped the config file '${String(fileName ?? "without a name")}': ${whyUnusable(
        entry,
        `${issue.path.join(".") || "the file"} ${issue.message.toLowerCase()}`,
      )}.`,
    );
  }
  const holders = new Map<string, LocalConfig[]>();
  for (const config of configs) {
    const id = localConfigId(config);
    holders.set(id, [...(holders.get(id) ?? []), config]);
  }
  duplicateIds = new Set();
  for (const [id, files] of holders) {
    if (files.length < 2) continue;
    duplicateIds.add(id);
    const names = files.map((f) => `'${f.fileName}'`).join(" and ");
    problems.push(
      `The config files ${names} have the same id. Only '${files[0].fileName}' is shown, and neither is backed up. Saving the one shown gives it an id of its own.`,
    );
  }
  report(problems);
  latestLocalConfigs = configs;
  localConfigsChangeListeners.forEach((e) => e());
}

const STATE_INTERVAL_MS = 60_000;

// The fields of a config file, without what the client ignores: the old
// cloudId, owner and localId go with the next save (plan section 4.2).
function fileFields(config: BaseConfig): BaseConfig {
  return {
    id: config.id,
    name: config.name,
    description: config.description ?? "",
    type: config.type,
    configType: config.configType,
    configs: config.configs,
    version: config.version,
    virtualPath: config.virtualPath ?? "",
    displayName: config.displayName,
    files: config.files,
    createdAt: config.createdAt,
    modifiedAt: config.modifiedAt,
  };
}

function same(a: unknown, b: unknown) {
  if (a instanceof Date && b instanceof Date) {
    return a.getTime() === b.getTime();
  }
  if (typeof a === "object" && a !== null) {
    return JSON.stringify(a) === JSON.stringify(b);
  }
  return a === b;
}

function sendLog(type: "success" | "fail", message: string) {
  parentIframeCommunication({
    windowPostMessageName: "sendLogMessage",
    dataForParent: { type, message },
  });
}

function errorText(e: unknown) {
  if (e instanceof Error) return e.message;
  return String((e as { data?: unknown })?.data ?? e);
}

// Writes a config file through the editor. Never waits for the network.
async function writeFile(file: BaseConfig & { fileName?: string }) {
  await parentIframeCommunication({
    windowPostMessageName: "configImportCommunication",
    dataForParent: file,
  }).catch((e) => {
    throw new Error(String(e?.data ?? e));
  });
}

export function createConfigManager(observer: {
  next?: (configs: Config[]) => void;
}): ConfigManager {
  type Merged = { local?: LocalConfig; cloud?: CloudConfig };

  // The cloud list as last loaded, by id; entries are light.
  let cloud = new Map<string, CloudConfig>();
  // Complete cloud configs fetched so far, by id. One is current while its
  // updatedAt is not older than the list entry's.
  const details = new Map<string, CloudConfig>();
  let merged = new Map<string, Merged>();
  let items = new Map<string, Config>();

  const configs: Writable<Config[]> = writable();
  const listState = writable<string | undefined>(undefined);
  const latestState = writable<string | undefined>(undefined);
  const cloudHits = writable<CloudHits | undefined>(undefined);
  let listSeq = 0;
  let searchSeq = 0;
  let lastSearch = "";

  function currentDetail(id: string) {
    const detail = details.get(id);
    const entry = cloud.get(id);
    if (!detail) return undefined;
    if (entry && detail.updatedAt.getTime() < entry.updatedAt.getTime()) {
      return undefined;
    }
    return detail;
  }

  function toItem(id: string, { local, cloud: copy }: Merged): Config {
    const me = api.userId();
    if (local) {
      const { cloudId, fileName, owner, ...file } = local;
      return {
        ...file,
        id,
        owner: copy?.owner,
        ownerName: copy?.ownerName,
        featured: copy?.featured,
        public: copy?.public,
        updatedAt: copy?.updatedAt,
        isEditable: true,
        onComputer: true,
        inCloud: copy !== undefined,
        temporaryGraphPath: local.virtualPath,
        light: false,
      };
    }
    const config = currentDetail(id) ?? copy!;
    return {
      ...config,
      isEditable: me !== undefined && config.owner === me,
      onComputer: false,
      inCloud: true,
      temporaryGraphPath: config.virtualPath,
    };
  }

  // A local file and a cloud config with the same id are one item. Only the
  // user's own cloud copy joins a file; someone else's config with the same
  // id is left out while the file is there.
  function configsUpdated() {
    const me = api.userId();
    merged = new Map();
    for (const local of latestLocalConfigs) {
      const id = localConfigId(local);
      // The log names both files of a shared id; the first is shown.
      if (merged.has(id)) continue;
      merged.set(id, { local });
    }
    for (const copy of cloud.values()) {
      const entry = merged.get(copy.id);
      if (!entry) merged.set(copy.id, { cloud: copy });
      else if (me !== undefined && copy.owner === me) entry.cloud = copy;
    }
    items = new Map();
    for (const [id, entry] of merged) items.set(id, toItem(id, entry));
    const list = [...items.values()];
    observer.next?.(list);
    configs.set(list);
  }

  async function loadList() {
    const seq = ++listSeq;
    try {
      const list = await api.listConfigs();
      if (seq !== listSeq) return;
      cloud = new Map(list.configs.map((c) => [c.id, c]));
      listState.set(list.state);
      latestState.set(list.state);
      configsUpdated();
      // The hits of an active search were found in the old list: a config
      // that is new, or renamed to match, would stay hidden.
      if (lastSearch) searchCloud(lastSearch);
    } catch (e) {
      if (e instanceof ApiError && e.cancelled) return;
      console.warn("The cloud list could not be loaded.", e);
      throw e;
    }
  }

  function reload() {
    loadList().catch(() => {});
  }

  async function checkState() {
    try {
      latestState.set(await api.configState());
    } catch (e) {
      // The next check asks again.
    }
  }

  function watchState(node: HTMLElement) {
    let inView = false;
    let visible = document.visibilityState === "visible";
    let timer: ReturnType<typeof setInterval> | undefined;
    const update = () => {
      const watching = inView && visible;
      if (watching && timer === undefined) {
        checkState();
        timer = setInterval(checkState, STATE_INTERVAL_MS);
      } else if (!watching && timer !== undefined) {
        clearInterval(timer);
        timer = undefined;
      }
    };
    const observer = new IntersectionObserver((entries) => {
      inView = entries.some((e) => e.isIntersecting);
      update();
    });
    observer.observe(node);
    const onVisibility = () => {
      visible = document.visibilityState === "visible";
      update();
    };
    document.addEventListener("visibilitychange", onVisibility);
    return {
      destroy() {
        observer.disconnect();
        document.removeEventListener("visibilitychange", onVisibility);
        clearInterval(timer);
      },
    };
  }

  // Refresh: the cloud list again, and the editor re-reads the folder. Not
  // awaited: an editor that does not know the message never answers it.
  async function refresh() {
    parentIframeCommunication({
      windowPostMessageName: "refreshLocalConfigs",
      dataForParent: {},
    }).catch(() => {});
    await loadList();
  }

  // Cloud configs are searched by the server, local files in the client
  // (Filter.ts), with the same rules.
  function searchCloud(q: string) {
    const seq = ++searchSeq;
    lastSearch = q;
    if (!q) {
      cloudHits.set(undefined);
      return;
    }
    api
      .listConfigs({ q })
      .then((list) => {
        if (seq !== searchSeq) return;
        cloudHits.set({ q, ids: new Set(list.configs.map((c) => c.id)) });
      })
      .catch((e) => {
        if (!(e instanceof ApiError && e.cancelled)) {
          console.warn("Searching the cloud failed.", e);
        }
      });
  }

  async function fetchDetail(id: string) {
    const kept = currentDetail(id);
    if (kept) return kept;
    const detail = await api.getConfig(id);
    details.set(id, detail);
    return detail;
  }

  // A preset inside a profile has the id <profile id>#<element number>.
  function presetOf(profile: Config, config: Config): Config {
    const element = Number(config.id.split("#")[1]);
    const preset = (
      profile.configs as { controlElementNumber: number }[]
    )?.find((p) => p.controlElementNumber === element);
    return { ...config, configs: structuredClone(preset), light: false };
  }

  // The config with its description, payload and files: a local file is
  // complete already, a cloud config is fetched once and kept.
  async function complete(config: Config): Promise<Config> {
    if (!config.light) return config;
    if (config.id.includes("#")) {
      const parent = items.get(config.id.split("#")[0]);
      if (!parent) throw new Error(`'${config.name}' is no longer listed.`);
      return presetOf(await complete(parent), config);
    }
    await fetchDetail(config.id);
    configsUpdated();
    return items.get(config.id) ?? config;
  }

  // An edit made on a light item: the fields that differ from the item are
  // the edit, everything else comes from the complete config.
  function applyEdit(full: BaseConfig, edited: BaseConfig, item: Config) {
    const result: Record<string, unknown> = { ...full };
    for (const [key, value] of Object.entries(edited)) {
      if (!same(value, (item as Record<string, unknown>)[key])) {
        result[key] = value;
      }
    }
    return result as BaseConfig;
  }

  // Until the backup rule of the local folder replaces it, a save while
  // signed in sends the config to its cloud copy in the background, as
  // saving did before.
  function backup(config: BaseConfig) {
    api
      .putConfig(config.id, config)
      .then((saved) => {
        details.set(saved.id, saved);
        reload();
      })
      .catch((e) => {
        if (e instanceof ApiError && e.cancelled) return;
        sendLog("fail", `Backup of '${config.name}' failed. ${errorText(e)}`);
      });
  }

  // No user-facing message here: this is the atomic per-config save. A batch
  // operation (e.g. renaming a virtual directory) calls this once per
  // affected config, and the caller reports one result once it settles.
  async function saveConfig(config: BaseConfig, createMissingConfigs: boolean) {
    const id = config.id || uuidv4();
    const entry = merged.get(id);
    const item = items.get(id);
    let full: BaseConfig = { ...config, id };
    if (item?.light) {
      full = applyEdit(await complete(item), full, item);
    }
    full = fileFields({ ...full, modifiedAt: new Date() });
    const me = api.userId();
    const ownCopy = entry?.cloud && entry.cloud.owner === me;

    if (createMissingConfigs || entry?.local) {
      await writeFile({ ...full, fileName: entry?.local?.fileName });
      if (me && (createMissingConfigs || ownCopy)) backup(full);
      return;
    }
    // One's own config that is only in the cloud is changed there directly.
    if (ownCopy) {
      const saved = await api.putConfig(id, full);
      details.set(id, saved);
      await loadList();
    }
  }

  // Upload, on purpose: waits for the server.
  async function uploadConfig(config: Config) {
    const full = await complete(config);
    const saved = await api.putConfig(config.id, fileFields(full));
    details.set(saved.id, saved);
    await loadList();
  }

  // Takes a cloud config into the local folder under its id.
  async function downloadConfig(config: Config) {
    const full = await complete(config);
    await writeFile(fileFields(full));
  }

  async function copyConfig(config: Config) {
    const full = await complete(config);
    const now = new Date();
    await saveConfig(
      {
        ...fileFields(full),
        id: uuidv4(),
        name: `Copy of ${full.name}`,
        displayName: undefined,
        createdAt: now,
        modifiedAt: now,
      },
      true,
    );
  }

  async function deleteConfig(config: Config) {
    const entry = merged.get(config.id);
    if (!entry) return;
    if (entry.local) {
      await parentIframeCommunication({
        windowPostMessageName: "deleteLocalConfig",
        dataForParent: { config: entry.local },
      });
    }
    if (entry.cloud && entry.cloud.owner === api.userId()) {
      await api.deleteConfig(config.id);
      cloud.delete(config.id);
      details.delete(config.id);
      configsUpdated();
      reload();
    }
  }

  async function changeCloudVisibility(config: Config, visibility: boolean) {
    const saved = await api.publishConfig(config.id, visibility);
    details.set(saved.id, saved);
    const entry = cloud.get(saved.id);
    if (entry) {
      cloud.set(saved.id, {
        ...entry,
        public: saved.public,
        updatedAt: saved.updatedAt,
      });
    }
    configsUpdated();
    reload();
  }

  // A link carries a UUID, or the Firestore id of a config made before the
  // move, which the shared function turns into its UUID.
  async function findLinkedConfig(linkId: string) {
    const id = configId(linkId);
    if (items.has(id)) return items.get(id);
    try {
      const detail = await api.getConfig(id);
      details.set(id, detail);
      cloud.set(id, detail);
      configsUpdated();
      return items.get(id);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return undefined;
      throw e;
    }
  }

  async function showConfigInFolder(config: Config) {
    const local = merged.get(config.id)?.local;
    if (!local) return;
    await parentIframeCommunication({
      windowPostMessageName: "showConfigInFolder",
      dataForParent: { config: local },
    });
  }

  // A change of user clears what the client keeps of the previous one.
  // The API client has cancelled every call still running for them.
  const stopUserChange = api.onUserChange(() => {
    cloud = new Map();
    details.clear();
    listState.set(undefined);
    latestState.set(undefined);
    cloudHits.set(undefined);
    configsUpdated();
    // Searches again once the list is loaded.
    reload();
  });

  const localConfigsChangeListener = () => configsUpdated();
  localConfigsChangeListeners.add(localConfigsChangeListener);

  function cancel() {
    stopUserChange();
    localConfigsChangeListeners.delete(localConfigsChangeListener);
    listSeq++;
    searchSeq++;
  }

  configsUpdated();
  reload();

  return {
    cancel,
    configs: derived(configs, ($configs) =>
      $configs.map((item) => Object.freeze({ ...item })),
    ),
    changed: derived(
      [listState, latestState],
      ([$list, $latest]) =>
        $list !== undefined && $latest !== undefined && $list !== $latest,
    ),
    cloudHits: { subscribe: cloudHits.subscribe },
    refresh,
    searchCloud,
    watchState,
    complete,
    saveConfig,
    uploadConfig,
    downloadConfig,
    copyConfig,
    deleteConfig,
    changeCloudVisibility,
    findLinkedConfig,
    getCurrentOwnerId: () => api.userId(),
    getConfigCloudId: (config) => merged.get(config.id)?.cloud?.id,
    hasLocalFile: (config) => merged.get(config.id)?.local !== undefined,
    showConfigInFolder,
  };
}
