import { withModel } from "./models.js";

export type Json = Record<string, unknown>;
export type Ask = (system: string, user: string, signal?: AbortSignal) => Promise<string>;

/** One capability of the subscription product, covered by one Monid tool. */
export interface Job {
  id: string;
  name: string;
  /** Words to search Monid's catalog with. */
  tool: string;
  /** What to fetch, in plain words. */
  want: string;
}

export interface Plan {
  product: string;
  /** What the subscription does, in a few words. */
  category: string;
  /** Monthly price in USD and where the figure came from. */
  monthly: number;
  priceSource: "user" | "estimate";
  /** What the user wants looked up. */
  subject: string;
  jobs: Job[];
}

export type Event =
  | { t: "plan"; plan: Plan }
  | { t: "job"; id: string; step: "discover" | "found" | "run" | "done" | "fail"; text: string; provider?: string; endpoint?: string; cost?: number; ms?: number; candidates?: number; retry?: boolean }
  /** A run Monid billed that gave nothing usable; it belongs on the receipt but behind no panel. */
  | { t: "spent"; id: string; provider: string; endpoint: string; cost: number }
  | { t: "build" }
  | { t: "fail"; text: string };

export interface Result { job: Job; provider: string; endpoint: string; cost: number; ms: number; data: string }

type Emit = (e: Event) => void;

const API = "https://api.monid.ai/v1";
/** The most one tool run may cost, in USD. Monid enforces it too. */
export const MAX_COST = Number(process.env.MONID_MAX_COST ?? 0.006);
const MAX_DATA = 6000;
export const MAX_JOBS = 4;

export const monidReady = () => !!process.env.MONID_API_KEY;

