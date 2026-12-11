import "server-only";
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { dataDir, ensureDir } from "./config";
import { writeAtomic } from "./state";
import { mask } from "./secrets";
import type { Intent } from "@/lib/blog-verify";

/**
 * Keyword demand sources: Semrush (API key) and Google Keyword Planner (Google Ads API).
 *
 * Keys live in data/integrations/keys.json (mode 600, git-ignored), apart from the engine's
 * secrets so they are never passed to another process. The browser only ever sees masked hints.
 */

export class IntegrationError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export interface IntegrationDeps {
  fetcher?: typeof fetch;
  now?: () => number;
}

interface Keys {
  semrush?: { apiKey: string };
  ads?: { developerToken: string; clientId: string; clientSecret: string; customerId: string; loginCustomerId?: string; refreshToken?: string; version?: string };
}

/** Country used for search volume, for both Semrush (database) and Keyword Planner (geo target). */
export const COUNTRIES = {
  us: { name: "United States", semrush: "us", geo: 2840 },
  uk: { name: "United Kingdom", semrush: "uk", geo: 2826 },
  ca: { name: "Canada", semrush: "ca", geo: 2124 },
  au: { name: "Australia", semrush: "au", geo: 2036 },
  in: { name: "India", semrush: "in", geo: 2356 },
  pk: { name: "Pakistan", semrush: "pk", geo: 2586 },
  ae: { name: "United Arab Emirates", semrush: "ae", geo: 2784 },
  de: { name: "Germany", semrush: "de", geo: 2276 },
} as const;
export type Country = keyof typeof COUNTRIES;

const dir = () => path.join(dataDir(), "integrations");
const keysFile = () => path.join(dir(), "keys.json");
const settingsFile = () => path.join(dir(), "settings.json");
const cacheFile = () => path.join(dir(), "demand-cache.json");

function readJson<T>(file: string, fallback: T): T {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch {
    return fallback;
  }
}
function readKeys(): Keys {
  return readJson<Keys>(keysFile(), {});
}
function writeKeys(k: Keys) {
  ensureDir(dir());
  writeAtomic(keysFile(), JSON.stringify(k));
  fs.chmodSync(keysFile(), 0o600);
}

export function demandCountry(): Country {
  const c = readJson<{ country?: string }>(settingsFile(), {}).country;
  return c && c in COUNTRIES ? (c as Country) : "us";
}
export function setDemandCountry(c: Country) {
  ensureDir(dir());
  writeAtomic(settingsFile(), JSON.stringify({ country: c }));
}

// ------------------------------------------------------------------ status (never returns a secret)

export function integrationStatus() {
  const k = readKeys();
  const ads = k.ads;
  return {
    country: demandCountry(),
    countries: Object.entries(COUNTRIES).map(([code, c]) => ({ code, name: c.name })),
    semrush: { configured: Boolean(k.semrush?.apiKey), hint: k.semrush?.apiKey ? mask(k.semrush.apiKey) : null },
    keywordPlanner: {
      configured: Boolean(ads?.developerToken && ads.clientId && ads.clientSecret && ads.customerId),
      connected: Boolean(ads?.refreshToken),
      customerId: ads?.customerId ?? null,
      loginCustomerId: ads?.loginCustomerId ?? null,
      clientIdHint: ads?.clientId ? mask(ads.clientId) : null,
      developerTokenHint: ads?.developerToken ? mask(ads.developerToken) : null,
      version: ads?.version ?? null,
    },
  };
}

