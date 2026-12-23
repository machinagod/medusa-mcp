import type { BackendCall, McpTool } from "../tools/types";
import { defineTool } from "../utils/define-tools";
import { ID, destructive, readOnly, writes } from "../utils/tool-helpers";

const REVIEWS = "/admin/content-review/documents";
const DOCUMENTS = "/admin/product-documents";

const REVIEW_KINDS = ["spec", "sds"] as const;
const KIND_HELP = "spec is the technical sheet, sds the safety data sheet.";

const DOCUMENT_TYPES = [
    "ficha_tecnica",
    "fds",
    "resumo_seguranca",
    "declaracao_conformidade",
    "catalogo",
    "outro"
] as const;

export const LANGUAGES = [
    "pt",
    "multi-com-pt",
    "pt-BR",
    "es",
    "en",
    "fr",
    "it",
    "de",
    "multi-sem-pt",
    "incerto"
] as const;
export const LANGUAGE_HELP =
    "multi-com-pt is multilingual with Portuguese, multi-sem-pt without it, incerto unknown.";

/**
 * Tools for the "Fichas técnicas" admin screen (does each PDF belong to its
 * product?) and for the list of documents on each product.
 */
export function defineProductDocumentTools(call: BackendCall): McpTool[] {
    return [
        readOnly(reviewsListTool(call)),
        ...reviewWrites(call).map(writes),
        readOnly(documentsGetTool(call)),
        // Like adding: what is sent there shows in the store at once.
        destructive(uploadLinkTool(call)),
        ...documentChanges(call).map(destructive)
    ];
}

function reviewsListTool(call: BackendCall): McpTool {
    return defineTool((z) => ({
        name: "document_reviews_list",
        description:
            "Product PDFs (technical and safety data sheets) with the reviewer's verdict and the automatic reading's score and reason, plus counts per status.",
        inputSchema: {
            status: z
                .enum([
                    "pending",
                    "new_sheet",
                    "match",
                    "mismatch",
                    "missing",
                    "all"
                ])
                .optional()
                .describe(
                    "Defaults to pending. new_sheet is a replaced PDF not judged yet; missing is a product without a technical sheet."
                ),
            severity: z
                .enum(["all", "alta", "media", "baixa", "ok", "none"])
                .optional()
                .describe(
                    "How serious the automatic reading's doubts are; none is not read yet."
                ),
            sort: z
                .enum(["worst", "best", "title"])
                .optional()
                .describe("Defaults to worst."),
            q: z.string().max(200).optional(),
            limit: z.number().int().positive().max(200).optional(),
            offset: z.number().int().nonnegative().optional()
        },
        handler: (input) =>
            // Each row carries its reading, so keep pages small.
            call("get", REVIEWS, { query: { limit: 20, ...input } })
    }));
}

function reviewWrites(call: BackendCall): McpTool[] {
    return [
        defineTool((z) => ({
            name: "document_review_decide",
            description:
                "Records whether a PDF belongs to its product, replacing any earlier verdict. Does not change the product.",
            inputSchema: {
                product_id: z.string().regex(ID),
                kind: z.enum(REVIEW_KINDS).describe(KIND_HELP),
                url: z
                    .string()
                    .min(1)
                    .max(2000)
                    .describe(
                        "The PDF that was judged, from document_reviews_list. Refused if the product has another one now."
                    ),
                decision: z.enum(["match", "mismatch"]),
                note: z
                    .string()
                    .max(1000)
                    .optional()
                    .describe("Omit to keep the stored note; empty clears it.")
            },
            handler: (input) =>
                call("post", `${REVIEWS}/decisions`, { body: { ...input } })
        })),
        defineTool((z) => ({
            name: "document_review_clear",
            description:
                "Removes the verdict and note on a PDF, so it is pending again. Does not change the product.",
            inputSchema: {
                product_id: z.string().regex(ID),
                kind: z.enum(REVIEW_KINDS).describe(KIND_HELP)
            },
            handler: (input) =>
                call(
                    "delete",
                    `${REVIEWS}/decisions/${input.product_id}/${input.kind}`
                )
        })),
        defineTool((z) => ({
            name: "document_review_reanalyze",
            description:
                "Has the store read a product's PDF with Claude again. COSTS MONEY per call. Returns at once; the new reading shows up in document_reviews_list later.",
            inputSchema: {
                product_id: z.string().regex(ID),
                kind: z.enum(REVIEW_KINDS).describe(KIND_HELP)
            },
            handler: (input) =>
                call("post", `${REVIEWS}/audit`, { body: { ...input } })
        }))
    ];
}

