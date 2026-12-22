import type { BackendCall, McpTool } from "../tools/types";
import { defineTool } from "../utils/define-tools";

/**
 * Tools for the store's own admin routes: competitor analysis, product
 * attributes, lead statistics, reorder recommendations and the Moloni sync.
 * None of these are in Medusa's API spec, so they are described here.
 *
 * `call` performs the authenticated request; injected so the tools stay pure.
 */
export function defineStoreExtensionTools(call: BackendCall): McpTool[] {
    return [
        ...competitorTools(call).map(readOnly),
        ...insightTools(call).map(readOnly),
        readOnly(attributesTool(call)),
        destructive(setAttributesTool(call)),
        destructive(moloniSyncTool(call))
    ];
}

const DEFAULT_LIMIT = 50;
/** Ids go into the path, so nothing that could change the route is allowed. */
const ID = /^[\w-]+$/;

interface Paging {
    limit?: number;
    offset?: number;
}

/** Pages a route that has no paging of its own and returns every row. */
function page(name: string, rows: unknown[], input: Paging) {
    const { offset = 0, limit = DEFAULT_LIMIT } = input;
    return {
        count: rows.length,
        offset,
        limit,
        [name]: rows.slice(offset, offset + limit)
    };
}

const readOnly = (tool: McpTool): McpTool => ({
    ...tool,
    annotations: { readOnlyHint: true }
});

const destructive = (tool: McpTool): McpTool => ({
    ...tool,
    annotations: { readOnlyHint: false, destructiveHint: true }
});

function competitorTools(call: BackendCall): McpTool[] {
    return [
        defineTool((z) => ({
            name: "competitor_price_gaps",
            description:
                "Our price against the market, per product with confirmed competitor matches, most above market first. Prices are in cents per base unit, without VAT. vs_min_pct and vs_median_pct are positive when we are dearer; below_cost means a competitor sells below our cost. count is the total before paging.",
            inputSchema: {
                position: z
                    .enum(["above", "at", "below", "unknown"])
                    .optional()
                    .describe("Our price relative to the market."),
                limit: z.number().int().positive().max(200).optional(),
                offset: z.number().int().nonnegative().optional()
            },
            handler: async (input: Paging & { position?: string }) => {
                const { gaps } = (await call(
                    "get",
                    "/admin/competitor-prices/gaps",
                    { query: { position: input.position } }
                )) as { gaps: unknown[] };
                return page("gaps", gaps, input);
            }
        })),
        defineTool((z) => ({
            name: "competitor_price_history",
            description:
                "Price history of our products and of competitors, oldest first, as [timestamp in ms, cents without VAT] points under `ours` and `market`.",
            inputSchema: {
                product_ids: z.array(z.string().regex(ID)).min(1).max(20)
            },
            handler: (input: { product_ids: string[] }) =>
                call("get", "/admin/competitor-prices/price-history", {
                    query: { product_ids: input.product_ids.join(",") }
                })
        })),
        defineTool((z) => ({
            name: "competitor_products_list",
            description:
                "Competitor listings with their latest price, grouped by our product. Shows confirmed matches and fuzzy proposals unless match_status is set. limit, offset and count are in products, not listings.",
            inputSchema: {
                q: z
                    .string()
                    .optional()
                    .describe("Our title or SKU, or competitor name or title."),
                product_id: z.string().optional(),
                competitor_id: z.string().optional(),
                match_status: z
                    .enum(["confirmed", "fuzzy", "catalog_only"])
                    .optional(),
                limit: z.number().int().positive().max(200).optional(),
                offset: z.number().int().nonnegative().optional()
            },
            handler: (input) =>
                call("get", "/admin/competitor-products", {
                    // Each listing carries its scraped data, so keep pages small.
                    query: { limit: 10, ...input }
                })
        })),
        defineTool(() => ({
            name: "competitors_list",
            description:
                "Tracked competitors with their scraper settings and how many listings are matched and priced.",
            inputSchema: {},
            handler: () => call("get", "/admin/competitors")
        })),
        defineTool((z) => ({
            name: "product_watches_list",
            description:
                "Our products that are monitored for new competitor stores. count is the total before paging.",
            inputSchema: {
                limit: z.number().int().positive().max(200).optional(),
                offset: z.number().int().nonnegative().optional()
            },
            handler: async (input: Paging) => {
                const { product_watches } = (await call(
                    "get",
                    "/admin/product-watches"
                )) as { product_watches: unknown[] };
                return page("product_watches", product_watches, input);
            }
        }))
    ];
}

