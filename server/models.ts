import OpenAI from "openai";

type Params = OpenAI.Chat.ChatCompletionCreateParams;
type Options = { signal?: AbortSignal };

/** An OpenAI-compatible endpoint and the model to ask it for. */
interface Route { client: OpenAI; model: string }

/** Until when the Gateway's free quota is known to be used up, so later requests skip it. */
let exhaustedUntil = 0;

const nextUtcMidnight = (now: number) => new Date(now).setUTCHours(24, 0, 0, 0);

/** The Gateway refuses with 429 when the day's free requests are gone and 402 when credits are. */
export const quotaError = (e: unknown) => {
  const status = (e as { status?: number } | null)?.status;
  return status === 429 || status === 402;
};

/** Only the daily free quota is known to last until midnight UTC; a short throttle or empty credits may clear sooner. */
const dailyQuota = (e: unknown) => /today's free-model requests/i.test(String((e as { message?: unknown } | null)?.message ?? ""));

function routes(): { primary: Route; fallback: Route | null } {
  const primary = {
    client: new OpenAI({ apiKey: process.env.THESYS_API_KEY, baseURL: process.env.OPENUI_BASE_URL ?? "https://api.thesys.dev/v1" }),
    model: process.env.OPENUI_MODEL ?? "google/gemini-3.6-flash-free",
  };
  const key = process.env.FALLBACK_API_KEY;
  const fallback = key
    ? {
        client: new OpenAI({ apiKey: key, baseURL: process.env.FALLBACK_BASE_URL ?? "https://api.tokenfactory.nebius.com/v1" }),
        model: process.env.FALLBACK_MODEL ?? "deepseek-ai/DeepSeek-V4.1-Flash-1017-fast",
      }
    : null;
  return { primary, fallback };
}

/**
 * Asks the OpenUI Gateway, and when its quota is used up asks the fallback provider instead, if one is configured.
 * `call` receives the client and model to use, so streaming and plain requests share this.
 */
export async function withModel<T>(call: (client: OpenAI, model: string) => Promise<T>, now = Date.now()): Promise<T> {
  const { primary, fallback } = routes();
  if (fallback && now < exhaustedUntil) return call(fallback.client, fallback.model);
  try {
    return await call(primary.client, primary.model);
  } catch (e) {
    if (!fallback || !quotaError(e)) throw e;
    if (dailyQuota(e)) exhaustedUntil = nextUtcMidnight(now);
    return call(fallback.client, fallback.model);
  }
}

/** For tests. */
export const resetQuota = () => void (exhaustedUntil = 0);

export type { Params, Options };
