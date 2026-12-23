import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { makeServer } from "../src/server";
import storeContentModule from "../src/tools/store-content.module";
import type { McpTool } from "../src/tools/types";
import { MAX_RAW_NAME } from "../src/utils/tool-name";

const REVIEW = "/admin/content-review";
const IMAGES = "/admin/product-images";
const DOCUMENTS = "/admin/product-documents";
const GRANTS = "/admin/customer-portal/viewer-grants";
const PDF = "https://files.example/sheet.pdf";
const PHOTO = "https://files.example/photo.jpg";
const p1 = { product_id: "prod_1" };

describe("store content tools", () => {
    const call = vi.fn();
    let tools: McpTool[];

    beforeEach(() => {
        call.mockReset();
        call.mockResolvedValue({ ok: true });
        tools = storeContentModule.defineTools({ request: call } as any);
    });

    const tool = (name: string): McpTool => {
        const found = tools.find((t) => t.name === name);
        if (!found) throw new Error(`No tool ${name}`);
        return found;
    };
    const parse = (name: string, input: unknown) =>
        z.object(tool(name).inputSchema as any).safeParse(input);
    const run = async (name: string, input: unknown): Promise<any> =>
        tool(name).handler(parse(name, input).data);

    it("labels every tool by what it can do", () => {
        const named = (match: (t: McpTool) => boolean) =>
            tools.filter(match).map((t) => t.name);
        expect(named((t) => t.annotations?.destructiveHint === true)).toEqual([
            "content_issue_decide",
            "content_issue_undo",
            "content_issue_delete",
            "product_document_upload_link",
            "product_document_add",
            "product_document_update",
            "product_document_remove",
            "product_image_upload",
            "product_images_update",
            "product_images_delete",
            "product_image_settings_set",
            "portal_viewer_grants_revoke"
        ]);
        expect(named((t) => t.annotations?.destructiveHint === false)).toEqual([
            "content_review_decide",
            "content_review_clear",
            "content_issues_import",
            "document_review_decide",
            "document_review_clear",
            "document_review_reanalyze",
            "product_draft_create",
            "product_image_flag",
            "product_image_generate"
        ]);
        expect(named((t) => t.annotations?.readOnlyHint === true)).toEqual([
            "content_review_queue",
            "content_review_product",
            "content_reviews_list",
            "content_issues_list",
            "document_reviews_list",
            "product_documents_get",
            "product_drafts_list",
            "product_draft_duplicates",
            "product_images_list",
            "product_image_duplicates",
            "product_image_trim_analysis",
            "product_image_generation_status",
            "product_image_settings_get",
            "product_changes_list",
            "lead_requests_list",
            "portal_viewer_grants_list"
        ]);
    });

    it("lists over MCP with names and schemas clients accept", async () => {
        const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
        const client = new Client({ name: "test", version: "1" });
        await makeServer(tools).connect(serverSide);
        await client.connect(clientSide);
        const listed = (await client.listTools()).tools;
        await client.close();
        expect(listed).toHaveLength(tools.length);
        expect(new Set(listed.map((t) => t.name)).size).toBe(tools.length);
        for (const t of listed) {
            expect(t.name.length).toBeLessThanOrEqual(MAX_RAW_NAME);
            expect(t.inputSchema.type).toBe("object");
        }
    });

    it("creates a draft product with its sheet as the document", async () => {
        const product = {
            name: "Lixívia Gel 5L",
            supplier: "Fornecedor",
            moloni: { sale_unit: "Uni." },
            flags: [{ severity: "low", detail: "Sem EAN" }]
        };
        await run("product_draft_create", {
            ...product,
            document_url: PDF,
            document_language: "pt"
        });
        expect(call.mock.calls).toEqual([
            [
                "post",
                "/admin/product-drafts",
                {
                    body: {
                        ...product,
                        document: { url: PDF, language: "pt" }
                    }
                }
            ]
        ]);
        const refused = (over: object) =>
            parse("product_draft_create", {
                ...product,
                document_url: PDF,
                document_language: "pt",
                ...over
            }).success;
        expect(refused({ document_url: "http://files.example/a.pdf" })).toBe(
            false
        );
        expect(refused({ ean: "560 123" })).toBe(false);
    });

    it.each([
        ["content_review_product", p1, `${REVIEW}/product/prod_1`],
        ["product_documents_get", p1, `${DOCUMENTS}/prod_1`],
        ["product_image_duplicates", p1, `${IMAGES}/prod_1/duplicates`],
        ["product_image_trim_analysis", p1, `${IMAGES}/prod_1/trim-analysis`],
        [
            "product_image_generation_status",
            { ...p1, job_id: "job-1" },
            `${IMAGES}/prod_1/generate/job-1`
        ],
        ["product_image_settings_get", {}, "/admin/product-image-settings"],
        ["portal_viewer_grants_list", {}, GRANTS]
    ])("%s reads its route", async (name, input, path) => {
        await run(name, input);
        expect(call.mock.calls).toEqual([["get", path]]);
    });

    it.each([
        [
            "content_reviews_list",
            { decision: "review", changed: true },
            `${REVIEW}/decisions`,
            { decision: "review", changed: true }
        ],
        [
            "content_issues_list",
            { severity: "high", published: true },
            `${REVIEW}/issues`,
            { severity: "high", published: true }
        ],
        [
            "document_reviews_list",
            { status: "mismatch" },
            `${REVIEW}/documents`,
            { status: "mismatch", limit: 20 }
        ],
        ["product_drafts_list", {}, "/admin/product-drafts", { limit: 20 }],
        [
            "product_draft_duplicates",
            { name: "Balde", code: "HI1" },
            "/admin/product-drafts/duplicates",
            { name: "Balde", code: "HI1" }
        ],
        [
            "product_images_list",
            { image_filter: "none", limit: 3 },
            IMAGES,
            { image_filter: "none", limit: 3 }
        ],
        [
            "product_changes_list",
            { ...p1, from: "2026-12-01" },
            "/admin/product-changes",
            { ...p1, from: "2026-12-01", limit: 20 }
        ]
    ])("%s reads with its filters", async (name, input, path, query) => {
        await run(name, input);
        expect(call.mock.calls).toEqual([["get", path, { query }]]);
    });

    it("pages the review queue", async () => {
        call.mockResolvedValue({
            product_ids: ["a", "b", "c"],
            total: 3,
            published_remaining: 2
        });
        const result = await run("content_review_queue", {
            limit: 1,
            offset: 1
        });
        expect(call.mock.calls).toEqual([["get", `${REVIEW}/queue`]]);
        expect(JSON.parse(result.content[0].text)).toEqual({
            published_remaining: 2,
            count: 3,
            offset: 1,
            limit: 1,
            product_ids: ["b"]
        });
    });

    it("pages lead requests and keeps the rest of the answer", async () => {
        call.mockResolvedValue({
            range: { from: "2026-12-01", to: "2026-12-02" },
            requests: [1, 2],
            truncated: false
        });
        const result = await run("lead_requests_list", {
            from: "2026-12-01",
            limit: 1
        });
        expect(call.mock.calls).toEqual([
            [
                "get",
                "/admin/lead-stats/requests",
                { query: { from: "2026-12-01", to: undefined } }
            ]
        ]);
        expect(JSON.parse(result.content[0].text)).toEqual({
            range: { from: "2026-12-01", to: "2026-12-02" },
            truncated: false,
            count: 2,
            offset: 0,
            limit: 1,
            requests: [1]
        });
    });

    const judged = { ...p1, kind: "spec", url: PDF, decision: "match" };
    const issue = {
        external_key: "k1",
        product_id: "prod_1",
        kind: "text",
        field: "subtitle",
        severity: "low",
        origin: "audit",
        current_text: "teh"
    };
    const layout = { images: [PHOTO], disabled: [], updated_at: "2026-12-01" };
    const added = { url: PDF, type: "fds", language: "pt" };

    it.each([
        [
            "content_review_decide",
            { ...p1, decision: "review", flagged_fields: ["title"] },
            `${REVIEW}/decisions`,
            { ...p1, decision: "review", flagged_fields: ["title"] }
        ],
        [
            "content_issues_import",
            { issues: [issue] },
            `${REVIEW}/issues/import`,
            { issues: [issue] }
        ],
        [
            "content_issue_decide",
            { issue_id: "iss_1", decision: "approve", text: "the" },
            `${REVIEW}/issues/iss_1/decision`,
            { decision: "approve", text: "the" }
        ],
        [
            "document_review_decide",
            judged,
            `${REVIEW}/documents/decisions`,
            judged
        ],
        [
            "document_review_reanalyze",
            { ...p1, kind: "sds" },
            `${REVIEW}/documents/audit`,
            { ...p1, kind: "sds" }
        ],
        [
            "product_document_add",
            { ...p1, ...added },
            `${DOCUMENTS}/prod_1`,
            { action: "add", ...added }
        ],
        [
            "product_document_add",
            { ...p1, ...added, replace: true },
            `${DOCUMENTS}/prod_1`,
            { action: "add", ...added, replace: true }
        ],
        [
            "product_document_upload_link",
            { ...p1, type: "catalogo", language: "es", replace: true },
            `${DOCUMENTS}/prod_1/upload-link`,
            { type: "catalogo", language: "es", replace: true }
        ],
        [
            "product_document_update",
            { ...p1, id: "legacy:spec", label: "" },
            `${DOCUMENTS}/prod_1`,
            { action: "update", id: "legacy:spec", label: "" }
        ],
        [
            "product_document_remove",
            { ...p1, id: "doc_1" },
            `${DOCUMENTS}/prod_1`,
            { action: "remove", id: "doc_1" }
        ],
        [
            "product_image_flag",
            { ...p1, url: PHOTO, action: "flag", comment: "blurry" },
            `${IMAGES}/prod_1/flag`,
            { url: PHOTO, action: "flag", comment: "blurry" }
        ],
        [
            "product_image_flag",
            { ...p1, url: PHOTO, action: "resolve", comment: "done" },
            `${IMAGES}/prod_1/flag`,
            { url: PHOTO, action: "resolve" }
        ],
        [
            "product_image_generate",
            { ...p1, source_url: PHOTO },
            `${IMAGES}/prod_1/generate`,
            { source_url: PHOTO }
        ],
        [
            "product_image_upload",
            { ...p1, source_url: PHOTO },
            `${IMAGES}/prod_1/upload`,
            { source_url: PHOTO }
        ],
        [
            "product_images_update",
            { ...p1, ...layout },
            `${IMAGES}/prod_1`,
            layout
        ],
        [
            "product_images_delete",
            { ...p1, urls: [PHOTO], updated_at: "2026-12-01" },
            `${IMAGES}/prod_1/delete`,
            { urls: [PHOTO], updated_at: "2026-12-01" }
        ],
        [
            "product_image_settings_set",
            { prompt: null },
            "/admin/product-image-settings",
            { prompt: null }
        ],
        [
            "portal_viewer_grants_revoke",
            { grant_id: "pvg_1" },
            `${GRANTS}/revoke`,
            { id: "pvg_1" }
        ],
        [
            "portal_viewer_grants_revoke",
            { all: true },
            `${GRANTS}/revoke`,
            { all: true }
        ]
    ])("%s sends %j", async (name, input, path, body) => {
        expect(parse(name, input).success).toBe(true);
        await run(name, input);
        expect(call.mock.calls).toEqual([["post", path, { body }]]);
    });

    it("undoes an issue decision without a body", async () => {
        await run("content_issue_undo", { issue_id: "iss_1" });
        expect(call.mock.calls).toEqual([
            ["post", `${REVIEW}/issues/iss_1/undo`]
        ]);
    });

    it.each([
        ["content_review_clear", p1, `${REVIEW}/decisions/prod_1`],
        [
            "document_review_clear",
            { ...p1, kind: "sds" },
            `${REVIEW}/documents/decisions/prod_1/sds`
        ],
        [
            "content_issue_delete",
            { issue_id: "iss_1" },
            `${REVIEW}/issues/iss_1`
        ]
    ])("%s deletes its record", async (name, input, path) => {
        await run(name, input);
        expect(call.mock.calls).toEqual([["delete", path]]);
    });

    it.each([
        ["product_image_flag", { ...p1, url: PHOTO, action: "flag" }],
        [
            "product_image_flag",
            { ...p1, url: PHOTO, action: "flag", comment: " " }
        ],
        ["portal_viewer_grants_revoke", {}],
        ["portal_viewer_grants_revoke", { grant_id: "pvg_1", all: true }]
    ])("%s refuses %j before calling the store", async (name, input) => {
        expect(await run(name, input)).toMatchObject({ isError: true });
        expect(call).not.toHaveBeenCalled();
    });

    it.each([
        ["content_review_product", { product_id: "../orders" }],
        ["content_issue_delete", { issue_id: "a/b" }],
        ["product_images_update", { ...p1, images: [], updated_at: "x" }],
        ["product_images_update", { ...p1, images: [], disabled: [] }],
        ["product_images_delete", { ...p1, urls: [PHOTO] }],
        ["product_image_upload", { ...p1, source_url: "file:///etc/passwd" }],
        ["product_document_add", { ...p1, ...added, url: "javascript:x" }],
        [
            "product_document_add",
            { ...p1, ...added, url: "http://files.example/a.pdf" }
        ],
        [
            "product_document_upload_link",
            { ...p1, type: "manual", language: "pt" }
        ],
        ["portal_viewer_grants_revoke", { grant_id: "other_1" }]
    ])("%s rejects %j", (name, input) => {
        expect(parse(name, input).success).toBe(false);
    });
});
