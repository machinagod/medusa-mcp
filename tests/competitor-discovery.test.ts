import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
    defineCompetitorDiscoveryTools,
    RUN_WAIT_MS
} from "../src/services/competitor-discovery";

const call = vi.fn();
const tools = () => defineCompetitorDiscoveryTools(call);
const tool = (name: string): any => tools().find((t: any) => t.name === name);

beforeEach(() => {
    call.mockReset();
    call.mockResolvedValue({ ok: true });
});

describe("competitor-discovery tools", () => {
    it("exposes the forward + catalog + parser + scrape tools", () => {
        const names = tools().map((t: any) => t.name);
        expect(names).toEqual(
            expect.arrayContaining([
                "competitor_discovery_next_batch",
                "competitor_discovery_submit",
                "competitor_discovery_skip",
                "competitor_discovery_stats",
                "competitor_discovery_parser_issues",
                "competitor_discovery_fix_parser",
                "competitor_discovery_catalog_next_batch",
                "competitor_discovery_catalog_submit",
                "competitor_discovery_scrape",
                "competitor_discovery_run"
            ])
        );
    });

    it("next_batch GETs the forward queue with limit/force", async () => {
        await tool("competitor_discovery_next_batch").handler({
            limit: 10,
            force: true
        });
        expect(call).toHaveBeenCalledWith(
            "get",
            "/admin/competitor-prices/discovery/next-batch",
            { query: { limit: 10, force: true } }
        );
    });

    it("submit POSTs the watch + listings", async () => {
        await tool("competitor_discovery_submit").handler({
            watch_id: "w1",
            listings: [{ competitor_handle: "h", url: "u" }]
        });
        expect(call).toHaveBeenCalledWith(
            "post",
            "/admin/competitor-prices/discovery/submit",
            {
                body: {
                    watch_id: "w1",
                    product_id: undefined,
                    listings: [{ competitor_handle: "h", url: "u" }]
                }
            }
        );
    });

    it("skip POSTs to the skip route", async () => {
        await tool("competitor_discovery_skip").handler({ watch_id: "w9" });
        expect(call).toHaveBeenCalledWith(
            "post",
            "/admin/competitor-prices/discovery/skip",
            { body: { watch_id: "w9", product_id: undefined } }
        );
    });

    it("catalog_next_batch GETs the reverse queue", async () => {
        await tool("competitor_discovery_catalog_next_batch").handler({
            limit: 3
        });
        expect(call).toHaveBeenCalledWith(
            "get",
            "/admin/competitor-prices/discovery/catalog/next-batch",
            { query: { limit: 3, force: undefined } }
        );
    });

    it("catalog_submit POSTs competitor + listings to the catalog route", async () => {
        await tool("competitor_discovery_catalog_submit").handler({
            competitor_handle: "egi-pt",
            listings: [{ url: "u" }]
        });
        expect(call).toHaveBeenCalledWith(
            "post",
            "/admin/competitor-prices/discovery/catalog/submit",
            {
                body: {
                    competitor_id: undefined,
                    competitor_handle: "egi-pt",
                    listings: [{ url: "u" }]
                }
            }
        );
    });

    it("fix_parser forwards the whole body", async () => {
        await tool("competitor_discovery_fix_parser").handler({
            competitor_handle: "x",
            deactivate: true
        });
        expect(call).toHaveBeenCalledWith(
            "post",
            "/admin/competitor-prices/discovery/fix-parser",
            { body: { competitor_handle: "x", deactivate: true } }
        );
    });

    it("fix_parser sets whether a shop's prices include VAT", async () => {
        const fixParser = tool("competitor_discovery_fix_parser");
        await fixParser.handler({
            competitor_handle: "x",
            price_tax_basis: "incl"
        });
        expect(call).toHaveBeenCalledWith(
            "post",
            "/admin/competitor-prices/discovery/fix-parser",
            { body: { competitor_handle: "x", price_tax_basis: "incl" } }
        );

        const basis = fixParser.inputSchema.price_tax_basis;
        expect(basis.safeParse("excl").success).toBe(true);
        expect(basis.safeParse("unknown").success).toBe(false);
    });

    it("scrape hits the non-discovery scrape route", async () => {
        await tool("competitor_discovery_scrape").handler({ force: true });
        expect(call).toHaveBeenCalledWith(
            "post",
            "/admin/competitor-prices/scrape",
            { body: { force: true } }
        );
    });

    it("stats GETs with no options and wraps the result as MCP text", async () => {
        call.mockResolvedValue({ count: 3 });
        const res: any = await tool("competitor_discovery_stats").handler({});
        expect(call).toHaveBeenCalledWith(
            "get",
            "/admin/competitor-prices/discovery/stats"
        );
        expect(res.content[0].text).toContain('"count": 3');
    });

    it("parser_issues GETs the parser-issues route", async () => {
        await tool("competitor_discovery_parser_issues").handler({});
        expect(call).toHaveBeenCalledWith(
            "get",
            "/admin/competitor-prices/discovery/parser-issues"
        );
    });
});

describe("competitor_discovery_run", () => {
    const run = (input: object = {}) =>
        tool("competitor_discovery_run").handler(input);

    beforeEach(() => {
        vi.useFakeTimers();
        vi.spyOn(console, "error").mockImplementation(() => undefined);
    });

    afterEach(() => {
        vi.useRealTimers();
        vi.restoreAllMocks();
    });

    it.each([
        [{}, 5],
        [{ limit: 40 }, 40]
    ])("researches products only: %j → limit %i", async (input, limit) => {
        await run(input);
        expect(call).toHaveBeenCalledWith(
            "post",
            "/admin/competitor-prices/discover",
            { body: { mode: "product", limit } }
        );
    });

    it("is marked as a write", () => {
        expect(tool("competitor_discovery_run").annotations).toEqual({
            readOnlyHint: false,
            destructiveHint: false
        });
    });

    it("returns the report when the run finishes in time", async () => {
        call.mockResolvedValue({ product: { status: "done", confirmed: 2 } });
        const res = await run();
        expect(res.content[0].text).toContain('"confirmed": 2');
        expect(vi.getTimerCount()).toBe(0);
    });

    it("reports a backend failure as a tool error", async () => {
        call.mockRejectedValue(new Error("boom"));
        const res = await run();
        expect(res.isError).toBe(true);
        expect(res.content[0].text).toBe("Error: boom");
        expect(console.error).not.toHaveBeenCalled();
    });

    it("says it is still running instead of timing out", async () => {
        call.mockReturnValue(new Promise(() => undefined));
        const pending = run();
        await vi.advanceTimersByTimeAsync(RUN_WAIT_MS);
        const res = await pending;
        expect(res.isError).toBeUndefined();
        expect(JSON.parse(res.content[0].text).status).toBe("running");
        expect(call).toHaveBeenCalledTimes(1);
    });

    it.each([
        [new Error("socket closed"), "socket closed"],
        ["gone", "gone"]
    ])("logs a failure nobody is waiting for: %s", async (error, text) => {
        let fail: (e: unknown) => void = () => undefined;
        call.mockReturnValue(new Promise((_, reject) => (fail = reject)));
        const pending = run();
        await vi.advanceTimersByTimeAsync(RUN_WAIT_MS);
        await pending;
        fail(error);
        await vi.advanceTimersByTimeAsync(0);
        expect(console.error).toHaveBeenCalledWith(
            `competitor_discovery_run: no report: ${text}`
        );
    });
});
