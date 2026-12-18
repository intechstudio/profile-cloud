import { v4 as uuidv4 } from "uuid";
import {
  derived,
  get,
  writable,
  type Readable,
  type Writable,
} from "svelte/store";
import { api, ApiError } from "../api";
import { configId, localConfigId } from "../configId";
import {
  LocalConfigSchema,
  type BaseConfig,
  type CloudConfig,
  type Config,
  type LocalConfig,
} from "../schemas";
import { filesToUpload } from "../upload";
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
  // Resolves to the copy written when the id was someone else's.
  uploadConfig(config: Config): Promise<{ copy?: string }>;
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

// Whether the editor has a folder of configs, from its answer to
// profileCloudMounted: false in the web editor, where the element is
// cloud-only; undefined from an editor older than the move off Firebase.
export const fileAccess = writable<boolean | undefined>(undefined);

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
// How long Upload waits for the editor to list the copy it wrote.
const LIST_WAIT_MS = 15_000;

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

// The time of a file to store with its cloud copy, in whole milliseconds as
// the server keeps it. An editor without file times gives none.
function fileTime(local: LocalConfig) {
  return local.fileModifiedAt === undefined
    ? undefined
    : new Date(Math.floor(local.fileModifiedAt));
}

// Writes a config file through the editor. Never waits for the network.
// setFileModifiedAt gives the file that time: the cloud copy's, for a file
// written from the cloud version.
async function writeFile(
  file: BaseConfig & { fileName?: string; setFileModifiedAt?: number },
) {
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
  // Whether `cloud` is the current user's list: backup waits for it.
  let listLoaded = false;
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

  // Loads the cloud list, then checks backup: at start, at sign-in and on
  // Refresh. After backup's own uploads the list is loaded without a check,
  // so a failed upload waits for the next check.
  async function loadList({ check = true } = {}) {
    const seq = ++listSeq;
    try {
      const list = await api.listConfigs();
      if (seq !== listSeq) return;
      cloud = new Map(list.configs.map((c) => [c.id, c]));
      listLoaded = true;
      listState.set(list.state);
      latestState.set(list.state);
      configsUpdated();
      if (check) checkBackup();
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

  // Refresh: the cloud list again, and the editor re-reads the folder. Only
  // an editor with file access knows the message. Not awaited: the new list
  // arrives as a localConfigs message, which checks backup.
  async function refresh() {
    if (get(fileAccess) === true) {
      parentIframeCommunication({
        windowPostMessageName: "refreshLocalConfigs",
        dataForParent: {},
      }).catch(() => {});
    }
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

  // The files whose backup failed and was logged: a failure is logged once
  // per file, until an upload of it succeeds or the user changes.
  const backupFailed = new Set<string>();
  let backupRunning = false;
  let backupAgain = false;

  // Writes a file's cloud copy, with the file's time.
  async function putFile(id: string, local: LocalConfig) {
    const saved = await api.putConfig(id, {
      ...fileFields({ ...local, id }),
      modifiedAt: fileTime(local) ?? local.modifiedAt,
    });
    // A list asked for before this upload is stale: drop it, or a backup
    // check it starts would upload the file again.
    listSeq++;
    details.set(id, saved);
    backupFailed.delete(id);
    return saved;
  }

  // Backup: while signed in, a file with a cloud copy of the user's own is
  // uploaded when it is newer than the copy. It only uploads: it never
  // changes a file and never deletes in the cloud. One run at a time; a
  // check asked for during a run starts another one after it. A failed
  // upload waits for the next check: start, sign-in, a change in the folder
  // or Refresh.
  function checkBackup() {
    if (backupRunning) {
      backupAgain = true;
      return;
    }
    backupRunning = true;
    runBackup().finally(() => {
      backupRunning = false;
      if (backupAgain) {
        backupAgain = false;
        checkBackup();
      }
    });
  }

  async function runBackup() {
    const me = api.userId();
    if (!me || !listLoaded || get(fileAccess) === false) return;
    const copies = [...cloud.values()].map((c) => ({
      id: c.id,
      ownerId: c.owner,
      modifiedAt: c.modifiedAt.getTime(),
    }));
    const files = latestLocalConfigs.map((local) => ({
      id: local.id,
      cloudId: local.cloudId,
      modifiedAt: local.fileModifiedAt ?? NaN,
      local,
    }));
    let uploaded = false;
    for (const { local } of filesToUpload(files, copies, me)) {
      if (api.userId() !== me) return;
      const id = localConfigId(local);
      try {
        const saved = await putFile(id, local);
        cloud.set(id, saved);
        uploaded = true;
      } catch (e) {
        if (e instanceof ApiError && e.cancelled) return;
        if (backupFailed.has(id)) continue;
        backupFailed.add(id);
        sendLog("fail", `Backup of '${local.name}' failed. ${errorText(e)}`);
      }
    }
    if (uploaded) {
      configsUpdated();
      loadList({ check: false }).catch(() => {});
    }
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
    const ownCopy = me !== undefined && entry?.cloud?.owner === me;

    // Without a folder every config is in the cloud, and saving needs the
    // user signed in.
    if (get(fileAccess) === false) {
      if (!me) throw new Error("Sign in to save configs.");
      if (!createMissingConfigs && !ownCopy) return;
      const saved = await api.putConfig(id, full);
      details.set(id, saved);
      await loadList();
      return;
    }
    if (entry?.local) {
      // Saving the shown one of two files with one id makes it a config of
      // its own: it gets a new id, and the other keeps the id and its cloud
      // copy. While signed in, the new config gets a cloud copy as a newly
      // created one does.
      const split = duplicateIds.has(id);
      if (split) {
        full = { ...full, id: uuidv4(), createdAt: full.modifiedAt };
      }
      // Backup follows the file by its time.
      await writeFile({ ...full, fileName: entry.local.fileName });
      if (split && me) uploadCreated(full);
      return;
    }
    if (createMissingConfigs) {
      await writeFile(full);
      if (me) uploadCreated(full);
      return;
    }
    // One's own config that is only in the cloud is changed there directly.
    if (ownCopy) {
      const saved = await api.putConfig(id, full);
      details.set(id, saved);
      await loadList();
    }
  }

  // Resolves with the file once the editor lists it.
  function listedFile(id: string) {
    return new Promise<LocalConfig>((resolve, reject) => {
      const find = () => latestLocalConfigs.find((l) => l.id === id);
      const done = (file: LocalConfig | undefined, error?: Error) => {
        localConfigsChangeListeners.delete(listener);
        clearTimeout(timer);
        if (file) resolve(file);
        else reject(error);
      };
      const listener = () => {
        const file = find();
        if (file) done(file);
      };
      const timer = setTimeout(
        () => done(undefined, new Error("The editor did not list the file.")),
        LIST_WAIT_MS,
      );
      localConfigsChangeListeners.add(listener);
      listener();
    });
  }

  // A config created while signed in is uploaded once, right after the
  // editor lists its file, with the file's time. If that fails, it is
  // logged once and the file stays local until the user presses Upload.
  function uploadCreated(config: BaseConfig) {
    const me = api.userId();
    listedFile(config.id)
      .then(async (local) => {
        if (api.userId() !== me) return;
        await putFile(config.id, local);
        reload();
      })
      .catch((e) => {
        if (e instanceof ApiError && e.cancelled) return;
        sendLog("fail", `Upload of '${config.name}' failed, possibly offline.`);
      });
  }

  // Upload, on purpose: writes the cloud only, waits for the server and
  // reports the result. The cloud copy keeps the file's time. If the id is
  // someone else's config, the file stays as it is: a copy with a new id is
  // written next to it, as Import does, and the copy is uploaded.
  async function uploadConfig(config: Config) {
    const local = merged.get(config.id)?.local;
    if (!local)
      throw new Error("Only a file on this computer can be uploaded.");
    try {
      await upload(config.id, local);
      return {};
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 409)) throw e;
    }
    const copy = importCopy(fileFields({ ...local, id: config.id }));
    await writeFile(copy);
    await upload(copy.id, await listedFile(copy.id));
    return { copy: copy.name };
  }

  async function upload(id: string, local: LocalConfig) {
    await putFile(id, local);
    await loadList();
  }

  // Get the cloud version of one's own config: the file is written with the
  // same id and the cloud copy's time, over the file already there if there
  // is one (the panel asks first).
  async function downloadConfig(config: Config) {
    const detail = await fetchDetail(config.id);
    const local = merged.get(config.id)?.local;
    await writeFile({
      ...fileFields(detail),
      fileName: local?.fileName,
      ...(get(fileAccess) === true
        ? { setFileModifiedAt: detail.modifiedAt.getTime() }
        : {}),
    });
  }

  // A copy with a new id, not tied to the original.
  function importCopy(config: BaseConfig): BaseConfig {
    const now = new Date();
    return {
      ...config,
      id: uuidv4(),
      name: `Copy of ${config.name}`,
      displayName: undefined,
      createdAt: now,
      modifiedAt: now,
    };
  }

  // Import, and Create a copy: a new file with a new id and no cloud copy,
  // even while signed in, until Upload.
  async function copyConfig(config: Config) {
    const full = await complete(config);
    await writeFile(importCopy(fileFields(full)));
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
    listLoaded = false;
    backupFailed.clear();
    details.clear();
    listState.set(undefined);
    latestState.set(undefined);
    cloudHits.set(undefined);
    configsUpdated();
    // Searches again once the list is loaded.
    reload();
  });

  // A change in the folder: the list, and a backup check.
  const localConfigsChangeListener = () => {
    configsUpdated();
    checkBackup();
  };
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
