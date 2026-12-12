import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scrapeForBuyer } from "./productEstimate";
import { scrapeProductUrl, type ScrapedProduct } from "./scraper";
import { getLatestGoldPrice } from "./goldPrice";
import { getLatestExchangeRates } from "./exchangeRate";
import { appRouter } from "./routers";
import type { TrpcContext } from "./_core/context";

vi.mock("./scraper", () => ({ scrapeProductUrl: vi.fn() }));
vi.mock("./goldPrice", () => ({ getLatestGoldPrice: vi.fn() }));
vi.mock("./exchangeRate", async importOriginal => ({
  ...(await importOriginal<typeof import("./exchangeRate")>()),
  getLatestExchangeRates: vi.fn(),
}));

const sourceUrl = "https://shop.example/ring?private=never-forward";
const ring: ScrapedProduct = {
  sourceUrl,
  title: "18K gold ring",
  price: "1,20,000",
  currency: "INR",
  imageUrl: "https://shop.example/private.jpg",
  imageBase64: "secret-image",
};
const range = { lowInr: 110000, highInr: 130000 };
function completion(value: unknown) {
  return Response.json({
    status: "completed",
    output: [
      { type: "reasoning" },
      {
        type: "message",
        content: [{ type: "output_text", text: JSON.stringify(value) }],
      },
    ],
  });
}
const api = vi.fn<typeof fetch>();
let buyer = 0;

beforeEach(() => {
  buyer++;
  vi.stubEnv("OPENAI_API_KEY", "test-only");
  vi.stubEnv("OPENAI_ESTIMATE_MODEL", "fixture-model");
  vi.stubGlobal("fetch", api);
  api.mockImplementation(async () => completion(range));
  vi.mocked(scrapeProductUrl).mockResolvedValue(ring);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetAllMocks();
});

describe("buyer URL estimates", () => {
  it("shares the result between preview and background and sends only selected product fields", async () => {
    const caller = appRouter.createCaller({
      account: { accountId: buyer, role: "buyer" },
    } as TrpcContext);
    const [preview, background] = await Promise.all([
      caller.scraper.scrapeUrl({ url: sourceUrl }),
      scrapeForBuyer(sourceUrl, buyer),
    ]);
    expect(preview).toEqual(background);
    expect(preview).toEqual({
      ...ring,
      estimate: { ...range, referenceInr: 120000, basis: "listing" },
    });
    expect(api).toHaveBeenCalledTimes(1);
    const [url, options] = api.mock.calls[0];
    expect(url).toBe("https://api.openai.com/v1/responses");
    expect(options?.headers).toMatchObject({
      Authorization: "Bearer test-only",
    });
    const body = JSON.parse(String(options?.body));
    expect(body).toMatchObject({
      model: "fixture-model",
      store: false,
      text: { format: { type: "json_schema", strict: true } },
    });
    expect(JSON.parse(body.input)).toEqual({
      title: ring.title,
      referenceInr: 120000,
      basis: "listing",
    });
  });

  it("does not spend on anonymous or jeweller previews", async () => {
    for (const account of [null, { role: "jeweller", accountId: 1 }]) {
      const caller = appRouter.createCaller({ account } as TrpcContext);
      expect(await caller.scraper.scrapeUrl({ url: sourceUrl })).toEqual(ring);
    }
    expect(api).not.toHaveBeenCalled();
  });

  it("uses cached FX without changing the retailer's price", async () => {
    vi.mocked(scrapeProductUrl).mockResolvedValue({
      ...ring,
      price: "1500",
      currency: "USD",
    });
    vi.mocked(getLatestExchangeRates).mockResolvedValue({
      rates: { USD: 80 },
      fetchedAt: new Date(),
    });
    expect(await scrapeForBuyer(sourceUrl, buyer)).toMatchObject({
      price: "1500",
      currency: "USD",
      estimate: { referenceInr: 120000 },
    });
  });

  it("computes the material base with explicit units, purity and diamond assumption", async () => {
    vi.mocked(scrapeProductUrl).mockResolvedValue({
      sourceUrl,
      title: "Diamond ring",
      metalType: "18KT Rose Gold",
      goldWeight: "8 g",
      diamondWeight: "1 ct",
    });
    vi.mocked(getLatestGoldPrice).mockResolvedValue({
      pricePerGram24kt: 10000,
      fetchedAt: new Date(),
    } as NonNullable<Awaited<ReturnType<typeof getLatestGoldPrice>>>);
    expect((await scrapeForBuyer(sourceUrl, buyer)).estimate).toEqual({
      ...range,
      basis: "materials",
      referenceInr: 110000,
      diamondRateInr: 50000,
    });
  });

  it("skips the provider without a key", async () => {
    vi.stubEnv("OPENAI_API_KEY", "");
    expect(await scrapeForBuyer(sourceUrl, buyer)).toEqual(ring);
    expect(api).not.toHaveBeenCalled();
  });
  it.each([
    { blocked: true },
    { currency: undefined },
    { currency: "USD" },
    { price: "0" },
    {
      price: undefined,
      metalType: "18K Gold",
      goldWeight: "8 g",
      stoneType: "Diamond",
    },
    { price: undefined, metalType: "18K Gold", goldWeight: "8 g" },
  ])("declines blocked or unsupported evidence %j", async fields => {
    vi.mocked(getLatestExchangeRates).mockResolvedValue({
      rates: { USD: 80 },
      fetchedAt: new Date(0),
    });
    vi.mocked(getLatestGoldPrice).mockResolvedValue({
      pricePerGram24kt: 10000,
      fetchedAt: new Date(0),
    } as NonNullable<Awaited<ReturnType<typeof getLatestGoldPrice>>>);
    const product = { ...ring, ...fields };
    vi.mocked(scrapeProductUrl).mockResolvedValue(product);
    expect(await scrapeForBuyer(sourceUrl, buyer)).toEqual(product);
    expect(api).not.toHaveBeenCalled();
  });

  it.each([
    () => new Response("error", { status: 429 }),
    () => Response.json({ status: "incomplete" }),
    () =>
      Response.json({
        status: "completed",
        output: [{ type: "message", content: [{ type: "refusal" }] }],
      }),
    () => completion({ lowInr: 0, highInr: 0 }),
    () => completion({ lowInr: 130000, highInr: 110000 }),
    () => completion({ lowInr: 1, highInr: 240000 }),
    () => completion({ ...range, price: "1" }),
    () => {
      throw new Error("timeout");
    },
  ])(
    "preserves the original details on failure or invalid output %#",
    async reply => {
      api.mockImplementationOnce(async () => reply());
      expect(await scrapeForBuyer(sourceUrl, buyer)).toEqual(ring);
    }
  );
  it("limits distinct paid estimates per buyer", async () => {
    for (let i = 0; i < 11; i++) {
      const product = await scrapeForBuyer(sourceUrl + i, buyer);
      expect(Boolean(product.estimate)).toBe(i < 10);
    }
    expect(api).toHaveBeenCalledTimes(10);
  });
});
