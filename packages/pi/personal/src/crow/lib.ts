/**
 * Pure helpers for CLIProxyAPI baseUrl normalization, model mapping, and config I/O.
 */

import { mkdirSync, type Stats, writeFileSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import type { ModelCost, ModelCostTier, ThinkingLevelMap } from "@earendil-works/pi-ai";
import { readStoredCredential, type ProviderModelConfig } from "@earendil-works/pi-coding-agent";

export const DEFAULT_PROVIDER_ID = "crow";
export const DEFAULT_PROVIDER_NAME = "Crow";
export const DEFAULT_BASE_URL = "http://127.0.0.1:8317";
export const AUTH_FILE_NAME = "auth.json";
export const CLIENT_VERSION = "pi";
export const MODELS_REQUEST_TIMEOUT_MS = 60_000;

/** Keep login credentials effectively permanent; reconfigure via /login. */
export const CREDENTIAL_TTL_MS = 100 * 365 * 24 * 60 * 60 * 1000;
export const MODELS_DEV_CACHE_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

export const ZERO_COST = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 } as const;
export const DEFAULT_MAX_TOKENS = 16384;
export const DEFAULT_CONTEXT_WINDOW = 128000;

const PI_THINKING_LEVELS = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const satisfies readonly (keyof ThinkingLevelMap)[];

export interface ResolvedIdentity {
  providerId: string;
  providerName: string;
}

export interface ResolvedConnection {
  baseUrlInput: string;
  apiKey: string;
  inferenceBaseUrl: string;
  modelsUrl: string;
}

export interface CodexReasoningLevel {
  effort?: string;
  description?: string;
}

export interface CodexClientModel {
  slug?: string;
  id?: string;
  display_name?: string;
  name?: string;
  description?: string;
  context_window?: number;
  max_context_window?: number;
  max_tokens?: number;
  max_output_tokens?: number;
  max_completion_tokens?: number;
  input_modalities?: string[];
  supported_reasoning_levels?: CodexReasoningLevel[] | string[];

  visibility?: string;
}

export interface CodexClientModelsResponse {
  models?: CodexClientModel[];
  data?: CodexClientModel[];
}

export interface MappedModels {
  models: ProviderModelConfig[];
  inferenceBaseUrl: string;
  modelsUrl: string;
}

interface ModelsDevCostPayload {
  input?: unknown;
  output?: unknown;
  cache_read?: unknown;
  cache_write?: unknown;
  tiers?: unknown;
  context_over_200k?: unknown;
}

interface ModelsDevModelPayload {
  cost?: ModelsDevCostPayload;
}

export interface ModelsDevCostEntry {
  providerId: string;
  modelId: string;
  standard: ModelCost;
}

export interface ModelsDevCostCatalog {
  exact: Map<string, ModelsDevCostEntry[]>;
  normalized: Map<string, ModelsDevCostEntry[]>;
}

export interface OAuthRefreshMeta {
  baseUrl: string;
}

