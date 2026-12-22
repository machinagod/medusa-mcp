import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import adminJson from "../src/oas/admin.oas.json";
import MedusaAdminService from "../src/services/medusa-admin";
import MedusaStoreService from "../src/services/medusa-store";
import type { McpTool } from "../src/tools/types";
import { isAdminPathAllowed } from "../src/utils/admin-allowlist";
import {
    defineOpenApiTools,
    type OasDocument,
    type ToolRequest
} from "../src/utils/openapi-tools";

describe("defineOpenApiTools", () => {
    let send: ReturnType<
        typeof vi.fn<(request: ToolRequest) => Promise<unknown>>
    >;

    beforeEach(() => {
        send = vi.fn(async () => ({ ok: true }));
    });

    const define = (document: OasDocument) =>
        defineOpenApiTools(document, {
            toolName: (id) => id,
            describe: (text) => text,
            send
        });

    const param = (name: string, where: string, schema: object = {}) => ({
        name,
        in: where,
        required: where === "path",
        schema: { type: "string", ...schema }
    });

    const document: OasDocument = {
        paths: {
            "/things/{id}/parts/{part}": {
                get: {
                    operationId: "GetPart",
                    parameters: [
                        param("id", "path"),
                        param("part", "path"),
                        param("fields", "query"),
                        param("ids", "query", {
                            type: "array",
                            items: { type: "string" }
                        }),
                        param("created_at", "query", {
                            type: "object",
                            properties: { $gte: { type: "string" } }
                        }),
                        param("status", "query", {
                            type: undefined,
                            oneOf: [
                                { type: "string" },
                                { type: "array", items: { type: "string" } }
                            ]
                        }),
                        param("$and", "query"),
                        param("x-key", "header")
                    ]
                },
                post: {
                    operationId: "PostPart",
                    parameters: [
                        param("id", "path"),
                        param("part", "path"),
                        param("fields", "query"),
                        param("status", "query")
                    ],
                    requestBody: {
                        content: {
                            "application/json": {
                                schema: { $ref: "#/components/schemas/Update" }
                            }
                        }
                    }
                },
                delete: {
                    operationId: "DeletePart",
                    parameters: [param("id", "path"), param("part", "path")]
                }
            },
            "/free": {
                post: {
                    operationId: "PostFree",
                    requestBody: {
                        content: {
                            "application/json": { schema: { type: "object" } }
                        }
                    }
                }
            },
            "/action": { post: { operationId: "PostAction" } }
        },
        components: {
            schemas: {
                Update: {
                    allOf: [
                        {
                            type: "object",
                            required: ["title"],
                            properties: {
                                title: { type: "string" },
                                status: { enum: ["draft", "published"] },
                                count: { type: "integer" },
                                options: {
                                    type: "array",
                                    items: {
                                        type: "object",
                                        required: ["name"],
                                        properties: {
                                            name: { type: "string" }
                                        }
                                    }
                                }
                            }
                        },
                        {
                            oneOf: [
                                { properties: { flat: { type: "boolean" } } },
                                { properties: { rate: {} } }
                            ]
                        }
                    ]
                }
            }
        }
    };

    const tool = (name: string): McpTool => {
        const found = define(document).find((t) => t.name === name);
        if (!found) throw new Error(`No tool ${name}`);
        return found;
    };
    const ids = { id: "a", part: "b" };

    it("makes a tool per operation and says what each does", () => {
        expect(
            define(document).map((t) => [
                t.name,
                t.annotations?.readOnlyHint,
                t.annotations?.destructiveHint
            ])
        ).toEqual([
            ["GetPart", true, false],
            ["PostPart", false, true],
            ["DeletePart", false, true],
            ["PostFree", false, true],
            ["PostAction", false, true]
        ]);
    });

    it("fills the path and sends filters as a plain object", async () => {
        await tool("GetPart").handler({
            ...ids,
            fields: "id",
            ids: ["x", "y"],
            created_at: { $gte: "2026-01-01" }
        });
        expect(send).toHaveBeenCalledWith({
            method: "get",
            path: "/things/a/parts/b",
            query: {
                fields: "id",
                ids: ["x", "y"],
                created_at: { $gte: "2026-01-01" }
            }
        });
    });

    it.each(["draft", ["draft"]])(
        "sends %j as a list when a filter takes one",
        async (status) => {
            await tool("GetPart").handler({ ...ids, status });
            expect(send.mock.calls[0][0].query).toEqual({ status: ["draft"] });
        }
    );

    it("hides headers and names the API does not allow", () => {
        expect(Object.keys(tool("GetPart").inputSchema).sort()).toEqual(
            ["created_at", "fields", "id", "ids", "part", "status"].sort()
        );
    });

    it("keeps an id from reaching another route", async () => {
        await tool("GetPart").handler({ id: "../../x?y#z", part: "b" });
        expect(send.mock.calls[0][0].path).toBe(
            "/things/..%2F..%2Fx%3Fy%23z/parts/b"
        );
    });

    it("sends body fields, with repeated ones only in the body", async () => {
        const body = {
            title: "t",
            status: "draft",
            options: [{ name: "Size", extra: 1 }],
            flat: true,
            rate: 5
        };
        await tool("PostPart").handler({ ...ids, ...body, fields: "id" });
        expect(send).toHaveBeenCalledWith({
            method: "post",
            path: "/things/a/parts/b",
            query: { fields: "id" },
            body
        });
    });

    it.each([
        ["a missing id", { part: "b", title: "t" }],
        ["an empty id", { ...ids, id: "", title: "t" }],
        ["a dot segment", { ...ids, id: "..", title: "t" }],
        ["a missing required field", ids],
        ["a value outside the enum", { ...ids, title: "t", status: "x" }],
        ["a wrong type", { ...ids, title: "t", count: "3" }],
        ["a bad nested item", { ...ids, title: "t", options: [{}] }]
    ])("rejects %s without calling Medusa", async (_name, input) => {
        const result = await tool("PostPart").handler(input);
        expect(result).toMatchObject({ isError: true });
        expect(send).not.toHaveBeenCalled();
    });

    it("sends no body to actions, and a free-form one as given", async () => {
        await tool("PostAction").handler({});
        await tool("PostFree").handler({ body: { a: 1 } });
        await tool("PostFree").handler({});
        expect(send.mock.calls.map(([request]) => request)).toEqual([
            { method: "post", path: "/action" },
            { method: "post", path: "/free", body: { a: 1 } },
            { method: "post", path: "/free", body: {} }
        ]);
    });

    it("fails loudly on a broken document", () => {
        expect(() => define({ paths: { "/x": { get: {} } } })).toThrow(
            "No operationId for get /x"
        );
        const schema = { $ref: "#/components/schemas/Gone" };
        const content = { "application/json": { schema } };
        const post = { operationId: "P", requestBody: { content } };
        expect(() => define({ paths: { "/x": { post } } })).toThrow(
            "Unknown schema"
        );
    });
});