function documentsGetTool(call: BackendCall): McpTool {
    return defineTool((z) => ({
        name: "product_documents_get",
        description:
            "All documents on a product with type, language and address. best_spec is the one shoppers get as the technical sheet.",
        inputSchema: { product_id: z.string().regex(ID) },
        handler: (input) => call("get", `${DOCUMENTS}/${input.product_id}`)
    }));
}

const REPLACE_HELP =
    "true takes the place of the product's documents of the same type and language. Without it the store keeps showing the first one. The old files are kept.";

function uploadLinkTool(call: BackendCall): McpTool {
    return defineTool((z) => ({
        name: "product_document_upload_link",
        description:
            'Gives a one-time address to add a PDF you have as a file (up to 25 MB) to a product: send it with curl -T file.pdf "<upload_url>". Good for 10 minutes and one upload. The document is in the store as soon as it is sent. For a PDF on the web, use product_document_add.',
        inputSchema: {
            product_id: z.string().regex(ID),
            type: z.enum(DOCUMENT_TYPES),
            language: z.enum(LANGUAGES).describe(LANGUAGE_HELP),
            label: z.string().max(120).optional(),
            replace: z.boolean().optional().describe(REPLACE_HELP)
        },
        handler: ({ product_id, ...body }: DocumentChange) =>
            call("post", `${DOCUMENTS}/${product_id}/upload-link`, { body })
    }));
}

interface DocumentChange {
    product_id: string;
    [field: string]: unknown;
}

function documentChanges(call: BackendCall): McpTool[] {
    const change = (
        action: "add" | "update" | "remove",
        { product_id, ...body }: DocumentChange
    ) =>
        call("post", `${DOCUMENTS}/${product_id}`, {
            body: { action, ...body }
        });
    return [
        defineTool((z) => ({
            name: "product_document_add",
            description:
                "Adds a PDF of any type to a product from its public https address. The store keeps and serves its own copy; if it cannot download the PDF, nothing is added and the answer says why. Can change which technical sheet the store shows. For a PDF you have as a file, use product_document_upload_link.",
            inputSchema: {
                product_id: z.string().regex(ID),
                url: z.url({ protocol: /^https$/ }).max(2000),
                type: z.enum(DOCUMENT_TYPES),
                language: z.enum(LANGUAGES).describe(LANGUAGE_HELP),
                label: z.string().max(120).optional(),
                replace: z.boolean().optional().describe(REPLACE_HELP)
            },
            handler: (input: DocumentChange) => change("add", input)
        })),
        defineTool((z) => ({
            name: "product_document_update",
            description:
                "Changes a document's type, language or label. Can change which technical sheet the store shows.",
            inputSchema: {
                product_id: z.string().regex(ID),
                id: z
                    .string()
                    .min(1)
                    .max(100)
                    .describe("Document id from product_documents_get."),
                type: z.enum(DOCUMENT_TYPES).optional(),
                language: z.enum(LANGUAGES).optional().describe(LANGUAGE_HELP),
                label: z
                    .string()
                    .max(120)
                    .optional()
                    .describe("Empty clears it.")
            },
            handler: (input: DocumentChange) => change("update", input)
        })),
        defineTool((z) => ({
            name: "product_document_remove",
            description:
                "Takes a document off a product and the store. The file itself is kept.",
            inputSchema: {
                product_id: z.string().regex(ID),
                id: z
                    .string()
                    .min(1)
                    .max(100)
                    .describe("Document id from product_documents_get.")
            },
            handler: (input: DocumentChange) => change("remove", input)
        }))
    ];
}