export function firstNonEmpty(...values: Array<string | undefined | null>): string | undefined {
  for (const value of values) {
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  return undefined;
}

/**
 * Normalize user-provided base URL into inference + models endpoints.
 *
 * Preferred input: host:port (e.g. http://127.0.0.1:8317)
 * - /backend-api kept as-is for inference
 * - /v1 rewritten to /backend-api for inference
 * - models always at {root}/v1/models?client_version=pi
 */
export function resolveEndpoints(baseUrlInput: string): {
  inferenceBaseUrl: string;
  modelsUrl: string;
  rootOrigin: string;
} {
  let raw = baseUrlInput.trim();
  if (!raw) {
    throw new Error("baseUrl is empty");
  }
  if (!/^https?:\/\//i.test(raw)) {
    raw = `http://${raw}`;
  }

  const url = new URL(raw);
  let path = url.pathname.replace(/\/+$/, "");

  if (path === "/v1") {
    path = "/backend-api";
  } else if (path.endsWith("/v1")) {
    path = `${path.slice(0, -"/v1".length)}/backend-api`;
  } else if (path === "" || path === "/") {
    path = "/backend-api";
  } else if (!path.endsWith("/backend-api")) {
    path = `${path}/backend-api`;
  }

  const rootPath = path.replace(/\/backend-api$/, "");
  const inferenceBaseUrl = `${url.origin}${path}/`;
  const modelsPath = `${rootPath}/v1/models`.replace(/\/{2,}/g, "/");
  const modelsUrl = `${url.origin}${modelsPath}?client_version=${encodeURIComponent(CLIENT_VERSION)}`;

  return {
    inferenceBaseUrl,
    modelsUrl,
    rootOrigin: url.origin,
  };
}

export function encodeRefreshMeta(baseUrl: string): string {
  const meta: OAuthRefreshMeta = { baseUrl };
  return JSON.stringify(meta);
}

export function decodeRefreshMeta(refresh: string | undefined): OAuthRefreshMeta | null {
  if (!refresh?.trim()) {
    return null;
  }
  try {
    const parsed = JSON.parse(refresh) as OAuthRefreshMeta;
    if (parsed && typeof parsed.baseUrl === "string" && parsed.baseUrl.trim()) {
      return { baseUrl: parsed.baseUrl.trim() };
    }
  } catch {
    // Older / non-JSON refresh tokens are ignored.
  }
  return null;
}

export function loadAuthConnection(
  agentDir: string,
  providerId: string,
): { baseUrl?: string; apiKey?: string } | null {
  const entry = readStoredCredential(providerId, join(agentDir, AUTH_FILE_NAME));
  if (entry?.type === "oauth" && typeof entry.access === "string" && entry.access.trim()) {
    const meta = decodeRefreshMeta(typeof entry.refresh === "string" ? entry.refresh : undefined);
    return {
      apiKey: entry.access.trim(),
      baseUrl: meta?.baseUrl,
    };
  }

  if (entry?.type === "api_key" && typeof entry.key === "string" && entry.key.trim()) {
    return { apiKey: entry.key.trim() };
  }
  return null;
}

export function resolveIdentity(): ResolvedIdentity {
  return {
    providerId: firstNonEmpty(process.env.CLIPROXYAPI_PROVIDER_ID, DEFAULT_PROVIDER_ID)!,
    providerName: firstNonEmpty(process.env.CLIPROXYAPI_PROVIDER_NAME, DEFAULT_PROVIDER_NAME)!,
  };
}

/**
 * Resolve connection settings.
 * Priority: env > auth.json (/login) > default baseUrl
 */
export function resolveConnection(agentDir: string, providerId: string): ResolvedConnection | null {
  let auth: { baseUrl?: string; apiKey?: string } | null = null;
  try {
    auth = loadAuthConnection(agentDir, providerId);
  } catch {
    auth = null;
  }

  const baseUrlInput = firstNonEmpty(
    process.env.CLIPROXYAPI_BASE_URL,
    auth?.baseUrl,
    DEFAULT_BASE_URL,
  )!;
  const apiKey = firstNonEmpty(process.env.CLIPROXYAPI_API_KEY, auth?.apiKey);
  if (!apiKey) {
    return null;
  }

  const endpoints = resolveEndpoints(baseUrlInput);
  return {
    baseUrlInput,
    apiKey,
    inferenceBaseUrl: endpoints.inferenceBaseUrl,
    modelsUrl: endpoints.modelsUrl,
  };
}

export function extractReasoningEfforts(model: CodexClientModel): string[] {
  const raw = model.supported_reasoning_levels ?? [];
  const efforts: string[] = [];
  for (const entry of raw) {
    const effort =
      typeof entry === "string" ? entry : typeof entry?.effort === "string" ? entry.effort : "";
    const normalized = effort.trim().toLowerCase();
    if (!normalized) continue;
    if (!efforts.includes(normalized)) {
      efforts.push(normalized);
    }
  }
  return efforts;
}

export function buildThinkingLevelMap(efforts: string[]): ThinkingLevelMap | undefined {
  if (efforts.length === 0) {
    return undefined;
  }

  const supported = new Set(efforts);
  const map: ThinkingLevelMap = {};

  for (const level of PI_THINKING_LEVELS) {
    if (level === "off") {
      map.off = supported.has("none") ? "none" : null;
      continue;
    }
    map[level] = supported.has(level) ? level : null;
  }

  return map;
}

export function buildInputModalities(model: CodexClientModel): Array<"text" | "image"> {
  const raw = model.input_modalities ?? [];
  const input: Array<"text" | "image"> = [];
  for (const modality of raw) {
    if (typeof modality !== "string") continue;
    const value = modality.trim().toLowerCase();
    if ((value === "text" || value === "image") && !input.includes(value)) {
      input.push(value);
    }
  }
  if (!input.includes("text")) {
    input.unshift("text");
  }
  return input;
}

export function codexModelId(model: CodexClientModel): string {
  return (model.slug ?? model.id ?? "").trim();
}

export function toPiModel(
  model: CodexClientModel,
  costCatalog?: ModelsDevCostCatalog,
): ProviderModelConfig | null {
  const id = codexModelId(model);
  if (!id) {
    return null;
  }
  if (typeof model.visibility === "string" && model.visibility.toLowerCase() === "hide") {
    return null;
  }

  const efforts = extractReasoningEfforts(model);
  const hasReasoning = efforts.some((effort) => effort !== "none");
  const contextWindow =
    (typeof model.context_window === "number" && model.context_window > 0
      ? model.context_window
      : undefined) ??
    (typeof model.max_context_window === "number" && model.max_context_window > 0
      ? model.max_context_window
      : undefined) ??
    DEFAULT_CONTEXT_WINDOW;

  const cost = costCatalog ? matchModelCost(id, costCatalog) : { ...ZERO_COST };

  const maxTokens =
    (typeof model.max_tokens === "number" &&
    Number.isFinite(model.max_tokens) &&
    model.max_tokens > 0
      ? model.max_tokens
      : undefined) ??
    (typeof model.max_output_tokens === "number" &&
    Number.isFinite(model.max_output_tokens) &&
    model.max_output_tokens > 0
      ? model.max_output_tokens
      : undefined) ??
    (typeof model.max_completion_tokens === "number" &&
    Number.isFinite(model.max_completion_tokens) &&
    model.max_completion_tokens > 0
      ? model.max_completion_tokens
      : undefined) ??
    DEFAULT_MAX_TOKENS;

  return {
    id,
    name: (model.display_name ?? model.name ?? id).trim() || id,
    reasoning: hasReasoning,
    input: buildInputModalities(model),
    cost,
    contextWindow,
    maxTokens,
    thinkingLevelMap: buildThinkingLevelMap(efforts),
  };
}

/** HTTP error from /v1/models (used to detect 401). */
export class ModelsHttpError extends Error {
  readonly status: number;
  readonly statusText: string;

  constructor(status: number, statusText: string, body: string) {
    super(
      `models request failed: ${status} ${statusText}${body ? ` body=${body.slice(0, 200)}` : ""}`,
    );
    this.name = "ModelsHttpError";
    this.status = status;
    this.statusText = statusText;
  }
}

export function isUnauthorizedModelsError(error: unknown): boolean {
  return error instanceof ModelsHttpError && error.status === 401;
}

export async function fetchCodexModels(
  modelsUrl: string,
  apiKey: string,
  timeoutMs = MODELS_REQUEST_TIMEOUT_MS,
  signal?: AbortSignal,
): Promise<CodexClientModel[]> {
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const requestSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
  const response = await fetch(modelsUrl, {
    headers: {
      Authorization: `Bearer ${apiKey}`,
      Accept: "application/json",
    },
    signal: requestSignal,
  });

  // Login validation only requires HTTP 200; non-2xx means credentials/baseUrl failed.
  if (!response.ok) {
    const body = await response.text().catch(() => "");
    throw new ModelsHttpError(response.status, response.statusText, body);
  }

  // Status 200 is enough for success, even when the catalog is empty or non-JSON.
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    return [];
  }

  if (Array.isArray(payload)) {
    return payload as CodexClientModel[];
  }
  if (payload && typeof payload === "object") {
    const obj = payload as CodexClientModelsResponse;
    if (Array.isArray(obj.models)) {
      return obj.models;
    }
    if (Array.isArray(obj.data)) {
      return obj.data;
    }
  }
  return [];
}

