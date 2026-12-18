// Turns a config into its row of editor_config_index: what the list shows and
// what search looks at. The server calls this on every save and the migration
// script for every config, so it imports nothing from SvelteKit.
import { grid, ModuleType } from "@intechstudio/grid-protocol";
import type { ConfigSummary } from "./schemas.ts";
import type { editorConfigIndex, editorConfigs } from "./server/schema.ts";

type Config = typeof editorConfigs.$inferSelect;
export type IndexRow = typeof editorConfigIndex.$inferInsert;

export function indexRow(config: Config): IndexRow {
  return {
    id: config.id,
    ownerId: config.ownerId,
    name: config.name,
    target: config.target,
    kind: config.kind,
    version: config.version,
    virtualPath: config.virtualPath,
    displayName: config.displayName,
    public: config.public,
    createdAt: config.createdAt,
    modifiedAt: config.modifiedAt,
    updatedAt: config.updatedAt,
    summary: summary(config),
    searchText: searchText(config),
    blockNames: blockNames(config.kind, config.payload).join("\n"),
  };
}

// The fields search matches words against, as Filter.ts does: name, type,
// kind, folder path and description. One per line, so a word never matches
// across two fields.
function searchText(config: Config) {
  return [
    config.name,
    config.target,
    config.kind,
    config.virtualPath,
    config.description,
  ].join("\n");
}

type Events = { events?: { event?: unknown; config?: unknown }[] };

// The scripts of a preset or of each element of a profile; snippets have
// none that search looks at. The API does not check the payload, so anything
// of another shape counts as no scripts.
function scripts(kind: string, payload: unknown): string[] {
  const elements =
    kind === "preset" ? [payload] : kind === "profile" ? payload : [];
  if (!Array.isArray(elements)) return [];
  return elements.flatMap((element: Events) =>
    Array.isArray(element?.events)
      ? element.events
          .map((e) => e?.config)
          .filter((c): c is string => typeof c === "string")
      : [],
  );
}

// The display names of the action blocks the scripts use, written as a $
// search word is matched in Filter.ts: no spaces, & as And.
export function blockNames(kind: string, payload: unknown) {
  const shorts = new Set(
    scripts(kind, payload).flatMap((script) =>
      Array.from(script.matchAll(/--\[\[@(.*?)\]\]/g), (m) => m[1]),
    ),
  );
  const names = new Set<string>();
  for (const short of shorts) {
    const name = grid.ActionBlock.shortToDisplayName(short);
    if (name) names.add(name.replaceAll(" ", "").replaceAll("&", "And"));
  }
  return [...names];
}

type Preset = { controlElementNumber?: unknown; events?: Events["events"] };

// The name an element was given in its init event, as ConfigTree.ts reads it.
function presetName(preset: Preset) {
  const init = preset.events?.find((e) => parseInt(String(e?.event)) === 0);
  const script = typeof init?.config === "string" ? init.config : "";
  return script.match(/--\[\[@sn\]\] self:gen\(["']([^"']+)["']\)/)?.[1];
}

// The presets the tree shows inside a profile, with the names ConfigTree.ts
// gives them, so the tree is built without the payload.
function presets(config: Config): ConfigSummary["presets"] {
  if (config.kind !== "profile" || !Array.isArray(config.payload)) return [];
  const moduleType = ModuleType[config.target as keyof typeof ModuleType];
  const elementTypes = grid.get_module_element_list(moduleType) ?? [];
  return (config.payload as Preset[]).flatMap((preset) => {
    const element = preset?.controlElementNumber;
    if (typeof element !== "number") return [];
    const type = elementTypes[element];
    if (type === undefined) return [];
    const name =
      presetName(preset) ??
      `Element ${element} (${type.at(0)?.toUpperCase() + type.slice(1)})`;
    return [{ element, type, name }];
  });
}

function summary(config: Config): ConfigSummary {
  const files = Array.isArray(config.files)
    ? (config.files as { content?: unknown }[])
    : [];
  const encoder = new TextEncoder();
  return {
    presets: presets(config),
    files: {
      count: files.length,
      size: files.reduce(
        (sum, f) =>
          sum +
          (typeof f?.content === "string"
            ? encoder.encode(f.content).length
            : 0),
        0,
      ),
    },
  };
}
