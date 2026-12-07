import type { Provider } from './types';
import { BUILTIN_DEFAULT_MODEL } from './provider';

export interface ModelOption {
  id: string;
  name: string;
  provider?: string;
  logo?: string;
  multiplier?: number;
}

export interface YxCatalog {
  models: ModelOption[];
  messagesModels?: ModelOption[];
  unsupported: string[];
}

export function usesYxCatalog(base: string) {
  try {
    return new URL(base).origin === 'https://yxai.chat';
  } catch {
    return false;
  }
}

export function unsupportedModel(provider: Pick<Provider, 'baseUrl' | 'yxCatalog'>, id: string) {
  return usesYxCatalog(provider.baseUrl) && !!provider.yxCatalog?.unsupported.includes(id);
}

export function modelChoices(provider: Provider, extra: string[] = []): ModelOption[] {
  const official = usesYxCatalog(provider.baseUrl);
  const catalog = official ? provider.yxCatalog : undefined;
  const choices = new Map(catalog?.models.map((item) => [item.id, item]));
  const excluded = new Set(catalog?.unsupported);
  const ids = official
    ? [
        ...(catalog ? [] : [BUILTIN_DEFAULT_MODEL]),
        ...(provider.customModels ?? provider.models),
        ...extra,
      ]
    : [...provider.models, ...(provider.customModels ?? []), provider.defaultModel, ...extra];
  for (const id of ids) {
    if (id && !choices.has(id) && !excluded.has(id))
      choices.set(id, { id, name: id, provider: official ? '自定义模型' : provider.name });
  }
  return [...choices.values()];
}

export function modelChoiceGroups(provider: Provider, extra: string[] = [], protocol: 'Responses' | 'Messages' = 'Responses') {
  if (protocol === 'Messages') {
    const models = provider.yxCatalog?.messagesModels ?? [];
    return models.length ? [{ label: '意心Ai模型库', models }] : [];
  }
  const official = usesYxCatalog(provider.baseUrl);
  const catalog = official ? provider.yxCatalog : undefined;
  const custom = new Set(provider.customModels ?? []);
  const discovered = new Set(official
    ? catalog?.models.map((model) => model.id) ?? [BUILTIN_DEFAULT_MODEL]
    : provider.models.filter((id) => !custom.has(id)));
  const groups = [
    { label: official ? (catalog ? '意心Ai模型库' : '默认模型') : '供应商模型', models: [] as ModelOption[] },
    { label: '自定义模型', models: [] as ModelOption[] },
  ];
  for (const model of modelChoices(provider, extra))
    groups[discovered.has(model.id) ? 0 : 1].models.push(model);
  return groups.filter((group) => group.models.length);
}