describe("tools from Medusa's specs", () => {
    let admin: McpTool[];
    let all: McpTool[];

    // Read-only here, and slow to build.
    beforeAll(() => {
        admin = new MedusaAdminService().defineTools();
        all = [...new MedusaStoreService().defineTools(), ...admin];
    });

    it("covers every allowed admin operation once", () => {
        const operations = Object.entries(adminJson.paths)
            .filter(([path]) => isAdminPathAllowed(path))
            .flatMap(([, item]) => Object.keys(item));
        expect(admin).toHaveLength(operations.length);
        expect(new Set(all.map((t) => t.name)).size).toBe(all.length);
    });

    it("has names and nested keys that the Claude API accepts", () => {
        const legal = /^[a-zA-Z0-9_.-]{1,64}$/;
        const keysOf = (schema: any): string[] =>
            schema && typeof schema === "object"
                ? [
                      ...Object.keys(schema.properties ?? {}),
                      ...Object.values(schema).flatMap(keysOf)
                  ]
                : [];
        const names = all.flatMap(({ name, inputSchema }) => [
            `mcp__medusa-store__${name}`,
            ...keysOf(z.toJSONSchema(z.object(inputSchema as any)))
        ]);
        expect(names.filter((name) => !legal.test(name))).toEqual([]);
    });

    it("stays small enough to send to a model", () => {
        const size = JSON.stringify(
            admin.map(({ name, description, inputSchema }) => [
                name,
                description,
                z.toJSONSchema(z.object(inputSchema as any))
            ])
        ).length;
        // About 166 kB for 185 tools; this only catches accidental growth.
        expect(size).toBeLessThan(180_000);
    });
});

describe("MedusaStoreService", () => {
    it("sends the publishable key in the header Medusa reads", async () => {
        const fetch = vi.fn(
            async (_url: URL, _init: RequestInit) => new Response("{}")
        );
        vi.stubGlobal("fetch", fetch);
        const tools = new MedusaStoreService(
            "http://localhost:9000",
            "pk_test"
        ).defineTools();
        await tools
            .find((t) => t.name === "GetProductsId")
            ?.handler({ id: "prod_1", region_id: "reg_1" });
        vi.unstubAllGlobals();

        const [url, init] = fetch.mock.calls[0];
        expect(String(url)).toBe(
            "http://localhost:9000/store/products/prod_1?region_id=reg_1"
        );
        const headers = new Headers(init.headers);
        expect(headers.get("x-publishable-api-key")).toBe("pk_test");
        expect(headers.get("authorization")).toBeNull();
    });
});