async function call(path: string, body: unknown, signal?: AbortSignal): Promise<{ status: number; json: Json }> {
  const res = await fetch(API + path, {
    method: body === undefined ? "GET" : "POST",
    headers: { Authorization: `Bearer ${process.env.MONID_API_KEY}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal,
  });
  return { status: res.status, json: ((await res.json().catch(() => null)) ?? {}) as Json };
}

/** A Monid price in USD. Per-result and tiered prices are read as their unit amount. */
export const usd = (price: unknown): number => {
  const p = (price ?? {}) as { amount?: number | { value?: number }; default?: unknown };
  if (p.default) return usd(p.default);
  return typeof p.amount === "number" ? p.amount : (p.amount?.value ?? 0);
};

const NOISE = /^(id|__typename|edit_control|display_text_range|.*_label|.*_language|friends_count|favourites_count|fast_followers_count|.*_id|.*Id|.*_fullname|avatar.*|profile_image.*|thumbnail.*|media.*|entities|cursor|meta|.*_url|permalink|icon.*|banner.*|preview|.*html|.*flair.*|awards?.*|all_awardings|gildings|kids|search_parameters|link|url|.*token|pagination|.*[Ii]mage.*|(author|user)_?[Ll]ocation|author_?[Cc]reated.*|.*_type|.*color.*|.*_enabled|.*_only|is_.*|can_.*|allow_.*|hide.*|send_.*|.*_set|.*_metadata|whitelist.*|wls|pwls|edited|domain|treatment_tags|.*_utc|quarantine|locked|stickied|pinned|spoiler|archived|saved|clicked|visited|name)$/;
const SIGNAL = /title|headline|text|body|snippet|description|summary|score|ups$|upvote|comment|view|like|repl|retweet|share|date|time|created|published|author|user|channel|subreddit|source|price|rating|review|count|volume|rank|position|value|keyword|query|interest|traffic|star|follower/i;

const CORE = /^(title|headline|text|full_?text|body|selftext|content|snippet|description|summary)$/i;
/** What a row says outranks its numbers, which outrank details about who posted it. */
const weight = (k: string) => (CORE.test(k) ? 3 : /^(author|user|owner|channel)./i.test(k) ? (/name$/i.test(k) ? 1 : 0) : SIGNAL.test(k) ? 2 : 0);

interface Fit { text: number; items: number; keys: number }

/** Shrinks a provider payload: drops ids, images, flags and markup, trims text and lists, keeps the fields that carry facts. */
export function compact(value: unknown, fit: Fit = { text: 200, items: 10, keys: 40 }, depth = 0): unknown {
  if (typeof value === "string") return value.length > fit.text ? value.slice(0, fit.text).trimEnd() + "..." : value;
  if (value === null || typeof value !== "object") return value;
  if (depth > 6) return undefined;
  if (Array.isArray(value)) return value.slice(0, fit.items).map((v) => compact(v, fit, depth + 1)).filter((v) => v !== undefined);
  const kept: [string, unknown][] = [];
  for (const [k, v] of Object.entries(value)) {
    if (NOISE.test(k) || v === null || v === "" || typeof v === "boolean") continue;
    const c = compact(v, fit, depth + 1);
    if (c === undefined || (typeof c === "object" && c !== null && !Object.keys(c).length)) continue;
    kept.push([k, c]);
  }
  // Wide records keep their fact-bearing fields first.
  if (kept.length > fit.keys) kept.sort((x, y) => weight(y[0]) - weight(x[0]));
  return Object.fromEntries(kept.slice(0, fit.keys));
}

const FITS: Fit[] = [
  { text: 200, items: 10, keys: 40 },
  { text: 160, items: 10, keys: 12 },
  { text: 110, items: 10, keys: 8 },
  { text: 90, items: 8, keys: 6 },
  { text: 70, items: 6, keys: 5 },
];

/** The payload as JSON within a prompt budget: the loosest trim that fits, so rows are dropped last. */
export function fitted(output: unknown, budget = MAX_DATA): string {
  let json = "";
  for (const fit of FITS) {
    json = JSON.stringify(compact(output, fit)) ?? "";
    if (json.length <= budget) return json;
  }
  return json.slice(0, budget);
}

/** The first JSON object in a model reply. */
export function firstObject(text: string): Json | null {
  const start = text.indexOf("{");
  for (let end = text.lastIndexOf("}"); start >= 0 && end > start; end = text.lastIndexOf("}", end - 1)) {
    try {
      return JSON.parse(text.slice(start, end + 1)) as Json;
    } catch {
      // Try a shorter slice.
    }
  }
  return null;
}

export const askWith = (): Ask => async (system, user, signal) => {
  const res = await withModel((client, model) => client.chat.completions.create({ model, messages: [{ role: "system", content: system }, { role: "user", content: user }] }, { signal }));
  return res.choices[0]?.message?.content ?? "";
};

const PLAN = `You plan how to replace a paid monthly software subscription with pay-per-call data tools from Monid, a catalog of thousands of APIs: web and Google search, SEO (keyword volume, backlinks, traffic estimates, SERP), Google Trends, news, Reddit, X, YouTube, TikTok, Instagram, LinkedIn jobs, Hacker News, GitHub, Amazon and other shopping data, app store reviews, Google Maps places and reviews, stocks, crypto, weather, domain and company data.

The user names a subscription product, or just a job, and what they want looked up. Reply with one JSON object and nothing else:
{"product": "<the subscription being replaced; if the user named none, the best-known paid tool for this job>",
 "category": "<what that product does, 2 to 4 words>",
 "monthly": <its typical monthly price in USD for the plan most people buy, a number>,
 "subject": "<the brand, keyword, domain, product or topic to look up>",
 "jobs": [{"id": "a", "name": "<panel title, 2 to 3 words>", "tool": "<3 to 5 words to search the tool catalog, e.g. 'reddit search posts'>", "want": "<one sentence: exactly what to fetch for this subject>"}]}

Rules for jobs
- 3 or 4 jobs, ids "a" to "d". Each is one capability that product is actually paid for, and each must use a different kind of tool or source.
- Only read-only lookups that one API call can answer. Nothing that needs a login, private account data, sending, posting or weeks of history.
- Prefer sources that return lists with numbers (scores, volumes, prices, counts, dates), since they become charts and tables.
- If the user gave no subject, choose a sensible well-known one for a demo.`;

const PICK = `You operate Monid data tools. For each job you get what to fetch and candidate tools with their input schemas. For every job choose the one tool most likely to return it and write its input.
Reply with one JSON object and nothing else, keyed by job id: {"a": {"tool": <number>, "input": {"queryParams": {...}, "body": {...}, "pathParams": {...}}}, "b": {...}}
Include only the input sections the tool's schema has. Fill every required field, use the schema's exact field names and types, and ask for about 10 results when the tool has a limit.
Make search text short but unambiguous: a brand that is also a common word needs a qualifier (for example "Notion app"). Unless the job asks for the newest items, when a search tool lets you choose, sort by relevance or popularity ("top") rather than newest ("latest"), over the past month rather than the past day. Among tools that would do equally well prefer the faster one, then the cheaper one.
A call may cost at most $${MAX_COST}. When a tool's price depends on its input, keep the input small enough to stay under that; you cannot raise the limit.`;

const cleanJob = (j: unknown, i: number): Job | null => {
  const o = (j ?? {}) as Json;
  if (typeof o.tool !== "string" || typeof o.name !== "string") return null;
  return { id: "abcd"[i], name: o.name.slice(0, 40), tool: o.tool.slice(0, 80), want: String(o.want ?? o.name).slice(0, 300) };
};

/** Turns the user's words into the product being replaced and the jobs that cover it. */
export async function plan(request: string, price: number | undefined, ask: Ask, signal?: AbortSignal): Promise<Plan> {
  const raw = firstObject(await ask(PLAN, request, signal));
  const jobs = (Array.isArray(raw?.jobs) ? raw.jobs : []).slice(0, MAX_JOBS).map(cleanJob).filter((j): j is Job => !!j);
  if (!raw || !jobs.length) throw new Error("Could not plan a replacement for that. Name a subscription and what you want from it.");
  const guess = Number(raw.monthly);
  return {
    product: String(raw.product ?? "Subscription").slice(0, 60),
    category: String(raw.category ?? "").slice(0, 60),
    monthly: price && price > 0 ? price : guess > 0 && guess < 100000 ? guess : 0,
    priceSource: price && price > 0 ? "user" : "estimate",
    subject: String(raw.subject ?? "").slice(0, 120),
    jobs,
  };
}

async function finish(run: Json, signal?: AbortSignal): Promise<Json> {
  for (let i = 0; i < 12 && run.status === "RUNNING" && typeof run.runId === "string"; i++) {
    await new Promise((r) => setTimeout(r, 1500));
    const next = (await call(`/runs/${run.runId}`, undefined, signal)).json;
    // A failed poll says nothing about the run; it is still going as far as we know.
    if (typeof next.status === "string") run = next;
  }
  return run;
}

interface Tool { provider: string; endpoint: string; price: number; secs: number; description: string; input: unknown; notes: unknown }
interface Lane { job: Job; tools: Tool[]; result?: Result; failure?: string; dead?: boolean }

const SLOW_MS = 12000;

/** Finds read-only tools for one job that fit the cost cap and answer quickly, and reads their schemas. Discovery and inspection are free. */
async function shortlist(job: Job, emit: Emit, signal?: AbortSignal): Promise<Lane> {
  emit({ t: "job", id: job.id, step: "discover", text: `Searching Monid for "${job.tool}"` });
  const found = await call("/discover", { query: job.tool, limit: 10, readonly: true }, signal);
  const p50 = (r: Json) => (((r.metrics as Json | undefined)?.runTimeMs as Json | undefined)?.p50 as number | undefined) ?? 6000;
  const results = ((found.json.results as Json[] | undefined) ?? [])
    // Free tiers share one hourly quota across every caller, so a public page cannot rely on them.
    .filter((r) => usd(r.price) <= MAX_COST && usd(r.price) > 0 && p50(r) <= SLOW_MS)
    .slice(0, 4);
  if (!results.length) {
    emit({ t: "job", id: job.id, step: "fail", text: found.status === 401 ? "Monid key rejected" : "No tool under the price cap" });
    return { job, tools: [], dead: true };
  }
  const tools = await Promise.all(
    results.map(async (r) => {
      const detail = (await call("/inspect", { provider: r.provider, endpoint: r.endpoint }, signal)).json;
      return { provider: String(r.provider), endpoint: String(r.endpoint), price: usd(detail.price ?? r.price), secs: Math.round(p50(r) / 100) / 10, description: `${r.description} ${String(detail.summary ?? "").slice(0, 500)}`, input: detail.input ?? detail.inputSchema, notes: detail.notes };
    }),
  );
  emit({ t: "job", id: job.id, step: "found", text: `${tools.length} tools from $${Math.min(...tools.map((t) => t.price))} a call`, candidates: tools.length });
  return { job, tools };
}

/** An input schema cut to what choosing and filling it needs: field names, types, enums, required, and short descriptions. */
export function slim(schema: unknown, depth = 0): unknown {
  if (typeof schema === "string") return schema.length > 140 ? schema.slice(0, 140) + "..." : schema;
  if (schema === null || typeof schema !== "object" || depth > 7) return schema;
  if (Array.isArray(schema)) return schema.slice(0, 12).map((v) => slim(v, depth + 1));
  const out: Json = {};
  for (const [k, v] of Object.entries(schema)) {
    if (/^(x-.*|title|examples?|additionalProperties|maxLength|minLength|\$schema|cursor|page_token|pageToken)$/.test(k)) continue;
    out[k] = slim(v, depth + 1);
  }
  return out;
}

const menu = (lane: Lane) =>
  `Job ${lane.job.id}: ${lane.job.want}\n` +
  lane.tools.map((t, i) => `Tool ${i}: ${t.provider} ${t.endpoint}, $${t.price} per call, usually answers in ${t.secs}s\n${t.description}\nInput schema: ${(JSON.stringify(slim(t.input)) ?? "{}").slice(0, 2400)}\nNotes: ${JSON.stringify(t.notes ?? []).slice(0, 400)}`).join("\n") +
  (lane.failure ?? "");

/** Runs the tool chosen for one job. Sets the lane's result, or the reason to give the model for a second try. */
async function runLane(lane: Lane, pick: Json | undefined, retry: boolean, emit: Emit, signal?: AbortSignal): Promise<void> {
  const id = lane.job.id;
  const tool = lane.tools[Number(pick?.tool)];
  if (!tool || !pick) {
    lane.failure = `\nYou gave no valid choice for this job. Reply with a tool number from 0 to ${lane.tools.length - 1} and its input.`;
    return;
  }
  if (process.env.MONID_DEBUG) console.error("pick", id, tool.provider, tool.endpoint, JSON.stringify(pick.input).slice(0, 300), "of", lane.tools.map((t) => `${t.provider}${t.endpoint}`).join(" "));
  emit({ t: "job", id, step: "run", text: `${tool.provider} ${tool.endpoint}`, provider: tool.provider, endpoint: tool.endpoint, retry });
  const t0 = Date.now();
  const started = await call("/run", { provider: tool.provider, endpoint: tool.endpoint, input: pick.input ?? {}, maxCost: MAX_COST }, signal);
  const run = await finish(started.json, signal);
  const provider = (run.providerResponse ?? {}) as { httpStatus?: number; error?: unknown };
  const micro = ((run.billing as Json | undefined)?.reportedCost as { value?: number } | undefined)?.value;
  if (run.status === "COMPLETED" && (provider.httpStatus ?? 200) < 400 && run.output != null) {
    const data = fitted(run.output);
    if (data.length > 20) {
      const cost = typeof micro === "number" ? micro / 1e6 : tool.price;
      const ms = Date.now() - t0;
      emit({ t: "job", id, step: "done", text: `${tool.provider} ${tool.endpoint}`, provider: tool.provider, endpoint: tool.endpoint, cost, ms });
      lane.result = { job: lane.job, provider: tool.provider, endpoint: tool.endpoint, cost, ms, data };
      return;
    }
  }
  if (typeof micro === "number" && micro > 0) emit({ t: "spent", id, provider: tool.provider, endpoint: tool.endpoint, cost: micro / 1e6 });
  const why = JSON.stringify(provider.error ?? run.message ?? run.reason ?? started.json.message ?? started.json.error ?? run.status ?? started.status).slice(0, 300);
  if (process.env.MONID_DEBUG) console.error(id, tool.provider, tool.endpoint, JSON.stringify(pick.input).slice(0, 300), why, JSON.stringify(run.output ?? null).slice(0, 200));
  lane.failure = `\nYour last choice for this job, tool ${pick.tool} with input ${JSON.stringify(pick.input).slice(0, 400)}, failed or came back empty: ${why}. Fix the input or choose another tool.`;
  // A run still going may yet be billed; starting another would pay twice.
  if (started.status === 402 || run.status === "BLOCKED" || run.status === "RUNNING") lane.dead = true;
}

/**
 * Covers every job of the plan through Monid, in parallel: shortlist tools, let the model choose and fill one per job in a single call, run them.
 * Jobs that fail get one more round on a corrected input or another tool. Returns the jobs that produced data.
 */
export async function coverAll(p: Plan, ask: Ask, emit: Emit, signal?: AbortSignal): Promise<Result[]> {
  const guard = async (id: string, work: () => Promise<void>) => {
    try {
      await work();
    } catch (e) {
      if (signal?.aborted) throw e;
      if (process.env.MONID_DEBUG) console.error(id, e);
      const lane = lanes.find((l) => l.job.id === id);
      if (lane) lane.dead = true;
    }
  };
  const lanes: Lane[] = [];
  await Promise.all(p.jobs.map((job) => guard(job.id, async () => void lanes.push(await shortlist(job, emit, signal)))));
  for (let round = 0; round < 2; round++) {
    const open = lanes.filter((l) => !l.result && !l.dead);
    if (!open.length) break;
    const picks = firstObject(await ask(PICK, `Subject: ${p.subject}\n\n${open.map(menu).join("\n\n")}`, signal)) ?? {};
    await Promise.all(open.map((lane) => guard(lane.job.id, () => runLane(lane, picks[lane.job.id] as Json | undefined, round > 0, emit, signal))));
  }
  for (const lane of lanes) if (!lane.result && lane.tools.length) emit({ t: "job", id: lane.job.id, step: "fail", text: "No data came back" });
  return p.jobs.map((j) => lanes.find((l) => l.job.id === j.id)?.result).filter((r): r is Result => !!r);
}
