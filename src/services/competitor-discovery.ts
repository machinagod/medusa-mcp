import { defineTool } from "../utils/define-tools";
import { writes } from "../utils/tool-helpers";
import type { BackendCall, McpTool } from "../tools/types";

/**
 * Competitor price-intelligence discovery tools.
 *
 * Thin MCP wrappers over the Medusa backend's custom
 * `/admin/competitor-prices/discovery/*` routes, so the competitor-discovery
 * Claude skill drives the queue through MCP tools instead of curl. Two queues:
 *  - forward (product-anchored): our product → find it at competitors
 *  - catalog (competitor-anchored): crawl a competitor's whole catalog → match
 * Plus parser self-correction (parser_issues / fix_parser), a scrape trigger and
 * a trigger for the backend's own (paid) product discovery.
 *
 * `call(method, path, { query?, body? })` performs the authenticated request and
 * returns the parsed JSON; it is injected so the tools stay pure and testable.
 */
const BASE = "/admin/competitor-prices";
const D = `${BASE}/discovery`;

/** Same handful the backend defaults to: every product researched costs money. */
const DEFAULT_RUN_PRODUCTS = 5;

/** How long a run may hold the tool call open; MCP clients give up at about 60 s. */
export const RUN_WAIT_MS = 45_000;

const STILL_RUNNING = {
    status: "running",
    message:
        "Discovery is still running in the backend. Follow researched_today in competitor_discovery_stats; do not start it again."
};

/**
 * The backend answers only when the whole run is done, which can take minutes,
 * and carries on if nobody is waiting. So wait a while for the report, then say
 * it is still running. A failure after that has no caller left: log it.
 */
async function reportOrRunning(run: Promise<unknown>): Promise<unknown> {
    let timer: NodeJS.Timeout | undefined;
    let answered = false;
    run.catch((error: unknown) => {
        if (!answered) return;
        console.error(
            `competitor_discovery_run: no report: ${
                error instanceof Error ? error.message : String(error)
            }`
        );
    });
    const timeout = new Promise((resolve) => {
        timer = setTimeout(() => {
            answered = true;
            resolve(STILL_RUNNING);
        }, RUN_WAIT_MS);
    });
    try {
        return await Promise.race([run, timeout]);
    } finally {
        clearTimeout(timer);
    }
}

