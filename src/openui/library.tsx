import { createLibrary, defineComponent, reactive, useIsStreaming, useStateField } from "@openuidev/react-lang";
import { useState } from "react";
import { z } from "zod/v4";
import { useBoard } from "./context";

const cell = z.union([z.string(), z.number()]);
/** Props arrive half-written while the program streams, and a model can send null for a number. */
const list = <T,>(v: T[] | undefined): T[] => (Array.isArray(v) ? v : []);
const short = (n: number) => {
  if (typeof n !== "number" || !Number.isFinite(n)) return "–";
  const a = Math.abs(n);
  if (a >= 1e9) return (n / 1e9).toFixed(1).replace(/\.0$/, "") + "B";
  if (a >= 1e6) return (n / 1e6).toFixed(1).replace(/\.0$/, "") + "M";
  if (a >= 1e4) return (n / 1e3).toFixed(1).replace(/\.0$/, "") + "K";
  return Number.isInteger(n) ? n.toLocaleString("en-US") : n.toLocaleString("en-US", { maximumFractionDigits: 2 });
};
const matches = (filter: string | undefined, ...texts: unknown[]) => {
  const f = (filter ?? "").trim().toLowerCase();
  return !f || texts.some((t) => String(t ?? "").toLowerCase().includes(f));
};
const None = ({ what }: { what: string }) => <p className="none">No {what} match that filter.</p>;

const Stat = defineComponent({
  name: "Stat",
  description: "One headline number from the data, such as a count, total, average or top value. `value` is the number already formatted; `hint` says what it covers in a few words.",
  props: z.object({ label: z.string(), value: cell, hint: z.string().optional() }),
  component: ({ props }) => (
    <div className="stat">
      <span className="stat-label">{props.label}</span>
      <b>{typeof props.value === "number" ? short(props.value) : String(props.value ?? "")}</b>
      {props.hint && <span className="stat-hint">{props.hint}</span>}
    </div>
  ),
});

const Stats = defineComponent({
  name: "Stats",
  description: "A row of 2 to 4 Stat tiles.",
  props: z.object({ items: z.array(Stat.ref) }),
  component: ({ props, renderNode }) => <div className="stats">{renderNode(list(props.items))}</div>,
});

const Bars = defineComponent({
  name: "Bars",
  description: "A horizontal bar chart comparing one real number across 3 to 10 items, largest first. `labels` and `values` have the same length. `unit` names the number (\"upvotes\", \"views\", \"USD\").",
  props: z.object({ labels: z.array(z.string()), values: z.array(z.number()), unit: z.string().optional(), filter: z.string().optional().describe("Pass a Search's $variable to filter the bars as the user types.") }),
  component: ({ props }) => {
    const rows = list(props.labels).map((label, i) => ({ label, value: Number(list(props.values)[i] ?? 0) })).filter((r) => matches(props.filter, r.label));
    const max = Math.max(1, ...rows.map((r) => Math.abs(r.value)));
    if (!rows.length) return <None what="bars" />;
    return (
      <div className="bars" role="img" aria-label={`Bar chart${props.unit ? ` of ${props.unit}` : ""}`}>
        {rows.map((r, i) => (
          <div className="bar" key={i}>
            <span className="bar-label" title={r.label}>{r.label}</span>
            <span className="bar-track"><i style={{ width: `${Math.max(1.5, (Math.abs(r.value) / max) * 100)}%` }} /></span>
            <span className="bar-value">{short(r.value)}</span>
          </div>
        ))}
        {props.unit && <span className="unit">{props.unit}</span>}
      </div>
    );
  },
});

