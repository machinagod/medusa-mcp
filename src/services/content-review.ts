import type { BackendCall, McpTool } from "../tools/types";
import { defineTool } from "../utils/define-tools";
import {
    ID,
    destructive,
    page,
    readOnly,
    writes,
    type Paging
} from "../utils/tool-helpers";

const BASE = "/admin/content-review";

/**
 * Tools for the "Revisão" admin screens: the page review queue and its
 * decisions, and the audit problems waiting for approval ("Problemas").
 */
export function defineContentReviewTools(call: BackendCall): McpTool[] {
    return [
        ...reviewReads(call).map(readOnly),
        ...reviewWrites(call).map(writes),
        readOnly(issuesListTool(call)),
        writes(issuesImportTool(call)),
        ...issueDecisions(call).map(destructive)
    ];
}

function reviewReads(call: BackendCall): McpTool[] {
    return [
        defineTool((z) => ({
            name: "content_review_queue",
            description:
                "Ids of products whose page nobody has reviewed yet, published ones first. The order within each group is random on every call. count is the total before paging.",
            inputSchema: {
                limit: z.number().int().positive().max(200).optional(),
                offset: z.number().int().nonnegative().optional()
            },
            handler: async (input: Paging) => {
                const { product_ids, published_remaining } = (await call(
                    "get",
                    `${BASE}/queue`
                )) as { product_ids: unknown[]; published_remaining: number };
                return {
                    published_remaining,
                    ...page("product_ids", product_ids, input)
                };
            }
        })),
        defineTool((z) => ({
            name: "content_review_product",
            description:
                "A product's page as a reviewer sees it: texts, categories, highlights, specs, active images, links and the stored decision.",
            inputSchema: { product_id: z.string().regex(ID) },
            handler: (input) =>
                call("get", `${BASE}/product/${input.product_id}`)
        })),
        defineTool((z) => ({
            name: "content_reviews_list",
            description:
                "Page review decisions with counts. Products that changed since their decision come first, with what changed.",
            inputSchema: {
                decision: z
                    .enum(["ok", "review"])
                    .optional()
                    .describe("review means it needs work. Defaults to both."),
                q: z.string().max(200).optional().describe("Title or SKU."),
                changed: z
                    .boolean()
                    .optional()
                    .describe("true lists only products changed since."),
                limit: z.number().int().positive().max(100).optional(),
                offset: z.number().int().nonnegative().optional()
            },
            handler: (input) =>
                call("get", `${BASE}/decisions`, { query: { ...input } })
        }))
    ];
}

function reviewWrites(call: BackendCall): McpTool[] {
    return [
        defineTool((z) => ({
            name: "content_review_decide",
            description:
                "Records whether a product's page is ok or needs work (review), replacing any earlier decision. Does not change the product.",
            inputSchema: {
                product_id: z.string().regex(ID),
                decision: z.enum(["ok", "review"]),
                flagged_fields: z
                    .array(
                        z.enum([
                            "image",
                            "title",
                            "subtitle",
                            "category",
                            "description",
                            "specs"
                        ])
                    )
                    .max(12)
                    .optional()
                    .describe("Parts needing work. Omit to keep the stored."),
                note: z
                    .string()
                    .max(2000)
                    .optional()
                    .describe("Omit to keep the stored note; empty clears it.")
            },
            handler: (input) =>
                call("post", `${BASE}/decisions`, { body: { ...input } })
        })),
        defineTool((z) => ({
            name: "content_review_clear",
            description:
                "Removes a product's review decision and note, so it returns to the review queue. Does not change the product.",
            inputSchema: { product_id: z.string().regex(ID) },
            handler: (input) =>
                call("delete", `${BASE}/decisions/${input.product_id}`)
        }))
    ];
}