export function defineCompetitorDiscoveryTools(call: BackendCall): McpTool[] {
    return [
        defineTool((z) => ({
            name: "competitor_discovery_next_batch",
            description:
                "Forward discovery (pull): next batch of our product watches due to be found at competitors, plus the active competitor list. Returns { count, watches, competitors }.",
            inputSchema: {
                limit: z.number().int().positive().max(100).optional(),
                force: z.boolean().optional()
            },
            handler: (input) =>
                call("get", `${D}/next-batch`, {
                    query: { limit: input.limit, force: input.force }
                })
        })),
        defineTool((z) => ({
            name: "competitor_discovery_submit",
            description:
                "Forward discovery (push): submit the competitor listings found for one watched product. Creates mappings and resets the watch's miss back-off.",
            inputSchema: {
                watch_id: z.string().optional(),
                product_id: z.string().optional(),
                listings: z
                    .array(
                        z.object({
                            competitor_handle: z.string(),
                            url: z.string(),
                            competitor_name: z.string().optional(),
                            competitor_base_url: z.string().optional(),
                            competitor_country: z.string().optional(),
                            competitor_price_tax_basis: z
                                .enum(["incl", "excl"])
                                .optional(),
                            competitor_scraper_key: z.string().optional(),
                            competitor_scraper_hints: z
                                .record(z.string(), z.unknown())
                                .optional(),
                            is_new_competitor: z.boolean().optional(),
                            title: z.string().optional(),
                            brand: z.string().optional(),
                            sku: z.string().optional(),
                            ean: z.string().optional(),
                            confidence: z.number().optional()
                        })
                    )
                    .default([])
            },
            handler: (input) =>
                call("post", `${D}/submit`, {
                    body: {
                        watch_id: input.watch_id,
                        product_id: input.product_id,
                        listings: input.listings
                    }
                })
        })),
        defineTool((z) => ({
            name: "competitor_discovery_skip",
            description:
                "Forward discovery: nothing found for this watch — mark it a miss (climbs the back-off, retires it after repeated misses).",
            inputSchema: {
                watch_id: z.string().optional(),
                product_id: z.string().optional()
            },
            handler: (input) =>
                call("post", `${D}/skip`, {
                    body: {
                        watch_id: input.watch_id,
                        product_id: input.product_id
                    }
                })
        })),
        defineTool((z) => ({
            name: "competitor_discovery_stats",
            description:
                "Discovery queue health: due/total watches, total/matched/unmatched mappings.",
            inputSchema: {},
            handler: () => call("get", `${D}/stats`)
        })),
        defineTool((z) => ({
            name: "competitor_discovery_parser_issues",
            description:
                "Competitors whose deterministic parser yields no prices (all mappings failing) — with the current recipe and sample failing URLs, for self-correction.",
            inputSchema: {},
            handler: () => call("get", `${D}/parser-issues`)
        })),
        defineTool((z) => ({
            name: "competitor_discovery_fix_parser",
            description:
                "Apply a corrected scraper_key / scraper_hints / price_tax_basis to a competitor (or deactivate a login-gated store).",
            inputSchema: {
                competitor_id: z.string().optional(),
                competitor_handle: z.string().optional(),
                scraper_key: z.string().optional(),
                scraper_hints: z.record(z.string(), z.unknown()).optional(),
                price_tax_basis: z
                    .enum(["incl", "excl"])
                    .optional()
                    .describe("Do the shop's listed prices include VAT?"),
                deactivate: z.boolean().optional()
            },
            handler: (input) =>
                call("post", `${D}/fix-parser`, { body: { ...input } })
        })),
        defineTool((z) => ({
            name: "competitor_discovery_catalog_next_batch",
            description:
                "Reverse discovery (pull): next batch of competitors due for a CATALOG crawl, each with the listing URLs we already track so you skip them.",
            inputSchema: {
                limit: z.number().int().positive().max(50).optional(),
                force: z.boolean().optional()
            },
            handler: (input) =>
                call("get", `${D}/catalog/next-batch`, {
                    query: { limit: input.limit, force: input.force }
                })
        })),
        defineTool((z) => ({
            name: "competitor_discovery_catalog_submit",
            description:
                "Reverse discovery (push): submit the listings crawled from a competitor's catalog. They become unmatched mappings, then the matcher resolves them to our products. Returns { created, matched, report }.",
            inputSchema: {
                competitor_id: z.string().optional(),
                competitor_handle: z.string().optional(),
                listings: z
                    .array(
                        z.object({
                            url: z.string(),
                            title: z.string().optional(),
                            brand: z.string().optional(),
                            sku: z.string().optional(),
                            ean: z.string().optional()
                        })
                    )
                    .default([])
            },
            handler: (input) =>
                call("post", `${D}/catalog/submit`, {
                    body: {
                        competitor_id: input.competitor_id,
                        competitor_handle: input.competitor_handle,
                        listings: input.listings
                    }
                })
        })),
        defineTool((z) => ({
            name: "competitor_discovery_scrape",
            description:
                "Trigger a price scrape of competitor mappings (e.g. right after submitting new ones). force=true ignores the per-mapping schedule.",
            inputSchema: {
                mapping_ids: z.array(z.string()).optional(),
                limit: z.number().int().positive().optional(),
                force: z.boolean().optional()
            },
            handler: (input) =>
                call("post", `${BASE}/scrape`, { body: { ...input } })
        })),
        writes(
            defineTool((z) => ({
                name: "competitor_discovery_run",
                description:
                    "Start the store's own product discovery now: Claude searches the web for other shops selling our due products. COSTS MONEY per product and saves verified matches live, so only run it when the user asks. limit defaults to 5 and counts towards the daily limit. Returns product.status (done, paused, no_agent, already_running, limit_reached, aborted) with counts and estimated cost, or status running when it takes longer than 45 seconds.",
                inputSchema: {
                    limit: z
                        .number()
                        .int()
                        .positive()
                        .max(1000)
                        .default(DEFAULT_RUN_PRODUCTS)
                },
                handler: (input) =>
                    reportOrRunning(
                        call("post", `${BASE}/discover`, {
                            body: {
                                mode: "product",
                                limit: input.limit ?? DEFAULT_RUN_PRODUCTS
                            }
                        })
                    )
            }))
        )
    ];
}