const MODEL_NAMESPACE_PREFIX =
  /^(openai|anthropic|google(?:-vertex)?|xai|deepseek|mistral|cohere|zhipuai|moonshotai|minimax|meta)[/:.]/i;

const MODEL_PROVIDER_PREFERENCES: Array<{ pattern: RegExp; providers: string[] }> = [
  {
    pattern: /^(?:gpt-|o[134](?:-|$)|chatgpt-|codex-)/,
    providers: ["openai", "openai-codex", "opencode"],
  },
  { pattern: /^claude-/, providers: ["anthropic"] },
  { pattern: /^(?:gemini-|gemma-)/, providers: ["google", "google-vertex"] },
  { pattern: /^grok-/, providers: ["xai"] },
  { pattern: /^deepseek-/, providers: ["deepseek"] },
  { pattern: /^mistral-/, providers: ["mistral"] },
  { pattern: /^command-/, providers: ["cohere"] },
  { pattern: /^glm-/, providers: ["zhipuai"] },
  { pattern: /^(?:kimi-|moonshot-)/, providers: ["moonshotai"] },
  { pattern: /^minimax-/, providers: ["minimax"] },
  { pattern: /^llama-/, providers: ["meta"] },
];

/** Explicit aliases for proxy-specific model ids whose billable base model is known. */
const MODEL_PRICE_ALIASES: Record<string, string[]> = {
  "gemini-pro-agent": ["gemini-3.1-pro-preview"],
  "gemini-3.1-pro-low": ["gemini-3.1-pro-preview"],
  "gemini-3.6-flash-high": ["gemini-3.6-flash"],
  "gemini-3-flash-agent": ["gemini-3.5-flash"],
  "grok-composer-2.5-fast": ["grok-4.3"],
  "grok-3-mini": ["xai/grok-3-mini"],
};

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function readCostRate(
  source: Record<string, unknown>,
  key: "input" | "output" | "cacheRead" | "cacheWrite",
  fallback: number,
): number {
  const rawKey = key === "cacheRead" ? "cache_read" : key === "cacheWrite" ? "cache_write" : key;
  return finiteNumber(source[key] ?? source[rawKey]) ?? fallback;
}

