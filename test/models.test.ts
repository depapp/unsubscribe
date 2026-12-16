import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { resetQuota, withModel } from "../server/models";

const quota = Object.assign(new Error("You've used today's free-model requests. They reset at 00:00 UTC"), { status: 429 });

describe("withModel", () => {
  beforeEach(() => {
    resetQuota();
    process.env.THESYS_API_KEY = "gateway";
    process.env.FALLBACK_API_KEY = "fallback";
    process.env.FALLBACK_MODEL = "spare";
    delete process.env.OPENUI_MODEL;
  });
  afterEach(() => {
    delete process.env.FALLBACK_API_KEY;
    delete process.env.FALLBACK_MODEL;
  });

  it("uses the Gateway while it answers", async () => {
    expect(await withModel(async (_c, model) => model)).toBe("google/gemini-3.6-flash-free");
  });

  it("moves to the fallback when the Gateway's quota is used up, and stays there until midnight UTC", async () => {
    const asked: string[] = [];
    const call = async (_c: unknown, model: string) => {
      asked.push(model);
      if (model !== "spare") throw quota;
      return model;
    };
    const noon = Date.UTC(2026, 11, 16, 12);
    expect(await withModel(call, noon)).toBe("spare");
    expect(await withModel(call, noon + 3600_000)).toBe("spare");
    expect(asked).toEqual(["google/gemini-3.6-flash-free", "spare", "spare"]);
    await withModel(call, noon + 13 * 3600_000);
    expect(asked.slice(3)).toEqual(["google/gemini-3.6-flash-free", "spare"]);
  });

  it("falls back for one request on a refusal that may clear sooner", async () => {
    const asked: string[] = [];
    const throttled = Object.assign(new Error("Rate limit exceeded"), { status: 429 });
    const call = async (_c: unknown, model: string) => {
      asked.push(model);
      if (model !== "spare") throw throttled;
      return model;
    };
    await withModel(call);
    await withModel(call);
    expect(asked).toEqual(["google/gemini-3.6-flash-free", "spare", "google/gemini-3.6-flash-free", "spare"]);
  });

  it("does not hide other failures behind the fallback", async () => {
    const boom = Object.assign(new Error("bad request"), { status: 400 });
    await expect(withModel(async () => { throw boom; })).rejects.toBe(boom);
  });

  it("reports the quota error when no fallback is configured", async () => {
    delete process.env.FALLBACK_API_KEY;
    await expect(withModel(async () => { throw quota; })).rejects.toBe(quota);
  });
});
