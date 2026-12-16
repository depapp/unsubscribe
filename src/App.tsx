import { Renderer, mergeStatements } from "@openuidev/react-lang";
import { useEffect, useMemo, useRef, useState } from "react";
import type { Event, Plan } from "../server/monid";
import { stream } from "./api";
import { BoardCtx, type Source } from "./openui/context";
import { library } from "./openui/library";

interface Lane { id: string; name: string; step: string; text: string; provider?: string; endpoint?: string; cost?: number; ms?: number; retry?: boolean }
interface Line extends Source { id: string; name: string; empty?: boolean }
interface Grave { product: string; monthly: number; cost: number; at: number }

const PRESETS: { product: string; price: string; want: string }[] = [
  { product: "Brandwatch", price: "800", want: "see what people are saying about Notion" },
  { product: "Koyfin", price: "39", want: "track Nvidia stock" },
  { product: "Keepa", price: "19", want: "track prices for noise cancelling headphones on Amazon" },
  { product: "Exploding Topics", price: "39", want: "find out if pickleball is still growing" },
  { product: "Feedly", price: "12", want: "monitor news about AI chips" },
  { product: "Social Blade", price: "4", want: "check MrBeast's YouTube channel stats" },
];

const money = (n: number) => (n >= 1 ? `$${n.toLocaleString("en-US", { maximumFractionDigits: 2 })}` : n >= 0.01 ? `$${n.toFixed(2)}` : `$${n.toFixed(5).replace(/0+$/, "").replace(/\.$/, "")}`);
const GRAVES = "unsubscribe.graves";
const loadGraves = (): Grave[] => {
  try {
    return JSON.parse(localStorage.getItem(GRAVES) ?? "[]") as Grave[];
  } catch {
    return [];
  }
};

const STEP_LABEL: Record<string, string> = { discover: "Searching the catalog", found: "Reading schemas", run: "Running", done: "Done", fail: "No data" };

function Lanes({ lanes, building }: { lanes: Lane[]; building: boolean }) {
  return (
    <ol className="lanes" aria-live="polite">
      {lanes.map((l) => (
        <li key={l.id} className={`lane lane-${l.step}`}>
          <span className="lane-dot" aria-hidden />
          <div>
            <b>{l.name}</b>
            <span className="lane-step">
              {STEP_LABEL[l.step] ?? l.step}
              {l.retry && l.step === "run" ? " again" : ""}
              {l.provider ? ` · ${l.provider}` : l.step === "found" || l.step === "discover" ? ` · ${l.text}` : ""}
            </span>
            {l.endpoint && <code>{l.endpoint}</code>}
          </div>
          <span className="lane-cost">{l.step === "done" && l.cost !== undefined ? `${money(l.cost)} · ${((l.ms ?? 0) / 1000).toFixed(1)}s` : ""}</span>
        </li>
      ))}
      {building && <li className="lane lane-run lane-build"><span className="lane-dot" aria-hidden /><div><b>OpenUI</b><span className="lane-step">Building the dashboard from the data</span></div></li>}
    </ol>
  );
}

function Receipt({ plan, lines, asks }: { plan: Plan; lines: Line[]; asks: number }) {
  const total = lines.reduce((s, l) => s + l.cost, 0);
  const times = total > 0 && plan.monthly > 0 ? Math.floor(plan.monthly / (total / Math.max(1, asks))) : 0;
  return (
    <aside className="receipt" aria-label="Receipt">
      <h3>Receipt</h3>
      <p className="receipt-sub">Paid through Monid, per call</p>
      <ul>
        {lines.map((l, i) => (
          <li key={i}>
            <span>
              {l.name}
              <small>{l.provider} {l.endpoint}</small>
            </span>
            <b>{money(l.cost)}</b>
          </li>
        ))}
      </ul>
      <div className="receipt-total"><span>This session</span><b>{money(total)}</b></div>
      {plan.monthly > 0 && (
        <>
          <div className="receipt-vs">
            <span>
              {plan.product}
              <small>{plan.priceSource === "user" ? "your price" : "estimated price, edit it above"}</small>
            </span>
            <b><s>{money(plan.monthly)}/mo</s></b>
          </div>
          {times > 0 && (
            <p className="receipt-even">
              You could ask this <b>{times.toLocaleString("en-US")} times</b> a month before the subscription is cheaper.
            </p>
          )}
        </>
      )}
      <p className="receipt-foot">Model calls not included. Tool prices are what Monid billed.</p>
    </aside>
  );
}