const cleanId = (s: string) => s.replace(/[\s-]/g, "");
const plain = (s: string, what: string, max = 300) => {
  const v = s.trim();
  if (!v) throw new IntegrationError(422, `${what} is empty.`);
  if (v.length > max || /[\s"'`\\]/.test(v)) throw new IntegrationError(422, `${what} has spaces or quotes in it. Copy it again.`);
  return v;
};

export function saveSemrushKey(apiKey: string | null) {
  const k = readKeys();
  if (apiKey === null) delete k.semrush;
  else k.semrush = { apiKey: plain(apiKey, "The Semrush API key", 100) };
  writeKeys(k);
}

export function saveAdsConfig(input: { developerToken?: string; clientId?: string; clientSecret?: string; customerId?: string; loginCustomerId?: string; refreshToken?: string } | null) {
  const k = readKeys();
  if (input === null) {
    delete k.ads;
    writeKeys(k);
    return;
  }
  const cur = k.ads ?? { developerToken: "", clientId: "", clientSecret: "", customerId: "" };
  const next = { ...cur };
  if (input.developerToken) next.developerToken = plain(input.developerToken, "The developer token", 100);
  if (input.clientId) {
    next.clientId = plain(input.clientId, "The OAuth client ID");
    if (!/\.apps\.googleusercontent\.com$/.test(next.clientId)) throw new IntegrationError(422, "The OAuth client ID should end in .apps.googleusercontent.com.");
  }
  if (input.clientSecret) next.clientSecret = plain(input.clientSecret, "The OAuth client secret", 200);
  if (input.customerId) {
    next.customerId = cleanId(input.customerId);
    if (!/^\d{10}$/.test(next.customerId)) throw new IntegrationError(422, "The Google Ads customer ID has 10 digits, like 123-456-7890.");
  }
  if (input.loginCustomerId !== undefined) {
    const v = cleanId(input.loginCustomerId);
    if (v && !/^\d{10}$/.test(v)) throw new IntegrationError(422, "The manager account ID has 10 digits, like 123-456-7890.");
    next.loginCustomerId = v || undefined;
  }
  if (input.refreshToken) next.refreshToken = plain(input.refreshToken, "The refresh token", 1000);
  if (input.clientId && input.clientId !== cur.clientId) next.refreshToken = input.refreshToken ? next.refreshToken : undefined; // a new client needs a new consent
  k.ads = next;
  writeKeys(k);
}

// ------------------------------------------------------------------ demand cache (saves Semrush units)

interface Demand {
  source: "Semrush" | "Google Keyword Planner";
  phrase: string;
  country: Country;
  volume: number | null; // null = the source has no data for this phrase
  cpc: number | null;
  competition: string | null;
  intent: Intent | null;
  intents: Intent[];
  fetchedAt: string;
}
export type { Demand };

const CACHE_DAYS = 30;
function cached(key: string, now: number): Demand | null {
  const c = readJson<Record<string, Demand>>(cacheFile(), {})[key];
  return c && now - Date.parse(c.fetchedAt) < CACHE_DAYS * 86_400_000 ? c : null;
}
function remember(key: string, d: Demand) {
  const all = readJson<Record<string, Demand>>(cacheFile(), {});
  all[key] = d;
  ensureDir(dir());
  writeAtomic(cacheFile(), JSON.stringify(all));
}

async function get(url: string, deps: IntegrationDeps, init: RequestInit = {}, what: string): Promise<Response> {
  try {
    return await (deps.fetcher ?? fetch)(url, { ...init, signal: AbortSignal.timeout(30_000) });
  } catch (e) {
    throw new IntegrationError(502, `Cannot reach ${what}: ${(e as Error).message}`);
  }
}

// ------------------------------------------------------------------ Semrush

const SEMRUSH_INTENT: Record<string, Intent> = { "0": "commercial", "1": "informational", "2": "navigational", "3": "transactional" };

function semrushError(text: string): IntegrationError {
  if (/WRONG KEY|INVALID KEY|120|131/i.test(text)) return new IntegrationError(401, "Semrush refused the API key. Copy it again from Semrush → Subscription info → API units.");
  if (/BALANCE IS ZERO|132|133/i.test(text)) return new IntegrationError(402, "Your Semrush API units are used up. Add units in Semrush, then try again.");
  if (/134|135|ACCESS/i.test(text)) return new IntegrationError(403, "This Semrush plan has no API access (it needs the Business plan or API units).");
  return new IntegrationError(502, `Semrush: ${text.slice(0, 160)}`);
}

/** Checks the key without spending units. Returns the remaining API units. */
export async function testSemrush(deps: IntegrationDeps = {}): Promise<{ units: number }> {
  const key = readKeys().semrush?.apiKey;
  if (!key) throw new IntegrationError(412, "Add the Semrush API key first.");
  const res = await get(`https://www.semrush.com/users/countapiunits.html?key=${encodeURIComponent(key)}`, deps, {}, "Semrush");
  const text = (await res.text()).trim();
  if (!res.ok || !/^\d+$/.test(text)) throw semrushError(text || `HTTP ${res.status}`);
  return { units: Number(text) };
}

export async function semrushDemand(phrase: string, deps: IntegrationDeps = {}): Promise<Demand | null> {
  const key = readKeys().semrush?.apiKey;
  if (!key || !phrase.trim()) return null;
  const country = demandCountry();
  const now = (deps.now ?? Date.now)();
  const ck = `semrush:${country}:${phrase.toLowerCase().trim()}`;
  const hit = cached(ck, now);
  if (hit) return hit;
  const url = `https://api.semrush.com/?type=phrase_this&key=${encodeURIComponent(key)}&phrase=${encodeURIComponent(phrase.trim())}&database=${COUNTRIES[country].semrush}&export_columns=Ph,Nq,Cp,Co,In`;
  const res = await get(url, deps, {}, "Semrush");
  const text = (await res.text()).trim();
  const base = { source: "Semrush" as const, phrase: phrase.trim(), country, fetchedAt: new Date(now).toISOString() };
  if (/^ERROR 50 /.test(text)) {
    const d: Demand = { ...base, volume: null, cpc: null, competition: null, intent: null, intents: [] };
    remember(ck, d);
    return d;
  }
  if (!res.ok || text.startsWith("ERROR")) throw semrushError(text || `HTTP ${res.status}`);
  const [head, row] = text.split(/\r?\n/);
  const cols = head.split(";").map((h) => h.trim().toLowerCase());
  const vals = (row ?? "").split(";");
  const at = (name: string) => vals[cols.findIndex((c) => c.startsWith(name))]?.trim() ?? "";
  const intents = at("intent").split(",").map((x) => SEMRUSH_INTENT[x.trim()]).filter(Boolean) as Intent[];
  const d: Demand = {
    ...base,
    volume: at("search volume") ? Number(at("search volume")) : null,
    cpc: at("cpc") ? Number(at("cpc")) : null,
    competition: at("competition") || null,
    intent: intents[0] ?? null,
    intents,
  };
  remember(ck, d);
  return d;
}

// ------------------------------------------------------------------ Google Keyword Planner (Google Ads API)

const ADS_SCOPE = "https://www.googleapis.com/auth/adwords";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
/** Newest first; the first one Google answers is remembered. Versions retire about a year after release. */
const ADS_VERSIONS = ["v26", "v25", "v24", "v23", "v22", "v21", "v20"];

const states = new Map<string, number>();

/** Start of the "Connect Google Ads" consent. The redirect URI is this app's own callback. */
export function adsConsentUrl(origin: string, now = Date.now()): string {
  const ads = readKeys().ads;
  if (!ads?.clientId || !ads.clientSecret) throw new IntegrationError(412, "Save the OAuth client ID and secret first.");
  for (const [s, exp] of states) if (exp < now) states.delete(s);
  const state = randomBytes(16).toString("hex");
  states.set(state, now + 10 * 60_000);
  const q = new URLSearchParams({ client_id: ads.clientId, redirect_uri: `${origin}/api/integrations/google-ads/callback`, response_type: "code", scope: ADS_SCOPE, access_type: "offline", prompt: "consent", state });
  return `https://accounts.google.com/o/oauth2/v2/auth?${q}`;
}

export async function adsFinishConsent(origin: string, code: string, state: string, deps: IntegrationDeps = {}) {
  const exp = states.get(state);
  states.delete(state);
  if (!exp || exp < (deps.now ?? Date.now)()) throw new IntegrationError(400, "This sign-in link expired or did not come from AuditPilot. Click Connect again.");
  const ads = readKeys().ads;
  if (!ads?.clientId || !ads.clientSecret) throw new IntegrationError(412, "Save the OAuth client ID and secret first.");
  const res = await get(TOKEN_URL, deps, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "authorization_code", code, client_id: ads.clientId, client_secret: ads.clientSecret, redirect_uri: `${origin}/api/integrations/google-ads/callback` }).toString(),
  }, "Google");
  const j = (await res.json().catch(() => ({}))) as { refresh_token?: string; error_description?: string; error?: string };
  if (!res.ok || !j.refresh_token) throw new IntegrationError(401, `Google did not return a refresh token${j.error_description ? `: ${j.error_description}` : j.error ? `: ${j.error}` : ""}.`);
  saveAdsConfig({ refreshToken: j.refresh_token });
}