function parseModelsDevCost(raw: ModelsDevCostPayload | undefined): ModelCost | undefined {
  if (!raw) return undefined;
  const source = raw as Record<string, unknown>;
  const input = finiteNumber(source.input);
  const output = finiteNumber(source.output);
  if (input === undefined && output === undefined) return undefined;

  const cost: ModelCost = {
    input: input ?? 0,
    output: output ?? 0,
    cacheRead: readCostRate(source, "cacheRead", 0),
    cacheWrite: readCostRate(source, "cacheWrite", 0),
  };
  const tiers = new Map<number, ModelCostTier>();

  const addTier = (rawTier: unknown, fallbackThreshold?: number): void => {
    const tierSource = asRecord(rawTier);
    if (!tierSource) return;
    const descriptor = asRecord(tierSource.tier);
    if (descriptor?.type !== undefined && descriptor.type !== "context") return;
    const threshold =
      finiteNumber(tierSource.inputTokensAbove) ??
      finiteNumber(descriptor?.size) ??
      fallbackThreshold;
    if (threshold === undefined || threshold <= 0) return;
    tiers.set(threshold, {
      input: readCostRate(tierSource, "input", cost.input),
      output: readCostRate(tierSource, "output", cost.output),
      cacheRead: readCostRate(tierSource, "cacheRead", cost.cacheRead),
      cacheWrite: readCostRate(tierSource, "cacheWrite", cost.cacheWrite),
      inputTokensAbove: threshold,
    });
  };

  if (Array.isArray(source.tiers)) {
    for (const tier of source.tiers) addTier(tier);
  }
  if (tiers.size === 0) {
    // Older models.dev records may expose only this compatibility shortcut.
    addTier(source.context_over_200k, 200000);
  }
  if (tiers.size > 0) {
    cost.tiers = Array.from(tiers.values()).toSorted(
      (a, b) => a.inputTokensAbove - b.inputTokensAbove,
    );
  }
  return cost;
}

