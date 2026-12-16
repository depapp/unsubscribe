import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { EVENT, handle } from "./generate";

const port = Number(process.env.PORT ?? 8787);

/** FIXTURE=1 replays one recorded Monid run and a sample board, for working on the page without keys. */
function fixture(): Response {
  const rec = JSON.parse(readFileSync(new URL("./fixture.json", import.meta.url), "utf8")) as { plan: unknown; evs: { at: number; e: unknown }[] };
  const program = readFileSync(new URL("./fixture.oui", import.meta.url), "utf8");
  const encoder = new TextEncoder();
  const line = (e: unknown) => encoder.encode(`${EVENT}${JSON.stringify(e)}\n`);
  const body = new ReadableStream<Uint8Array>({
    async start(controller) {
      const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
      await wait(800);
      controller.enqueue(line({ t: "plan", plan: rec.plan }));
      let at = 0;
      for (const { at: t, e } of rec.evs) {
        await wait(Math.min(t - at, 2500));
        at = t;
        controller.enqueue(line(e));
      }
      controller.enqueue(line({ t: "build" }));
      await wait(900);
      for (let i = 0; i < program.length; i += 14) {
        await wait(18);
        controller.enqueue(encoder.encode(program.slice(i, i + 14)));
      }
      controller.close();
    },
  });
  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
}

createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  const request = new Request(`http://localhost:${port}${req.url}`, {
    method: req.method,
    // The socket address is the only caller identity this server can trust.
    headers: { ...(req.headers as Record<string, string>), "x-real-ip": req.socket.remoteAddress ?? "unknown" },
    body: req.method === "POST" ? Buffer.concat(chunks) : undefined,
  });
  const response = process.env.FIXTURE && req.method === "POST" ? fixture() : await handle(request);
  res.writeHead(response.status, Object.fromEntries(response.headers));
  if (response.body) Readable.fromWeb(response.body as never).on("error", () => res.destroy()).pipe(res);
  else res.end();
}).listen(port, () => console.log(`Unsubscribe API on http://localhost:${port}/api/generate`));
