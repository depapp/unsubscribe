import { createParser } from "@openuidev/lang-core";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { allow, buildUserMessage, parseRequest, renumber, usedJobs } from "../server/generate";
import { compact, coverAll, firstObject, fitted, plan, slim, usd, type Event, type Plan } from "../server/monid";
import { clean, split } from "../src/api";
import { EXAMPLES } from "../src/openui/prompt";
import spec from "../src/openui/spec.json";

const parse = (text: string) => createParser(spec.schema as never).parse(text) as { root: { typeName?: string } | null; meta: { errors?: unknown[]; unresolved?: string[] } };

describe("OpenUI programs", () => {
  it("the prompt's examples and the recorded board parse without errors", () => {
    const programs = [...EXAMPLES.map((e) => e.slice(e.indexOf("root ="))), readFileSync(new URL("../server/fixture.oui", import.meta.url), "utf8")];
    for (const program of programs) {
      const result = parse(program);
      expect(result.root?.typeName).toBe("Board");
      expect(result.meta.errors ?? []).toEqual([]);
      expect(result.meta.unresolved ?? []).toEqual([]);
    }
  });
});

describe("stream", () => {
  const E = "\u001e";
  it("separates event lines from program text and holds back a partial event", () => {
    const raw = `${E}{"t":"build"}\nroot = Board("A", "b", [])\n${E}{"t":"job","id":"a"`;
    const { events, program } = split(raw);
    expect(events).toEqual([{ t: "build" }]);
    expect(program).toBe('root = Board("A", "b", [])');
  });
  it("drops a malformed event without losing the program", () => {
    expect(split(`${E}{oops\nroot = 1\n`)).toEqual({ events: [], program: "root = 1\n" });
  });
  it("strips code fences and the Gateway envelope", () => {
    expect(clean('```\nroot = Board("A", "b", [])\n```\n]]>openui:end')).toBe('root = Board("A", "b", [])');
  });
});

describe("requests", () => {
  it("requires a request and bounds the fields", () => {
    expect(() => parseRequest({})).toThrow();
    const r = parseRequest({ request: "x".repeat(900), price: -3, product: 7 });
    expect(r.request).toHaveLength(400);
    expect(r.price).toBeUndefined();
    expect(r.product).toBeUndefined();
    expect(parseRequest({ request: "a", price: "129" }).price).toBe(129);
  });
  it("limits each caller per minute and forgets old hits", () => {
    const ip = "9.9.9.9";
    expect([1, 2, 3, 4, 5].map(() => allow(ip, 1000))).toEqual([true, true, true, true, false]);
    expect(allow(ip, 62_000)).toBe(true);
  });
  it("gives a follow-up's jobs ids the board does not use", () => {
    const board = 'a = Panel("Reddit", "a", [x])\nb = Panel("News \\"now\\"", "j1", [y], true)';
    expect([...usedJobs(board)]).toEqual(["a", "j1"]);
    const p = { jobs: [{ id: "a", name: "n", tool: "t", want: "w" }, { id: "b", name: "n", tool: "t", want: "w" }] } as Plan;
    expect(renumber(p, board).jobs.map((j) => j.id)).toEqual(["j2", "j3"]);
    expect(renumber(p).jobs.map((j) => j.id)).toEqual(["a", "b"]);
  });
  it("tells the model which jobs failed", () => {
    const p: Plan = { product: "P", category: "c", monthly: 1, priceSource: "user", subject: "s", jobs: [{ id: "a", name: "A", tool: "t", want: "w" }, { id: "b", name: "B", tool: "t", want: "w" }] };
    const msg = buildUserMessage({ request: "go" }, p, [{ job: p.jobs[0], provider: "x", endpoint: "/y", cost: 0, ms: 1, data: "[1]" }]);
    expect(msg).toContain('Job a "A" (w) from x /y:\n[1]');
    expect(msg).toContain('Job b "B" failed');
  });
});

