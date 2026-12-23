import type { BackendCall, McpTool } from "../tools/types";
import { defineTool } from "../utils/define-tools";
import { readOnly, writes } from "../utils/tool-helpers";
import { LANGUAGES, LANGUAGE_HELP } from "./product-documents";

const DRAFTS = "/admin/product-drafts";

/**
 * New supplier products, created as unpublished drafts from the supplier's
 * technical sheet. Nothing here publishes, prices or sends anything to Moloni:
 * a person confirms each draft first.
 */
export function defineProductDraftTools(call: BackendCall): McpTool[] {
    return [
        readOnly(listTool(call)),
        readOnly(duplicatesTool(call)),
        writes(createTool(call))
    ];
}

function listTool(call: BackendCall): McpTool {
    return defineTool((z) => ({
        name: "product_drafts_list",
        description:
            "New supplier products waiting for a person to confirm them (not in Moloni yet), newest first, each with the existing products it may duplicate.",
        inputSchema: {
            limit: z.number().int().positive().max(200).optional(),
            offset: z.number().int().nonnegative().optional()
        },
        handler: (input) =>
            call("get", DRAFTS, { query: { limit: 20, ...input } })
    }));
}

function duplicatesTool(call: BackendCall): McpTool {
    return defineTool((z) => ({
        name: "product_draft_duplicates",
        description:
            "Existing products that may be the same as a new one, retired ones included. Check this before writing a draft. reasons ean and reference are certain, name is only similar.",
        inputSchema: {
            name: z.string().min(1).max(200),
            supplier_reference: z.string().min(1).max(80).optional(),
            ean: z.string().max(20).optional(),
            code: z
                .string()
                .min(1)
                .max(80)
                .optional()
                .describe("Our own product code, if one is proposed.")
        },
        handler: (input) =>
            call("get", `${DRAFTS}/duplicates`, { query: { ...input } })
    }));
}

function createTool(call: BackendCall): McpTool {
    return defineTool((z) => ({
        name: "product_draft_create",
        description:
            "Creates ONE supplier product as an unpublished draft and stores a copy of its technical sheet. Text in European Portuguese. Leave out whatever the sheet does not state and never guess: put doubts in flags. Does not publish it, price it or create it in Moloni. Refused when a product with the same EAN or reference exists.",
        inputSchema: {
            name: z.string().min(1).max(200),
            supplier: z.string().min(1).max(120),
            supplier_reference: z
                .string()
                .min(1)
                .max(80)
                .optional()
                .describe("The supplier's own reference, as printed."),
            ean: z
                .string()
                .regex(/^\d{8,14}$/)
                .optional()
                .describe("EAN of the unit we would sell, digits only."),
            pack_size: z
                .string()
                .min(1)
                .max(120)
                .optional()
                .describe('As the supplier sells it, e.g. "2 x 5 L".'),
            subtitle: z.string().min(1).max(300).optional(),
            description: z.string().min(1).max(5000).optional(),
            highlights: z.array(z.string().min(1).max(300)).max(12).optional(),
            specs: z
                .array(
                    z.object({
                        label: z.string().min(1).max(80),
                        value: z.string().min(1).max(300),
                        unit: z.string().min(1).max(20).optional()
                    })
                )
                .max(40)
                .optional(),
            moloni: z
                .object({
                    name: z.string().min(1).max(200),
                    code: z.string().min(1).max(80),
                    category: z.string().min(1).max(120),
                    purchase_unit: z.string().min(1).max(60),
                    sale_unit: z.string().min(1).max(60)
                })
                .partial()
                .optional()
                .describe(
                    "Proposal for Moloni. A person confirms it, because name and code are locked once created. Leave the code out unless you were given the coding rule."
                ),
            flags: z
                .array(
                    z.object({
                        severity: z.enum(["high", "medium", "low"]),
                        detail: z.string().min(1).max(500)
                    })
                )
                .max(20)
                .optional()
                .describe("Doubts for the reviewer, in Portuguese."),
            document_url: z
                .url({ protocol: /^https$/ })
                .max(2000)
                .describe("Public https address of the technical sheet (PDF)."),
            document_language: z.enum(LANGUAGES).describe(LANGUAGE_HELP),
            allow_duplicate: z
                .boolean()
                .optional()
                .describe(
                    "Only when a person said the existing product is a different one."
                )
        },
        handler: ({ document_url, document_language, ...product }) =>
            call("post", DRAFTS, {
                body: {
                    ...product,
                    document: { url: document_url, language: document_language }
                }
            })
    }));
}