const adsTokens = new Map<string, { token: string; exp: number }>();

async function adsAccessToken(deps: IntegrationDeps): Promise<string> {
  const ads = readKeys().ads;
  if (!ads?.refreshToken) throw new IntegrationError(412, "Google Ads is not connected. Click Connect Google Ads in Settings.");
  const now = (deps.now ?? Date.now)();
  const c = adsTokens.get(ads.refreshToken);
  if (c && c.exp - 60_000 > now) return c.token;
  const res = await get(TOKEN_URL, deps, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "refresh_token", refresh_token: ads.refreshToken, client_id: ads.clientId, client_secret: ads.clientSecret }).toString(),
  }, "Google");
  const j = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error?: string };
  if (!res.ok || !j.access_token) throw new IntegrationError(401, `Google refused the saved sign-in${j.error ? ` (${j.error})` : ""}. Click Connect Google Ads again.`);
  adsTokens.set(ads.refreshToken, { token: j.access_token, exp: now + (j.expires_in ?? 3600) * 1000 });
  return j.access_token;
}

interface AdsResult {
  text: string;
  keywordMetrics?: { avgMonthlySearches?: string; competition?: string; lowTopOfPageBidMicros?: string; highTopOfPageBidMicros?: string };
}

async function adsHistorical(phrases: string[], deps: IntegrationDeps): Promise<AdsResult[]> {
  const ads = readKeys().ads;
  if (!ads?.developerToken || !ads.customerId) throw new IntegrationError(412, "Add the Google Ads developer token and customer ID first.");
  const token = await adsAccessToken(deps);
  const body = JSON.stringify({ keywords: phrases, language: "languageConstants/1000", geoTargetConstants: [`geoTargetConstants/${COUNTRIES[demandCountry()].geo}`], keywordPlanNetwork: "GOOGLE_SEARCH" });
  const headers: Record<string, string> = { Authorization: `Bearer ${token}`, "developer-token": ads.developerToken, "Content-Type": "application/json" };
  if (ads.loginCustomerId) headers["login-customer-id"] = ads.loginCustomerId;
  const versions = ads.version ? [ads.version, ...ADS_VERSIONS.filter((v) => v !== ads.version)] : ADS_VERSIONS;
  for (const v of versions) {
    const res = await get(`https://googleads.googleapis.com/${v}/customers/${ads.customerId}:generateKeywordHistoricalMetrics`, deps, { method: "POST", headers, body }, "Google Ads");
    if (res.status === 404) continue; // this API version does not exist (yet, or any more)
    const j = (await res.json().catch(() => ({}))) as { results?: AdsResult[]; error?: { message?: string; details?: Array<{ errors?: Array<{ message?: string; errorCode?: Record<string, string> }> }> } };
    if (res.ok) {
      if (ads.version !== v) {
        const k = readKeys();
        if (k.ads) writeKeys({ ...k, ads: { ...k.ads, version: v } });
      }
      return j.results ?? [];
    }
    const detail = j.error?.details?.[0]?.errors?.[0];
    const code = detail?.errorCode ? Object.values(detail.errorCode)[0] : "";
    const msg = detail?.message ?? j.error?.message ?? `HTTP ${res.status}`;
    if (/DEVELOPER_TOKEN_NOT_APPROVED|DEVELOPER_TOKEN_PROHIBITED/.test(code)) throw new IntegrationError(403, "Your Google Ads developer token is only approved for test accounts. Apply for Basic access in the Google Ads API Center.");
    if (/USER_PERMISSION_DENIED|CUSTOMER_NOT_ENABLED/.test(code)) throw new IntegrationError(403, "The Google account you connected cannot use this Ads customer ID. Check the customer ID (and the manager account ID if you use one).");
    if (res.status === 401) throw new IntegrationError(401, "Google refused the saved sign-in. Click Connect Google Ads again.");
    throw new IntegrationError(res.status >= 400 && res.status < 600 ? res.status : 502, `Google Ads: ${msg}`);
  }
  throw new IntegrationError(502, "No supported Google Ads API version answered. AuditPilot needs an update for the current Google Ads API version.");
}

export async function testKeywordPlanner(deps: IntegrationDeps = {}) {
  const r = await adsHistorical(["seo"], deps);
  return { ok: true, sample: r[0]?.keywordMetrics?.avgMonthlySearches ?? null };
}

export async function keywordPlannerDemand(phrase: string, deps: IntegrationDeps = {}): Promise<Demand | null> {
  if (!integrationStatus().keywordPlanner.connected || !phrase.trim()) return null;
  const country = demandCountry();
  const now = (deps.now ?? Date.now)();
  const ck = `kp:${country}:${phrase.toLowerCase().trim()}`;
  const hit = cached(ck, now);
  if (hit) return hit;
  const r = (await adsHistorical([phrase.trim()], deps))[0];
  const m = r?.keywordMetrics;
  const d: Demand = {
    source: "Google Keyword Planner",
    phrase: phrase.trim(),
    country,
    volume: m?.avgMonthlySearches != null ? Number(m.avgMonthlySearches) : null,
    cpc: m?.highTopOfPageBidMicros ? Number(m.highTopOfPageBidMicros) / 1e6 : null,
    competition: m?.competition ?? null,
    intent: null,
    intents: [],
    fetchedAt: new Date(now).toISOString(),
  };
  remember(ck, d);
  return d;
}