function issuesListTool(call: BackendCall): McpTool {
    return defineTool((z) => ({
        name: "content_issues_list",
        description:
            "Problems found on product pages, each with the current text, the proposed text and its source, grouped by product with the most serious first. limit, offset and count are in products.",
        inputSchema: {
            status: z
                .enum(["open", "approved", "rejected", "stale", "all"])
                .optional()
                .describe(
                    "Defaults to open. stale means the page text changed since."
                ),
            severity: z.enum(["high", "medium", "low"]).optional(),
            origin: z
                .string()
                .max(40)
                .optional()
                .describe("Name of the audit that found it."),
            published: z
                .boolean()
                .optional()
                .describe("Only published, or only unpublished, products."),
            q: z.string().max(200).optional().describe("Title, handle or SKU."),
            limit: z.number().int().positive().max(100).optional(),
            offset: z.number().int().nonnegative().optional()
        },
        handler: (input) =>
            call("get", `${BASE}/issues`, { query: { ...input } })
    }));
}

function issuesImportTool(call: BackendCall): McpTool {
    return defineTool((z) => ({
        name: "content_issues_import",
        description:
            "Adds page problems for a person to approve or reject. Does not change products. An external_key already present is updated while undecided; decided or deleted ones stay as they are.",
        inputSchema: {
            issues: z
                .array(
                    z.object({
                        external_key: z
                            .string()
                            .trim()
                            .min(1)
                            .max(200)
                            .describe("Your stable id for this problem."),
                        product_id: z.string().regex(ID).max(100),
                        kind: z.enum(["text", "image"]),
                        field: z.enum([
                            "subtitle",
                            "description",
                            "highlight",
                            "spec",
                            "title",
                            "image"
                        ]),
                        locator: z
                            .object({
                                index: z
                                    .number()
                                    .int()
                                    .min(0)
                                    .max(1000)
                                    .optional(),
                                label: z.string().max(300).optional()
                            })
                            .optional()
                            .describe("Which highlight or spec."),
                        severity: z.enum(["high", "medium", "low"]),
                        origin: z.string().trim().min(1).max(40),
                        group_key: z.string().max(200).optional(),
                        current_text: z
                            .string()
                            .max(6000)
                            .describe(
                                "Exact fragment on the page; must occur once."
                            ),
                        proposed_text: z.string().max(6000).optional(),
                        explanation: z.string().max(2000).optional(),
                        source: z
                            .object({
                                id: z.string().max(20).optional(),
                                label: z.string().max(500).optional(),
                                url: z.string().max(1000).optional(),
                                quote: z.string().max(2000).optional()
                            })
                            .optional(),
                        reasoning: z.string().max(4000).optional(),
                        evidence_ref: z.string().max(500).optional()
                    })
                )
                .min(1)
                .max(500)
        },
        handler: (input) =>
            call("post", `${BASE}/issues/import`, {
                body: { issues: input.issues }
            })
    }));
}

function issueDecisions(call: BackendCall): McpTool[] {
    return [
        defineTool((z) => ({
            name: "content_issue_decide",
            description:
                "Approves or rejects one page problem. Approving a subtitle, description, highlight or spec CHANGES THE LIVE PRODUCT TEXT at once; get the user's approval of the exact text first. Title and image approvals are only recorded. content_issue_undo reverses it.",
            inputSchema: {
                issue_id: z.string().regex(ID),
                decision: z.enum(["approve", "reject"]),
                text: z
                    .string()
                    .max(6000)
                    .optional()
                    .describe("Text to apply. Defaults to the proposal."),
                note: z.string().max(1000).optional()
            },
            handler: ({ issue_id, ...body }) =>
                call("post", `${BASE}/issues/${issue_id}/decision`, { body })
        })),
        defineTool((z) => ({
            name: "content_issue_undo",
            description:
                "Reopens a decided problem and puts the previous text back on the live product. Refused if the text was edited since.",
            inputSchema: { issue_id: z.string().regex(ID) },
            handler: (input) =>
                call("post", `${BASE}/issues/${input.issue_id}/undo`)
        })),
        defineTool((z) => ({
            name: "content_issue_delete",
            description:
                "Drops an undecided problem, such as a duplicate. A later import does not bring it back.",
            inputSchema: { issue_id: z.string().regex(ID) },
            handler: (input) =>
                call("delete", `${BASE}/issues/${input.issue_id}`)
        }))
    ];
}