function cloneCost(cost: ModelCost): ModelCost {
  return {
    input: cost.input,
    output: cost.output,
    cacheRead: cost.cacheRead,
    cacheWrite: cost.cacheWrite,
    ...(cost.tiers ? { tiers: cost.tiers.map((tier) => ({ ...tier })) } : {}),
  };
}

function stripModelNamespace(modelId: string): string {
  return modelId.trim().toLowerCase().replace(MODEL_NAMESPACE_PREFIX, "");
}

function normalizeModelKey(modelId: string): string {
  return stripModelNamespace(modelId).replace(/[^a-z0-9]/g, "");
}

function uniqueStrings(values: string[]): string[] {
  return Array.from(new Set(values.filter((value) => value.length > 0)));
}

function preferredProvidersForModel(modelId: string): string[] {
  const normalizedId = stripModelNamespace(modelId);
  const namespace = modelId.trim().toLowerCase().match(MODEL_NAMESPACE_PREFIX)?.[1];
  const familyProviders =
    MODEL_PROVIDER_PREFERENCES.find(({ pattern }) => pattern.test(normalizedId))?.providers ?? [];
  return uniqueStrings([namespace ?? "", ...familyProviders]);
}

function addCatalogEntry(
  catalog: Map<string, ModelsDevCostEntry[]>,
  key: string,
  entry: ModelsDevCostEntry,
): void {
  if (!key) return;
  const entries = catalog.get(key) ?? [];
  if (
    !entries.some(
      (candidate) =>
        candidate.providerId === entry.providerId && candidate.modelId === entry.modelId,
    )
  ) {
    entries.push(entry);
    catalog.set(key, entries);
  }
}

function addModelsDevEntry(catalog: ModelsDevCostCatalog, entry: ModelsDevCostEntry): void {
  const rawId = entry.modelId.trim().toLowerCase();
  const strippedId = stripModelNamespace(rawId);
  for (const key of uniqueStrings([rawId, strippedId])) {
    addCatalogEntry(catalog.exact, key, entry);
  }
  addCatalogEntry(catalog.normalized, normalizeModelKey(rawId), entry);
}

function sameCostVariants(entries: ModelsDevCostEntry[]): boolean {
  const fingerprints = new Set(entries.map((entry) => JSON.stringify(entry.standard)));
  return fingerprints.size === 1;
}

function selectModelsDevEntry(
  entries: ModelsDevCostEntry[],
  modelId: string,
): ModelsDevCostEntry | undefined {
  if (entries.length === 0) return undefined;
  const preferredProviders = preferredProvidersForModel(modelId);
  for (const providerId of preferredProviders) {
    const match = entries.find((entry) => entry.providerId === providerId);
    if (match) return match;
  }
  if (entries.length === 1 || sameCostVariants(entries)) {
    return entries.toSorted((a, b) => a.providerId.localeCompare(b.providerId))[0];
  }
  // Do not silently pick an arbitrary reseller price when the source is ambiguous.
  return undefined;
}

