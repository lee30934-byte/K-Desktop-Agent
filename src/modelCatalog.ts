import { useSyncExternalStore } from "react";

export type CatalogProvider = "codex" | "claude";

export type ModelOption = { id: string; label: string };

export type CatalogModel = ModelOption & {
  contextWindow?: number;
  reasoningLevels?: string[];
  defaultReasoningLevel?: string;
};

type Catalog = { models: CatalogModel[]; checkedAt: number; version?: string };
type Catalogs = Partial<Record<CatalogProvider, Catalog>>;
const STORAGE_KEY = "kda_cli_model_catalog_v1";
const listeners = new Set<() => void>();

export function isCatalogProvider(provider: unknown): provider is CatalogProvider {
  return provider === "codex" || provider === "claude";
}

function normalizeModels(value: unknown): CatalogModel[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  return value.slice(0, 200).flatMap((model) => {
    if (!model || typeof model.id !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_.:/\[\]-]{0,127}$/.test(model.id) ||
      model.id === "default" || seen.has(model.id)) return [];
    seen.add(model.id);
    return [{
      id: model.id,
      label: typeof model.label === "string" && model.label.trim() ? model.label.slice(0, 120) : model.id,
      contextWindow: Number.isSafeInteger(model.contextWindow) && model.contextWindow > 0 ? model.contextWindow : undefined,
      reasoningLevels: Array.isArray(model.reasoningLevels)
        ? model.reasoningLevels.filter((level: unknown) => typeof level === "string") : undefined,
      defaultReasoningLevel: typeof model.defaultReasoningLevel === "string" ? model.defaultReasoningLevel : undefined,
    }];
  });
}

function loadCatalogs(): Catalogs {
  try {
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}");
    const valid: Catalogs = {};
    for (const provider of ["codex", "claude"] as const) {
      const entry = stored?.[provider];
      const models = normalizeModels(entry?.models);
      if (models.length && Number.isFinite(entry.checkedAt)) {
        valid[provider] = { models, checkedAt: entry.checkedAt, version: typeof entry.version === "string" ? entry.version : undefined };
      }
    }
    return valid;
  } catch { return {}; }
}

let catalogs = loadCatalogs();

export function saveModelCatalog(provider: CatalogProvider, value: unknown, version?: string): number {
  const models = normalizeModels(value);
  if (!models.length) throw new Error("선택할 수 있는 모델을 받지 못했습니다.");
  const next = { ...catalogs, [provider]: { models, checkedAt: Date.now(), version } };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(next));
  catalogs = next;
  for (const listener of listeners) listener();
  return models.length;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function useModelCatalogs() {
  return useSyncExternalStore(subscribe, () => catalogs);
}

export function modelCatalogEntry(provider: CatalogProvider, model: string | null | undefined) {
  return catalogs[provider]?.models.find((entry) => entry.id === model);
}

export function modelOptions(
  provider: string,
  fallback: readonly ModelOption[],
  selected?: string | null,
): ModelOption[] {
  const fresh = isCatalogProvider(provider) ? catalogs[provider]?.models : undefined;
  const defaults = fallback.filter((item) => item.id === "default");
  const options = fresh ? [...defaults, ...fresh] : [...fallback];
  if (selected && !options.some((item) => item.id === selected)) {
    const old = fallback.find((item) => item.id === selected);
    options.push({ id: selected, label: `${old?.label ?? selected} (저장된 선택)` });
  }
  return options;
}