describe("payloads", () => {
  it("reads flat, nested and tiered Monid prices", () => {
    expect(usd({ amount: 0.002 })).toBe(0.002);
    expect(usd({ amount: { value: 0.0003, currency: "USD" } })).toBe(0.0003);
    expect(usd({ default: { amount: { value: 0.01 } } })).toBe(0.01);
    expect(usd(undefined)).toBe(0);
  });
  it("drops ids, images and flags and trims long text", () => {
    expect(compact({ id: 1, post_id: "t3", title: "T", thumbnail: "x", is_video: false, over_18: true, score: 0, selftext: "a".repeat(300) })).toEqual({ title: "T", score: 0, selftext: "a".repeat(200) + "..." });
  });
  it("fits wide records into the budget by trimming fields before rows", () => {
    const row = (i: number) => ({ title: `Post ${i} ` + "t".repeat(150), score: i, ...Object.fromEntries(Array.from({ length: 60 }, (_, k) => [`extra${k}`, "v".repeat(40)])) });
    const json = fitted({ posts: Array.from({ length: 10 }, (_, i) => row(i)) }, 4200);
    expect(json.length).toBeLessThanOrEqual(4200);
    const posts = (JSON.parse(json) as { posts: { title: string; score: number }[] }).posts;
    expect(posts.length).toBeGreaterThanOrEqual(6);
    expect(posts.every((p) => p.title.startsWith("Post") && typeof p.score === "number")).toBe(true);
  });
  it("finds the JSON object in a chatty model reply", () => {
    expect(firstObject('Sure!\n```json\n{"a": {"tool": 1}}\n```')).toEqual({ a: { tool: 1 } });
    expect(firstObject("no json")).toBeNull();
  });
  it("slims a schema but keeps names, types, enums and required", () => {
    const s = slim({ body: { type: "object", title: "X", additionalProperties: false, required: ["q"], properties: { q: { type: "string", description: "d".repeat(300), examples: ["a"] }, cursor: { type: "string" }, mode: { enum: ["top", "latest"] } } } }) as never as { body: { required: string[]; properties: Record<string, { description?: string; enum?: string[] }> } };
    expect(s.body.required).toEqual(["q"]);
    expect(Object.keys(s.body.properties)).toEqual(["q", "mode"]);
    expect(s.body.properties.q.description!.length).toBeLessThan(150);
    expect(s.body.properties.mode.enum).toEqual(["top", "latest"]);
  });
});

describe("plan", () => {
  it("keeps the user's price over the model's guess and caps jobs at four", async () => {
    const jobs = Array.from({ length: 6 }, (_, i) => ({ name: `J${i}`, tool: "t", want: "w" }));
    const p = await plan("x", 129, async () => JSON.stringify({ product: "Ahrefs", category: "SEO", monthly: 999, subject: "linear.app", jobs }));
    expect(p.monthly).toBe(129);
    expect(p.priceSource).toBe("user");
    expect(p.jobs.map((j) => j.id)).toEqual(["a", "b", "c", "d"]);
  });
  it("labels the model's price as an estimate and rejects a reply with no jobs", async () => {
    const p = await plan("x", undefined, async () => JSON.stringify({ product: "P", monthly: 49, jobs: [{ name: "J", tool: "t" }] }));
    expect([p.monthly, p.priceSource]).toEqual([49, "estimate"]);
    await expect(plan("x", undefined, async () => "sorry")).rejects.toThrow(/Could not plan/);
  });
});