function findDirectModelsDevEntry(
  modelId: string,
  catalog: ModelsDevCostCatalog,
): ModelsDevCostEntry | undefined {
  const rawId = modelId.trim().toLowerCase();
  const exactKeys = uniqueStrings([rawId, stripModelNamespace(rawId)]);
  for (const key of exactKeys) {
    const match = selectModelsDevEntry(catalog.exact.get(key) ?? [], modelId);
    if (match) return match;
  }
  return selectModelsDevEntry(catalog.normalized.get(normalizeModelKey(rawId)) ?? [], modelId);
}

function findModelsDevEntry(
  modelId: string,
  catalog: ModelsDevCostCatalog,
): ModelsDevCostEntry | undefined {
  const rawId = modelId.trim().toLowerCase();
  const lookupIds = uniqueStrings([rawId, ...(MODEL_PRICE_ALIASES[rawId] ?? [])]);
  for (const lookupId of lookupIds) {
    const match = findDirectModelsDevEntry(lookupId, catalog);
    if (match) return match;
  }
  return undefined;
}

/**
 * The models.dev cache file. Crow writes only each model's `cost` and marks the file
 * `costOnly`. Caches written before that hold the full payload; they are still read,
 * then rewritten in the smaller form.
 */
interface ModelsDevCacheFile {
  timestamp: number;
  costOnly?: boolean;
  providers: Record<string, unknown>;
}

/** Wait this long after a failed models.dev fetch before trying again. Doubles per failure. */
export const MODELS_DEV_RETRY_BASE_MS = 5 * 60 * 1000; // 5 minutes
/** The longest wait between failed models.dev fetches. */
export const MODELS_DEV_RETRY_MAX_MS = 60 * 60 * 1000; // 1 hour
const MODELS_DEV_FETCH_TIMEOUT_MS = 3000;

/** A parsed cache file, identified by the file's mtime and size when it was read or written. */
interface ModelsDevParsedCache {
  mtimeMs: number;
  size: number;
  timestamp: number;
  catalog: ModelsDevCostCatalog;
}

/** What crow remembers about one cache path between refreshes. */
interface ModelsDevCacheState {
  parsed: ModelsDevParsedCache | undefined;
  failedFetches: number;
  /** Epoch ms before which a failed fetch is not retried. */
  retryAfter: number;
}

// Kept on globalThis so /reload, which loads the extension again, keeps the parsed catalog.
const MODELS_DEV_CACHE_STATE_KEY = Symbol.for("@luxass/pi-personal.crow.models-dev-cache-state");

function getModelsDevCacheState(cachePath: string): ModelsDevCacheState {
  const globalState = globalThis as typeof globalThis & {
    [MODELS_DEV_CACHE_STATE_KEY]?: Map<string, ModelsDevCacheState>;
  };
  globalState[MODELS_DEV_CACHE_STATE_KEY] ??= new Map();
  const states = globalState[MODELS_DEV_CACHE_STATE_KEY];
  let state = states.get(cachePath);
  if (!state) {
    state = { parsed: undefined, failedFetches: 0, retryAfter: 0 };
    states.set(cachePath, state);
  }
  return state;
}

function getModelsDevCachePath(agentDir?: string): string {
  if (agentDir?.trim()) {
    return join(agentDir, "tmp", "models-dev-cache.json");
  }
  return join(tmpdir(), "pi-cliproxyapi-models-dev-cache.json");
}

async function statModelsDevCacheFile(cachePath: string): Promise<Stats | undefined> {
  try {
    return await stat(cachePath);
  } catch {
    return undefined;
  }
}

async function readModelsDevCacheFile(cachePath: string): Promise<ModelsDevCacheFile | null> {
  try {
    const raw = await readFile(cachePath, "utf8");
    const parsed = asRecord(JSON.parse(raw));
    if (!parsed || typeof parsed.timestamp !== "number" || !Number.isFinite(parsed.timestamp))
      return null;
    const providers = asRecord(parsed.providers);
    if (!providers || !isModelsDevProviders(providers)) return null;
    return { timestamp: parsed.timestamp, costOnly: parsed.costOnly === true, providers };
  } catch {
    return null;
  }
}