const Trend = defineComponent({
  name: "Trend",
  description: "A line chart of one number over time or rank, 4 to 30 points in order. Use only when the data has a real series (dates, months, positions).",
  props: z.object({ labels: z.array(z.string()), values: z.array(z.number()), unit: z.string().optional() }),
  component: ({ props }) => {
    const v = list(props.values).map(Number).filter(Number.isFinite);
    if (v.length < 2) return null;
    const lo = Math.min(...v), hi = Math.max(...v), W = 600, H = 150, pad = 8;
    const x = (i: number) => pad + (i / (v.length - 1)) * (W - pad * 2);
    const y = (n: number) => H - pad - ((n - lo) / (hi - lo || 1)) * (H - pad * 2);
    const line = v.map((n, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(n).toFixed(1)}`).join(" ");
    return (
      <figure className="trend">
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`Line chart${props.unit ? ` of ${props.unit}` : ""}`}>
          <path d={`${line} L${x(v.length - 1)},${H} L${x(0)},${H} Z`} className="trend-fill" />
          <path d={line} className="trend-line" />
        </svg>
        <figcaption>
          <span>{props.labels?.[0]}</span>
          <span>{short(lo)} to {short(hi)} {props.unit}</span>
          <span>{props.labels?.[v.length - 1]}</span>
        </figcaption>
      </figure>
    );
  },
});

const Table = defineComponent({
  name: "Table",
  description: "A table of real rows. Every row has one cell per column; numbers are passed as numbers so the user can sort by them. Click a header to sort.",
  props: z.object({ columns: z.array(z.string()), rows: z.array(z.array(cell)), filter: z.string().optional().describe("Pass a Search's $variable to filter rows as the user types.") }),
  component: ({ props }) => {
    const [sort, setSort] = useState<{ col: number; dir: 1 | -1 } | null>(null);
    const rows = list(props.rows).filter((r) => Array.isArray(r) && matches(props.filter, ...r));
    if (sort) rows.sort((a, b) => (typeof a[sort.col] === "number" && typeof b[sort.col] === "number" ? (a[sort.col] as number) - (b[sort.col] as number) : String(a[sort.col]).localeCompare(String(b[sort.col]))) * sort.dir);
    return (
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              {list(props.columns).map((c, i) => (
                <th key={i} aria-sort={sort?.col === i ? (sort.dir > 0 ? "ascending" : "descending") : "none"}>
                  <button type="button" onClick={() => setSort((s) => ({ col: i, dir: s?.col === i && s.dir === -1 ? 1 : -1 }))}>
                    {c} <span aria-hidden>{sort?.col === i ? (sort.dir > 0 ? "▲" : "▼") : ""}</span>
                  </button>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}>{r.map((c, j) => <td key={j} className={typeof c === "number" ? "num" : ""}>{typeof c === "number" ? short(c) : String(c ?? "")}</td>)}</tr>
            ))}
          </tbody>
        </table>
        {!rows.length && <None what="rows" />}
      </div>
    );
  },
});

const Post = defineComponent({
  name: "Post",
  description: "One real post, article, video, review or listing. `meta` is its source, author and date in a few words; `score` is its main number (upvotes, likes, views, rating) and `scoreLabel` names it.",
  props: z.object({ title: z.string(), meta: z.string().optional(), text: z.string().optional(), score: z.number().optional(), scoreLabel: z.string().optional() }),
  component: ({ props }) => (
    <li className="post">
      {typeof props.score === "number" && (
        <span className="post-score"><b>{short(props.score)}</b>{props.scoreLabel}</span>
      )}
      <div>
        <div className="post-title">{props.title}</div>
        {props.meta && <div className="post-meta">{props.meta}</div>}
        {props.text && <p>{props.text}</p>}
      </div>
    </li>
  ),
});

const Feed = defineComponent({
  name: "Feed",
  description: "A list of 3 to 10 Posts, most important first.",
  props: z.object({ items: z.array(Post.ref), filter: z.string().optional().describe("Pass a Search's $variable to filter posts as the user types.") }),
  component: ({ props, renderNode }) => {
    const items = list(props.items).filter((it) => {
      const p = ((it as { props?: Record<string, unknown> } | null)?.props ?? {}) as Record<string, unknown>;
      return matches(props.filter, p.title, p.meta, p.text);
    });
    return items.length ? <ul className="feed">{renderNode(items)}</ul> : <None what="posts" />;
  },
});

const Search = defineComponent({
  name: "Search",
  description: "A text box that filters the board. Bind `value` to a $variable with default \"\" and pass the same $variable as `filter` to every Table, Feed and Bars it should narrow.",
  props: z.object({ placeholder: z.string(), value: reactive(z.string()) }),
  component: ({ props }) => {
    const field = useStateField("search", props.value);
    return (
      <label className="search">
        <span aria-hidden>⌕</span>
        <input type="search" placeholder={props.placeholder} aria-label={props.placeholder} value={String(field.value ?? "")} onChange={(e) => field.setValue(e.target.value)} />
      </label>
    );
  },
});

const Choice = defineComponent({
  name: "Choice",
  description: "A row of 2 to 5 options the user switches between. Bind `value` to a $variable whose default is one of the options, and use it in ternaries to swap what a Panel shows.",
  props: z.object({ options: z.array(z.string()), value: reactive(z.string()) }),
  component: ({ props }) => {
    const field = useStateField("choice", props.value);
    return (
      <div className="choice" role="radiogroup">
        {list(props.options).map((o) => (
          <button key={o} type="button" role="radio" aria-checked={field.value === o} className={field.value === o ? "on" : ""} onClick={() => field.setValue(o)}>
            {o}
          </button>
        ))}
      </div>
    );
  },
});

const Note = defineComponent({
  name: "Note",
  description: "One sentence: a finding the numbers support, or a limit of the data. Use sparingly.",
  props: z.object({ text: z.string() }),
  component: ({ props }) => <p className="note">{props.text}</p>,
});

const More = defineComponent({
  name: "More",
  description: "A button that fetches more live data and changes the board. `prompt` is the full follow-up request in plain words, naming a real item from the data.",
  props: z.object({ label: z.string(), prompt: z.string() }),
  component: ({ props }) => {
    const board = useBoard();
    const streaming = useIsStreaming();
    return (
      <button type="button" className="more" disabled={streaming || board.busy} onClick={() => board.ask(props.prompt)}>
        {props.label} <span aria-hidden>→</span>
      </button>
    );
  },
});

const block = z.union([Stats.ref, Bars.ref, Trend.ref, Table.ref, Feed.ref, Choice.ref, Note.ref, More.ref]);

const Panel = defineComponent({
  name: "Panel",
  description: "One capability of the replaced product, built from one job's data. `job` is that job's id (\"a\" to \"d\"), so the panel can show which Monid tool paid for it. `wide` panels span the full width.",
  props: z.object({ title: z.string(), job: z.string(), blocks: z.array(block), wide: z.boolean().optional() }),
  component: ({ props, renderNode }) => {
    const src = useBoard().sources[props.job];
    return (
      <section className={`panel ${props.wide ? "panel-wide" : ""}`}>
        <header>
          <h3>{props.title}</h3>
          {src && (
            <span className="src" title={`${src.provider} ${src.endpoint}`}>
              {src.provider} <b>${src.cost.toFixed(4).replace(/0+$/, "").replace(/\.$/, "")}</b>
            </span>
          )}
        </header>
        {renderNode(list(props.blocks))}
      </section>
    );
  },
});

const Board = defineComponent({
  name: "Board",
  description: "The whole answer: a working dashboard that stands in for the subscription product. `title` names it in 2 to 6 words; `summary` is one sentence with the main finding from the data.",
  props: z.object({ title: z.string(), summary: z.string(), sections: z.array(z.union([Search.ref, Stats.ref, Panel.ref, Note.ref])) }),
  component: ({ props, renderNode }) => (
    <article className="board">
      <header className="board-head">
        <h2>{props.title}</h2>
        <p>{props.summary}</p>
      </header>
      <div className="board-grid">{renderNode(list(props.sections))}</div>
    </article>
  ),
});

export const library = createLibrary({
  root: "Board",
  components: [Board, Panel, Search, Stats, Stat, Bars, Trend, Table, Feed, Post, Choice, Note, More],
});
