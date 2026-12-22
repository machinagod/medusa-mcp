import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { defineStoreExtensionTools } from "../src/services/store-extensions";
import storeExtensionsModule from "../src/tools/store-extensions.module";
import type { McpTool } from "../src/tools/types";

describe("store extension tools", () => {
    const call = vi.fn();
    let tools: McpTool[];

    beforeEach(() => {
        call.mockReset();
        call.mockResolvedValue({ ok: true });
        tools = defineStoreExtensionTools(call);
    });

    const tool = (name: string): McpTool => {
        const found = tools.find((t) => t.name === name);
        if (!found) throw new Error(`No tool ${name}`);
        return found;
    };
    const accepts = (name: string, input: unknown): boolean =>
        z.object(tool(name).inputSchema as any).safeParse(input).success;

    it("is built from the module's request function", () => {
        const built = storeExtensionsModule.defineTools({
            request: call
        } as any);
        expect(built).toHaveLength(tools.length);
    });

    it("marks only the two writing tools as changing something", () => {
        expect(
            tools
                .filter((t) => !t.annotations?.readOnlyHint)
                .map((t) => [t.name, t.annotations?.destructiveHint])
        ).toEqual([
            ["product_attributes_set", true],
            ["moloni_sync", true]
        ]);
    });

    it.each([
        [
            "competitor_price_history",
            { product_ids: ["prod_1", "prod_2"] },
            "/admin/competitor-prices/price-history",
            { product_ids: "prod_1,prod_2" }
        ],
        [
            "competitor_products_list",
            { q: "glove", match_status: "fuzzy", limit: 5 },
            "/admin/competitor-products",
            { q: "glove", match_status: "fuzzy", limit: 5 }
        ],
        [
            "lead_stats",
            { from: "2026-01-01", to: "2026-01-31" },
            "/admin/lead-stats",
            { from: "2026-01-01", to: "2026-01-31" }
        ],
        [
            "reorder_recommendations",
            { q: "acme", offset: 25 },
            "/admin/recommendations",
            { q: "acme", offset: 25 }
        ]
    ])("%s reads with its filters", async (name, input, path, query) => {
        expect(accepts(name, input)).toBe(true);
        await tool(name).handler(input);
        expect(call.mock.calls).toEqual([["get", path, { query }]]);
    });

    it.each([
        ["competitors_list", {}, "/admin/competitors"],
        ["customer_link_audit", {}, "/admin/recommendations/sync-audit"],
        [
            "product_attributes_get",
            { product_id: "prod_1" },
            "/admin/products/prod_1/attributes"
        ]
    ])("%s reads its route", async (name, input, path) => {
        await tool(name).handler(input);
        expect(call.mock.calls).toEqual([["get", path]]);
    });

    it.each([
        [{}, { offset: 0, limit: 50 }, 0, 50],
        [{ offset: 58, limit: 10 }, { offset: 58, limit: 10 }, 58, 2]
    ])("pages price gaps for %j", async (input, page, first, length) => {
        call.mockResolvedValue({
            gaps: Array.from({ length: 60 }, (_, i) => i)
        });
        const result: any = await tool("competitor_price_gaps").handler({
            position: "above",
            ...input
        });
        expect(call).toHaveBeenCalledWith(
            "get",
            "/admin/competitor-prices/gaps",
            { query: { position: "above" } }
        );
        const { gaps, ...rest } = JSON.parse(result.content[0].text);
        expect(rest).toEqual({ count: 60, ...page });
        expect([gaps[0], gaps.length]).toEqual([first, length]);
    });

    it("pages product watches", async () => {
        call.mockResolvedValue({ product_watches: [1, 2, 3] });
        const result: any = await tool("product_watches_list").handler({
            limit: 1,
            offset: 1
        });
        expect(call.mock.calls).toEqual([["get", "/admin/product-watches"]]);
        expect(JSON.parse(result.content[0].text)).toEqual({
            count: 3,
            offset: 1,
            limit: 1,
            product_watches: [2]
        });
    });

    it("replaces attributes only with both lists given", async () => {
        const lists = { highlights: ["Strong"], specs: [{ value: "5" }] };
        const input = { product_id: "prod_1", ...lists };
        expect(accepts("product_attributes_set", input)).toBe(true);
        expect(
            accepts("product_attributes_set", {
                product_id: "prod_1",
                highlights: []
            })
        ).toBe(false);
        await tool("product_attributes_set").handler(input);
        expect(call.mock.calls).toEqual([
            ["post", "/admin/products/prod_1/attributes", { body: lists }]
        ]);
    });

    it.each([
        [{}, { dry_run: true }],
        [
            { dry_run: false, entities: ["stock"] },
            { dry_run: false, entities: ["stock"] }
        ]
    ])("syncs Moloni for real only when told to: %j", async (input, body) => {
        await tool("moloni_sync").handler(input);
        expect(call.mock.calls).toEqual([
            ["post", "/admin/moloni/sync", { body }]
        ]);
    });

    it.each([
        ["product_attributes_get", { product_id: "../orders" }],
        ["competitor_price_history", { product_ids: [] }],
        ["lead_stats", { from: "01/02/2026" }],
        ["moloni_sync", { entities: ["orders"] }]
    ])("%s rejects %j", (name, input) => {
        expect(accepts(name, input)).toBe(false);
    });
});