function Graveyard({ graves, onClear }: { graves: Grave[]; onClear: () => void }) {
  if (!graves.length) return null;
  return (
    <section className="graveyard">
      <header>
        <h3>Your graveyard</h3>
        <p>
          {money(graves.reduce((s, g) => s + g.monthly, 0))}/mo of subscriptions replaced for {money(graves.reduce((s, g) => s + g.cost, 0))} in calls.
        </p>
        <button type="button" className="link" onClick={onClear}>Clear</button>
      </header>
      <ul>
        {graves.map((g) => (
          <li key={g.product} className="grave">
            <span>Here lies</span>
            <b>{g.product}</b>
            {g.monthly > 0 && <s>{money(g.monthly)}/mo</s>}
            <em>replaced for {money(g.cost)}</em>
          </li>
        ))}
      </ul>
    </section>
  );
}

export function App() {
  const [form, setForm] = useState({ product: "", price: "", want: "" });
  const [plan, setPlan] = useState<Plan | null>(null);
  const [lanes, setLanes] = useState<Lane[]>([]);
  const [lines, setLines] = useState<Line[]>([]);
  const [asks, setAsks] = useState(0);
  const [program, setProgram] = useState("");
  const [busy, setBusy] = useState(false);
  const [building, setBuilding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [generation, setGeneration] = useState(0);
  const [graves, setGraves] = useState<Grave[]>(loadGraves);
  const [more, setMore] = useState("");
  const [showSource, setShowSource] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const live = useRef({ plan, program, busy });
  live.current = { plan, program, busy };

  useEffect(() => {
    try {
      localStorage.setItem(GRAVES, JSON.stringify(graves));
    } catch {
      // Storage is blocked; the graveyard lasts for this visit only.
    }
  }, [graves]);

  const run = async (request: string, followUp: boolean) => {
    const now = live.current;
    if (!request.trim() || now.busy) return;
    const base = followUp && now.program ? now.program : undefined;
    const controller = new AbortController();
    abort.current = controller;
    setBusy(true);
    setBuilding(false);
    setError(null);
    setLanes([]);
    if (!base) {
      setPlan(null);
      setProgram("");
      setLines([]);
      setAsks(0);
      setGeneration((g) => g + 1);
    }
    const got: Line[] = [];
    let current: Plan | null = null;
    const onEvent = (e: Event) => {
      if (e.t === "plan") {
        current = base && now.plan ? { ...now.plan } : e.plan;
        setPlan(current);
        setLanes(e.plan.jobs.map((j) => ({ id: j.id, name: j.name, step: "discover", text: "" })));
      } else if (e.t === "job") {
        setLanes((ls) => ls.map((l) => (l.id === e.id ? { ...l, ...e, name: l.name } : l)));
        if (e.step === "done" && e.provider && e.endpoint) {
          const line = { id: e.id, name: "", provider: e.provider, endpoint: e.endpoint, cost: e.cost ?? 0, ms: e.ms ?? 0 };
          got.push(line);
          setLanes((ls) => {
            line.name = ls.find((l) => l.id === e.id)?.name ?? e.id;
            return ls;
          });
          setLines((all) => [...all, line]);
        }
      } else if (e.t === "spent") {
        const line = { id: e.id, name: "No usable data", provider: e.provider, endpoint: e.endpoint, cost: e.cost, ms: 0, empty: true };
        got.push(line);
        setLines((all) => [...all, line]);
      } else if (e.t === "build") setBuilding(true);
    };
    try {
      const merge = (text: string) => (base ? mergeStatements(base, text) : text);
      const final = await stream(
        { request, price: Number(form.price) || undefined, program: base, product: base ? now.plan?.product : undefined },
        onEvent,
        (text) => {
          setBuilding(false);
          setProgram(merge(text));
        },
        controller.signal,
      );
      if (!final) throw new Error("No dashboard came back. Please try again.");
      setProgram(merge(final));
      setAsks((n) => n + 1);
      if (base) setGeneration((g) => g + 1);
      const p = current as Plan | null;
      if (p) {
        const spent = got.reduce((s, l) => s + l.cost, 0);
        setGraves((gs) => {
          const old = gs.find((g) => g.product === p.product);
          return [{ product: p.product, monthly: p.monthly, cost: (base ? (old?.cost ?? 0) : 0) + spent, at: Date.now() }, ...gs.filter((g) => g.product !== p.product)].slice(0, 12);
        });
      }
    } catch (e) {
      if (!controller.signal.aborted) setError(e instanceof Error ? e.message : "Something went wrong.");
      // A follow-up that failed after Monid billed it still cost money on the board already saved.
      const p = current as Plan | null;
      const spent = got.reduce((s, l) => s + l.cost, 0);
      if (base && p && spent > 0) setGraves((gs) => gs.map((g) => (g.product === p.product ? { ...g, cost: g.cost + spent } : g)));
    } finally {
      setBusy(false);
      setBuilding(false);
    }
  };

  const submit = () => run(form.product.trim() ? `I pay for ${form.product.trim()} to ${form.want.trim() || "do its main job"}` : form.want, false);
  const ask = (prompt: string) => void run(prompt, true);
  const sources = useMemo(() => Object.fromEntries(lines.filter((l) => !l.empty).map((l) => [l.id, l])), [lines]);
  const ctx = useMemo(() => ({ sources, ask, busy }), [sources, busy]);
  const started = busy || !!program || !!plan;

  return (
    <div className={`app ${started ? "app-started" : ""}`}>
      <header className="top">
        <a className="brand" href="./" aria-label="Unsubscribe home">
          Un<s>subscribe</s>
        </a>
        <span className="top-tag">Pay per call, not per month</span>
        <a className="top-link" href="https://github.com/depapp/unsubscribe">GitHub</a>
      </header>

      <main>
        {!started && (
          <div className="hero">
            <h1>
              Name a tool you pay for every month.
              <br />
              <em>We rebuild it right now, and show you the bill.</em>
            </h1>
            <p>An agent finds pay-per-call tools on Monid that do the same job, runs them, and OpenUI turns the results into a working dashboard.</p>
          </div>
        )}

        <form
          className="ask"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <span>I pay for</span>
          <input className="in-product" placeholder="Brandwatch" aria-label="Subscription" value={form.product} disabled={busy} onChange={(e) => setForm({ ...form, product: e.target.value })} />
          <span>at $</span>
          <input className="in-price" placeholder="800" inputMode="decimal" aria-label="Monthly price in USD" value={form.price} disabled={busy} onChange={(e) => setForm({ ...form, price: e.target.value.replace(/[^\d.]/g, "") })} />
          <span>a month to</span>
          <input className="in-want" placeholder="see what people are saying about Notion" aria-label="What you want from it" value={form.want} disabled={busy} onChange={(e) => setForm({ ...form, want: e.target.value })} />
          <button type="submit" disabled={busy || (!form.product.trim() && !form.want.trim())}>{busy ? "Working…" : "Unsubscribe"}</button>
        </form>

        {!started && (
          <div className="presets">
            {PRESETS.map((p) => (
              <button key={p.product} type="button" onClick={() => setForm(p)}>
                <b>{p.product}</b> ${p.price}/mo
              </button>
            ))}
          </div>
        )}

        {error && <p className="error" role="alert">{error}</p>}

        {started && (
          <div className="work">
            <div className="work-main">
              {plan && (
                <div className="plan">
                  Replacing <b>{plan.product}</b>
                  {plan.category && <> ({plan.category.toLowerCase()})</>} for <b>{plan.subject}</b>
                </div>
              )}
              {!plan && busy && <div className="plan plan-wait">Working out what that subscription does…</div>}
              {(busy || lanes.some((l) => l.step === "fail")) && lanes.length > 0 && <Lanes lanes={lanes} building={building} />}
              <BoardCtx.Provider value={ctx}>
                <Renderer key={generation} response={program} library={library} isStreaming={busy} />
              </BoardCtx.Provider>
              {program && !busy && (
                <form
                  className="more-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    ask(more);
                    setMore("");
                  }}
                >
                  <input placeholder="Add to this dashboard, e.g. “compare with Obsidian”" aria-label="Add to this dashboard" value={more} onChange={(e) => setMore(e.target.value)} />
                  <button type="submit" disabled={!more.trim()}>Add</button>
                  <button type="button" className="link" onClick={() => setShowSource((s) => !s)}>{showSource ? "Hide" : "Show"} OpenUI Lang</button>
                </form>
              )}
              {showSource && program && <pre className="source">{program}</pre>}
            </div>
            {plan && <Receipt plan={plan} lines={lines} asks={asks} />}
          </div>
        )}

        <Graveyard graves={graves} onClear={() => setGraves([])} />
      </main>

      <footer className="foot">
        Built with <a href="https://www.openui.com">OpenUI</a> and <a href="https://monid.ai">Monid</a> for Burn The Chat. Not affiliated with the products named; prices marked estimated are the model's guess.
      </footer>
    </div>
  );
}