function insightTools(call: BackendCall): McpTool[] {
    return [
        defineTool((z) => ({
            name: "lead_stats",
            description:
                "Counts of storefront form leads by kind and landing page. Dates are Lisbon calendar days, both inclusive; the default is the last 90 days and the longest range is 731.",
            inputSchema: {
                from: z.iso.date().optional().describe("YYYY-MM-DD"),
                to: z.iso.date().optional().describe("YYYY-MM-DD")
            },
            handler: (input) =>
                call("get", "/admin/lead-stats", { query: { ...input } })
        })),
        defineTool((z) => ({
            name: "reorder_recommendations",
            description:
                "Suggested reorders per customer, with the backtest summary.",
            inputSchema: {
                q: z
                    .string()
                    .optional()
                    .describe("Customer name, product name or reference."),
                limit: z.number().int().positive().max(100).optional(),
                offset: z.number().int().nonnegative().optional()
            },
            handler: (input) =>
                call("get", "/admin/recommendations", { query: { ...input } })
        })),
        defineTool(() => ({
            name: "customer_link_audit",
            description:
                "How many store customers are linked to their Moloni customer, and how many of the rest could be. Changes nothing.",
            inputSchema: {},
            handler: () => call("get", "/admin/recommendations/sync-audit")
        }))
    ];
}

function attributesTool(call: BackendCall): McpTool {
    return defineTool((z) => ({
        name: "product_attributes_get",
        description: "A product's highlights and technical specs.",
        inputSchema: { product_id: z.string().regex(ID) },
        handler: (input) =>
            call("get", `/admin/products/${input.product_id}/attributes`)
    }));
}

function setAttributesTool(call: BackendCall): McpTool {
    return defineTool((z) => ({
        name: "product_attributes_set",
        description:
            "REPLACES all of a product's highlights and specs. Read them with product_attributes_get first and send the full lists, including what should stay.",
        inputSchema: {
            product_id: z.string().regex(ID),
            // Required: the route deletes whichever list is left out.
            highlights: z.array(z.string().trim().min(1)),
            specs: z.array(
                z.object({
                    label: z.string().optional(),
                    value: z.string().trim().min(1),
                    unit: z.string().optional()
                })
            )
        },
        handler: (input) =>
            call("post", `/admin/products/${input.product_id}/attributes`, {
                body: { highlights: input.highlights, specs: input.specs }
            })
    }));
}

function moloniSyncTool(call: BackendCall): McpTool {
    return defineTool((z) => ({
        name: "moloni_sync",
        description:
            "Copies categories, products, prices, stock and customers from Moloni into the store. Only reports what would change unless dry_run is false. Always do a dry run first and get the user's approval of its report before a real run. A run can take minutes.",
        inputSchema: {
            dry_run: z
                .boolean()
                .optional()
                .describe("Defaults to true. false changes the live store."),
            entities: z
                .array(
                    z.enum([
                        "categories",
                        "products",
                        "prices",
                        "stock",
                        "customers"
                    ])
                )
                .min(1)
                .optional()
                .describe("Defaults to all."),
            limit: z
                .number()
                .int()
                .positive()
                .optional()
                .describe("Most products and customers to fetch."),
            product_status: z
                .enum(["draft", "published"])
                .optional()
                .describe("Defaults to draft.")
        },
        handler: (input) =>
            call("post", "/admin/moloni/sync", {
                // The route itself defaults to a real run.
                body: { ...input, dry_run: input.dry_run ?? true }
            })
    }));
}