describe("coverAll", () => {
  const p: Plan = { product: "P", category: "c", monthly: 10, priceSource: "user", subject: "s", jobs: [{ id: "a", name: "A", tool: "reddit", want: "posts" }, { id: "b", name: "B", tool: "news", want: "articles" }] };
  const tool = (provider: string, value: number, p50 = 3000) => ({ provider, endpoint: "/search", description: "d", price: { amount: { value } }, metrics: { runTimeMs: { p50 } } });
  let runs: { provider: string; body: Record<string, unknown> }[];
  let discovered: Record<string, unknown>[];
  let outputs: Record<string, unknown>;

  beforeEach(() => {
    process.env.MONID_API_KEY = "k";
    runs = [];
    discovered = [];
    outputs = {};
    vi.stubGlobal("fetch", async (url: string, init: { body?: string }) => {
      const body = init.body ? (JSON.parse(init.body) as Record<string, unknown>) : {};
      const json = (o: unknown) => ({ status: 200, json: async () => o });
      if (url.endsWith("/discover")) {
        discovered.push(body);
        return json({ results: body.query === "reddit" ? [tool("pricey", 0.5), tool("free", 0), tool("slow", 0.001, 60000), tool("good", 0.001)] : [tool("newsy", 0.002)] });
      }
      if (url.endsWith("/inspect")) return json({ input: { queryParams: { properties: { q: { type: "string" } } } } });
      if (url.endsWith("/run")) {
        runs.push({ provider: String(body.provider), body });
        return json(outputs[`${body.provider}#${runs.filter((r) => r.provider === body.provider).length}`] ?? { status: "COMPLETED", output: { items: [{ title: "A real result title" }] }, billing: { reportedCost: { value: 1500 } } });
      }
      if (url.includes("/runs/")) return { status: 502, json: async () => ({}) };
      throw new Error(`unexpected ${url}`);
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  const pickFirst = async (_s: string, user: string) => JSON.stringify(Object.fromEntries([...user.matchAll(/^Job (\w+):/gm)].map((m) => [m[1], { tool: 0, input: { queryParams: { q: "s" } } }])));

  it("searches read-only tools, drops free, slow and over-cap ones, and bills what Monid reports", async () => {
    const events: Event[] = [];
    const results = await coverAll(p, pickFirst, (e) => events.push(e));
    expect(discovered.every((d) => d.readonly === true)).toBe(true);
    expect(runs.map((r) => r.provider).sort()).toEqual(["good", "newsy"]);
    expect(runs.every((r) => typeof r.body.maxCost === "number")).toBe(true);
    expect(results.map((r) => [r.job.id, r.provider, r.cost])).toEqual([["a", "good", 0.0015], ["b", "newsy", 0.0015]]);
    expect(events.filter((e) => e.t === "job" && e.step === "done")).toHaveLength(2);
  });

  it("retries a failed job once and reports it when it fails again", async () => {
    outputs["good#1"] = { status: "FAILED", message: "bad input" };
    outputs["good#2"] = { status: "COMPLETED", output: [], billing: { reportedCost: { value: 900 } } };
    const events: Event[] = [];
    const asked: string[] = [];
    const results = await coverAll(p, (s, u) => (asked.push(u), pickFirst(s, u)), (e) => events.push(e));
    expect(runs.filter((r) => r.provider === "good")).toHaveLength(2);
    expect(asked[1]).toContain("bad input");
    expect(asked[1]).not.toContain("Job b:");
    expect(results.map((r) => r.job.id)).toEqual(["b"]);
    expect(events.at(-1)).toMatchObject({ t: "job", id: "a", step: "fail" });
    expect(events.filter((e) => e.t === "spent")).toEqual([{ t: "spent", id: "a", provider: "good", endpoint: "/search", cost: 0.0009 }]);
  });

  it("gives a job the model skipped or mis-numbered its second round", async () => {
    let round = 0;
    const results = await coverAll(p, async (s, u) => (round++ ? pickFirst(s, u) : JSON.stringify({ a: { tool: 9, input: {} } })), () => {});
    expect(results.map((r) => r.job.id)).toEqual(["a", "b"]);
  });

  it("lists a tool that has no input schema", async () => {
    const real = globalThis.fetch;
    vi.stubGlobal("fetch", async (url: string, init: { body?: string }) => (url.endsWith("/inspect") ? { status: 200, json: async () => ({}) } : real(url, init as never)));
    expect((await coverAll(p, pickFirst, () => {})).length).toBe(2);
  });

  it("never starts a second paid run while the first is still going", async () => {
    outputs["good#1"] = { status: "RUNNING", runId: "r1" };
    // Every status poll fails, so the run is never confirmed finished.
    vi.stubGlobal("setTimeout", (fn: () => void) => (fn(), 0));
    await coverAll(p, pickFirst, () => {});
    expect(runs.filter((r) => r.provider === "good")).toHaveLength(1);
  });
});