/** Keep only what crow reads from models.dev: each model's `cost`. */
function trimModelsDevProviders(providers: Record<string, unknown>): Record<string, unknown> {
  const trimmed: Record<string, unknown> = {};
  for (const [providerId, providerValue] of Object.entries(providers)) {
    const models = asRecord(asRecord(providerValue)?.models);
    if (!models) continue;
    const trimmedModels: Record<string, unknown> = {};
    for (const [modelId, modelValue] of Object.entries(models)) {
      const cost = asRecord(modelValue)?.cost;
      if (cost !== undefined) trimmedModels[modelId] = { cost };
    }
    trimmed[providerId] = { models: trimmedModels };
  }
  return trimmed;
}

function writeModelsDevCacheFile(
  cachePath: string,
  providers: Record<string, unknown>,
  timestamp: number,
): void {
  try {
    mkdirSync(dirname(cachePath), { recursive: true });
    const payload: ModelsDevCacheFile = {
      timestamp,
      costOnly: true,
      providers: trimModelsDevProviders(providers),
    };
    writeFileSync(cachePath, JSON.stringify(payload), "utf8");
  } catch {
    // Ignore write failure (e.g. read-only filesystem)
  }
}

function isModelsDevProviders(value: Record<string, unknown>): boolean {
  return Object.values(value).some((providerValue) => {
    const provider = asRecord(providerValue);
    return asRecord(provider?.models) !== undefined;
  });
}

function buildCatalogFromProviders(providers: Record<string, unknown>): ModelsDevCostCatalog {
  const catalog: ModelsDevCostCatalog = { exact: new Map(), normalized: new Map() };
  for (const [providerId, providerValue] of Object.entries(providers)) {
    const provider = asRecord(providerValue);
    const models = asRecord(provider?.models);
    if (!models) continue;
    for (const [modelId, modelValue] of Object.entries(models)) {
      const model = asRecord(modelValue) as ModelsDevModelPayload | undefined;
      const standard = parseModelsDevCost(model?.cost);
      if (!standard) continue;
      addModelsDevEntry(catalog, { providerId, modelId, standard });
    }
  }
  return catalog;
}

/** Remember a catalog for the cache file as it is on disk now. */
async function rememberModelsDevCatalog(
  cachePath: string,
  state: ModelsDevCacheState,
  timestamp: number,
  catalog: ModelsDevCostCatalog,
): Promise<void> {
  const stats = await statModelsDevCacheFile(cachePath);
  state.parsed = stats
    ? { mtimeMs: stats.mtimeMs, size: stats.size, timestamp, catalog }
    : undefined;
}

/**
 * Load the cached catalog. The file is read and parsed only when its mtime or size
 * differs from the last read or write in this process.
 */
async function loadModelsDevCacheCatalog(
  cachePath: string,
  state: ModelsDevCacheState,
): Promise<{ timestamp: number; catalog: ModelsDevCostCatalog } | undefined> {
  const stats = await statModelsDevCacheFile(cachePath);
  if (!stats) {
    state.parsed = undefined;
    return undefined;
  }
  const parsed = state.parsed;
  if (parsed && parsed.mtimeMs === stats.mtimeMs && parsed.size === stats.size) {
    return parsed;
  }

  const file = await readModelsDevCacheFile(cachePath);
  if (!file) {
    state.parsed = undefined;
    return undefined;
  }
  const catalog = buildCatalogFromProviders(file.providers);
  if (file.costOnly) {
    state.parsed = { mtimeMs: stats.mtimeMs, size: stats.size, timestamp: file.timestamp, catalog };
  } else {
    // A full cache from an older version: rewrite it with costs only and keep its age.
    writeModelsDevCacheFile(cachePath, file.providers, file.timestamp);
    await rememberModelsDevCatalog(cachePath, state, file.timestamp, catalog);
  }
  return { timestamp: file.timestamp, catalog };
}

