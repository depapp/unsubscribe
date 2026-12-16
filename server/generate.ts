import { withModel } from "./models.js";
import { generateSystemPrompt } from "@openuidev/lang-core";
import spec from "../src/openui/spec.json" with { type: "json" };
import { EXAMPLES, INSTRUCTIONS, type GenerateRequest } from "../src/openui/prompt.js";
import { askWith, coverAll, monidReady, plan, type Event, type Plan, type Result } from "./monid.js";

export function parseRequest(body: unknown): GenerateRequest {
  const b = (body ?? {}) as Partial<GenerateRequest>;
  if (typeof b.request !== "string" || !b.request.trim()) throw new Error("request is required");
  const price = Number(b.price);
  return {
    request: b.request.slice(0, 400),
    price: price > 0 && price < 100000 ? price : undefined,
    program: typeof b.program === "string" ? b.program.slice(0, 12000) : undefined,
    product: typeof b.product === "string" ? b.product.slice(0, 60) : undefined,
  };
}

export const systemPrompt = () =>
  generateSystemPrompt({ library: spec as never, promptOptions: { examples: EXAMPLES, bindings: true, editMode: true }, instructions: INSTRUCTIONS });

/** Job ids already on the board, so a follow-up's jobs get fresh ones. */
export const usedJobs = (program = "") => new Set([...program.matchAll(/Panel\(\s*"(?:[^"\\]|\\.)*"\s*,\s*"([^"]+)"/g)].map((m) => m[1]));

/** Gives a follow-up's jobs ids that no panel on the board uses. */
export function renumber(p: Plan, program?: string): Plan {
  const used = usedJobs(program);
  if (!used.size) return p;
  let n = 0;
  const next = () => {
    let id: string;
    do id = `j${++n}`; while (used.has(id));
    return id;
  };
  return { ...p, jobs: p.jobs.map((j) => ({ ...j, id: next() })) };
}

export function buildUserMessage(req: GenerateRequest, p: Plan, results: Result[]): string {
  const lines = [`Subscription being replaced: ${p.product} (${p.category})`, `Subject: ${p.subject}`, "", `Jobs: ${p.jobs.map((j) => `${j.id} = ${j.name}`).join(", ")}`];
  for (const j of p.jobs) {
    const r = results.find((x) => x.job.id === j.id);
    lines.push("", r ? `Job ${j.id} "${j.name}" (${j.want}) from ${r.provider} ${r.endpoint}:\n${r.data}` : `Job ${j.id} "${j.name}" failed: no data.`);
  }
  if (req.program) lines.push("", "Current board:", req.program.trim());
  lines.push("", `User: ${req.request.trim()}`);
  return lines.join("\n");
}

/** Marks a line of the stream as an event instead of program text. */
export const EVENT = "\u001e";

/** Streams one answer as plain text: EVENT lines for the plan and each Monid step, then OpenUI Lang. */
export function generate(req: GenerateRequest, signal?: AbortSignal): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let wrote = false;
  return new ReadableStream({
    async start(controller) {
      const emit = (e: Event) => controller.enqueue(encoder.encode(`${EVENT}${JSON.stringify(e)}\n`));
      try {
        const ask = askWith();
        const p = renumber(await plan(req.product ? `${req.request}\n(The user is already replacing ${req.product}; keep that product and plan 1 or 2 jobs for this follow-up.)` : req.request, req.price, ask, signal), req.program);
        if (req.product) p.product = req.product;
        emit({ t: "plan", plan: p });
        const results = await coverAll(p, ask, emit, signal);
        if (!results.length) throw new Error("Monid returned no data for any part of that. Try naming a public brand, keyword or product.");
        emit({ t: "build" });
        const messages = [{ role: "system" as const, content: systemPrompt() }, { role: "user" as const, content: buildUserMessage(req, p, results) }];
        const completion = await withModel((client, model) => client.chat.completions.create({ model, messages, stream: true }, { signal }));
        for await (const chunk of completion) {
          const text = chunk.choices[0]?.delta?.content;
          if (!text) continue;
          wrote = true;
          controller.enqueue(encoder.encode(text));
        }
        controller.close();
      } catch (e) {
        if (wrote || signal?.aborted) return controller.error(e);
        const text = e instanceof Error ? e.message : "Generation failed";
        emit({ t: "fail", text: /free-model requests/.test(text) ? "The demo has used today's free model quota. It resets at 00:00 UTC." : text.slice(0, 240) });
        controller.close();
      }
    },
  });
}

const hits = new Map<string, number[]>();
const RATE = Number(process.env.RATE_LIMIT ?? 4);

/** At most RATE answers per caller per minute; each answer may run up to four paid tools. */
export function allow(ip: string, now = Date.now()): boolean {
  const recent = (hits.get(ip) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= RATE) return false;
  recent.push(now);
  hits.set(ip, recent);
  if (hits.size > 5000) hits.clear();
  return true;
}

/** Set by the host from the connection (Vercel, server/dev.ts), never taken from the caller. */
const clientIp = (request: Request) => request.headers.get("x-real-ip") ?? "unknown";

/** Fetch-style handler shared by the Vercel function and the local dev server. */
export async function handle(request: Request): Promise<Response> {
  // No CORS headers: only the page served from this origin may spend the deployment's Monid credit.
  if (request.method !== "POST") return new Response("Method not allowed", { status: 405 });
  // A JSON content type forces a cross-site page through a preflight, which this handler refuses.
  if (!/^application\/json\b/i.test(request.headers.get("content-type") ?? "")) return new Response("Send JSON", { status: 415 });
  let req: GenerateRequest;
  try {
    req = parseRequest(await request.json());
  } catch (e) {
    return new Response(e instanceof Error ? e.message : "Bad request", { status: 400 });
  }
  if (!process.env.THESYS_API_KEY || !monidReady()) return new Response("The server is missing its OpenUI Gateway or Monid key.", { status: 503 });
  if (!allow(clientIp(request))) return new Response("Too many requests. Try again in a minute.", { status: 429, headers: { "Retry-After": "60" } });
  return new Response(generate(req, request.signal), {
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "X-Accel-Buffering": "no" },
  });
}
