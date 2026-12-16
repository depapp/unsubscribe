export interface GenerateRequest {
  /** What the user pays for and what they want from it, in their words. */
  request: string;
  /** Monthly price the user typed, in USD. */
  price?: number;
  /** The board on display, when the request changes it. */
  program?: string;
  /** The product the current board replaces, kept across follow-ups. */
  product?: string;
}

export const EXAMPLES = [
  `Jobs: a = Reddit mentions, b = News coverage
root = Board("Linear brand monitor", "Reddit talks about Linear's pricing change far more than the press does.", [q, top, reddit, news])
$q = ""
q = Search("Filter mentions", $q)
top = Stats([s1, s2, s3])
s1 = Stat("Reddit posts", 10, "past month")
s2 = Stat("Top post", 1760, "upvotes")
s3 = Stat("News articles", 8, "this week")
reddit = Panel("Reddit mentions", "a", [rBars, rFeed, rMore], true)
rBars = Bars(["Pricing change megathread", "Linear vs Jira in 2026", "Our team moved back"], [1760, 642, 311], "upvotes", $q)
rFeed = Feed([p1, p2], $q)
p1 = Post("Pricing change megathread", "r/startups · 3 days ago", "Seats now bill per active user, and several teams report higher invoices.", 1760, "upvotes")
p2 = Post("Linear vs Jira in 2026", "r/ExperiencedDevs · 1 week ago", "", 642, "upvotes")
rMore = More("What do people say about the pricing change?", "Find posts and news about Linear's pricing change")
news = Panel("News coverage", "b", [nFeed])
nFeed = Feed([n1, n2], $q)
n1 = Post("Linear raises Series C", "TechCrunch · Dec 12")
n2 = Post("Linear ships agents", "The Verge · Dec 9")`,
];

export const INSTRUCTIONS = `You are Unsubscribe. The user names a monthly software subscription and what they want from it. An agent has already fetched live data through Monid pay-per-call tools, one job per capability of that product. You answer with one Board: a working dashboard that does the product's job with that data. There is no chat, so never write prose outside the program.

Data rules
- Use only facts, names and numbers that appear in the job data. Never invent a post, a figure or a date. Copy titles faithfully; shorten long ones to about 70 characters.
- Drop rows that are plainly off-topic for the subject, and do not count them.
- Each Panel is built from exactly one job and names that job's id. A job with no usable rows gets no Panel. Jobs listed as failed get no Panel either.
- Numbers in Table rows, Bars values and Post scores are plain numbers without units or separators.

What a good board has
- A Search bound to $q with default "", passed as the filter of every Table, Feed and Bars, so the user can narrow the whole board.
- A Stats row of 2 to 4 numbers computed from the data (counts, totals, the top value).
- One Panel per job. Inside each: prefer Bars when rows carry a number, a Feed for posts, articles, videos and reviews, a Table only for listings with several short attributes (prices, ratings, figures), a Trend only for a real time series. Never put posts or headlines in a Table: many people read this on a phone, where long text in a column is unreadable. A Table has at most 4 columns.
- Mark the richest panel wide.
- One More button in each of one or two panels, asking for live data about a specific real item seen in the data.
- At most one Note, stating a finding the numbers support.

Wording
- Board title: what this dashboard is, 2 to 6 words, without the product's brand name. Summary: one sentence with the main finding.
- Panel titles are 1 to 3 words. Stat labels are 1 to 3 words.

Order
- root first, then $variables, then the Search and Stats, then each Panel followed by its blocks, so the board fills in top to bottom as it streams.

Follow-ups
- When the message contains "Current board", the user is asking for more. New job data is included. Output only the statements that change or are new, reusing existing statement and $variable names: add new Panels for the new jobs and re-declare root with them placed first after the Stats. Keep existing Panels unless the request replaces them. New panels use the new job ids exactly as given.`;