function recordFailedModelsDevFetch(state: ModelsDevCacheState): void {
  state.failedFetches += 1;
  const delay = Math.min(
    MODELS_DEV_RETRY_BASE_MS * 2 ** (state.failedFetches - 1),
    MODELS_DEV_RETRY_MAX_MS,
  );
  state.retryAfter = Date.now() + delay;
}

/**
 * Load model prices from models.dev, cached on disk for a day.
 *
 * The parsed catalog is kept in memory and shared between calls; do not modify it.
 * After a failed fetch, the next fetch waits {@link MODELS_DEV_RETRY_BASE_MS}, doubling
 * up to {@link MODELS_DEV_RETRY_MAX_MS}, and the stale cache is used meanwhile.
 * `forceRefresh` skips both the cache age check and that wait.
 */
export async function fetchModelsDevCostMap(
  agentDir?: string,
  forceRefresh = false,
  signal?: AbortSignal,
): Promise<ModelsDevCostCatalog> {
  const cachePath = getModelsDevCachePath(agentDir);
  const state = getModelsDevCacheState(cachePath);
  const cached = await loadModelsDevCacheCatalog(cachePath, state);

  if (!forceRefresh && cached && Date.now() - cached.timestamp < MODELS_DEV_CACHE_TTL_MS) {
    return cached.catalog;
  }
  if (!forceRefresh && Date.now() < state.retryAfter) {
    return cached?.catalog ?? { exact: new Map(), normalized: new Map() };
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), MODELS_DEV_FETCH_TIMEOUT_MS);
  const requestSignal = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
  try {
    const response = await fetch("https://models.dev/api.json", { signal: requestSignal });
    if (response.ok) {
      const providers = asRecord(await response.json());
      if (providers && isModelsDevProviders(providers)) {
        const timestamp = Date.now();
        const catalog = buildCatalogFromProviders(providers);
        writeModelsDevCacheFile(cachePath, providers, timestamp);
        await rememberModelsDevCatalog(cachePath, state, timestamp, catalog);
        state.failedFetches = 0;
        state.retryAfter = 0;
        return catalog;
      }
    }
  } catch {
    // Retain stale cache if network/JSON fails
  } finally {
    clearTimeout(timeoutId);
  }

  // A caller that cancelled, such as a superseded refresh, did not see models.dev fail.
  if (!signal?.aborted) {
    recordFailedModelsDevFetch(state);
  }

  if (cached) {
    return cached.catalog;
  }

  return { exact: new Map(), normalized: new Map() };
}

export function matchModelCost(modelId: string, costCatalog: ModelsDevCostCatalog): ModelCost {
  const entry = findModelsDevEntry(modelId, costCatalog);
  if (!entry) return { ...ZERO_COST };
  return cloneCost(entry.standard);
}

export async function loadMappedModels(
  baseUrlInput: string,
  apiKey: string,
  timeoutMs = MODELS_REQUEST_TIMEOUT_MS,
  agentDir?: string,
  signal?: AbortSignal,
): Promise<MappedModels> {
  const endpoints = resolveEndpoints(baseUrlInput);
  const [remoteModels, costCatalog] = await Promise.all([
    fetchCodexModels(endpoints.modelsUrl, apiKey, timeoutMs, signal),
    fetchModelsDevCostMap(agentDir, false, signal),
  ]);
  const models = remoteModels
    .map((model) => toPiModel(model, costCatalog))
    .filter((model): model is ProviderModelConfig => model !== null);
  // Empty catalog is valid: credentials passed (HTTP 200), just no usable models yet.
  return {
    models,
    inferenceBaseUrl: endpoints.inferenceBaseUrl,
    modelsUrl: endpoints.modelsUrl,
  };
}
