import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MedusaAdminService from "../src/services/medusa-admin";
import { buildTools, makeServer } from "../src/server";
import type { McpTool } from "../src/tools/types";

const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" }
    });

interface Seen {
    method: string;
    url: URL;
    auth: string | null;
    body: string;
}

/** Stubbed Medusa: issues token-1, token-2… and accepts only `valid`. */
describe("Medusa admin access", () => {
    let requests: Seen[];
    let logins: number;
    let valid: string;
    let loginResponse: () => Response;

    beforeEach(() => {
        requests = [];
        logins = 0;
        valid = "token-1";
        loginResponse = () => json(200, { token: `token-${++logins}` });
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        vi.stubGlobal(
            "fetch",
            vi.fn(async (input: string | URL, init: RequestInit = {}) => {
                const url = new URL(input);
                if (url.pathname === "/auth/user/emailpass") {
                    return loginResponse();
                }
                const auth = new Headers(init.headers).get("authorization");
                requests.push({
                    method: String(init.method).toLowerCase(),
                    url,
                    auth,
                    body: String(init.body ?? "")
                });
                return auth === `Bearer ${valid}`
                    ? json(200, { ok: true })
                    : json(401, { message: "Unauthorized" });
            })
        );
    });

    afterEach(() => {
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    const spec = (method: string, parameters?: unknown) => ({
        paths: {
            "/admin/products": {
                [method]: {
                    operationId: `${method}Products`,
                    description: "d",
                    parameters
                }
            }
        }
    });
    const param = (name: string, type: string, where = "query") => ({
        name,
        in: where,
        schema: { type }
    });

    describe("requests", () => {
        let admin: MedusaAdminService;
        beforeEach(async () => {
            admin = new MedusaAdminService();
            await admin.init();
        });

        it("replays a write with its body after the token expires", async () => {
            valid = "token-2";
            await expect(
                admin.request("post", "/admin/x", { body: { a: 1 } })
            ).resolves.toEqual({ ok: true });
            expect(requests.map((r) => r.auth)).toEqual([
                "Bearer token-1",
                "Bearer token-2"
            ]);
            expect(requests[0].body).toContain("a");
            expect(requests[1].body).toBe(requests[0].body);
        });

        it("drops undefined query values", async () => {
            await admin.request("get", "/admin/x", {
                query: { q: "shoe", limit: undefined }
            });
            expect(requests[0].url.search).toBe("?q=shoe");
        });

        it("renews the token for generated tools too", async () => {
            valid = "token-2";
            const [tool] = admin.defineTools(
                spec("get", [param("q", "string")])
            );
            const result = await tool.handler({ q: "shoe" });
            expect(result.isError).toBeUndefined();
            expect(requests).toHaveLength(2);
        });

        it.each(["post", "delete"])(
            "sends only body parameters for %s tools",
            async (method) => {
                const [tool] = admin.defineTools(
                    spec(method, [
                        param("title", "string", "body"),
                        param("fields", "string")
                    ])
                );
                await tool.handler({ title: "t", fields: "id" });
                expect(requests[0].method).toBe(method);
                expect(requests[0].body).toContain("title");
                expect(requests[0].body).not.toContain("fields");
            }
        );
    });

    describe("tool definitions", () => {
        it.each(["get", "post", "delete"])(
            "accepts a missing or single parameter for %s",
            (method) => {
                const admin = new MedusaAdminService();
                const [none] = admin.defineTools(spec(method));
                expect(none.inputSchema).toEqual({});
                const [one] = admin.defineTools(
                    spec(method, param("q", "string"))
                );
                expect(Object.keys(one.inputSchema)).toEqual(["q"]);
            }
        );

        it("maps parameter types and leaves out headers", () => {
            const [tool] = new MedusaAdminService().defineTools(
                spec("get", [
                    param("n", "number"),
                    param("b", "boolean"),
                    param("a", "array"),
                    param("o", "object"),
                    param("u", "unknown"),
                    param("h", "string", "header")
                ])
            );
            const accepts = (key: string, value: unknown) =>
                tool.inputSchema[key].safeParse(value).success;
            expect(Object.keys(tool.inputSchema)).toEqual([
                "n",
                "b",
                "a",
                "o",
                "u"
            ]);
            expect(accepts("n", 1)).toBe(true);
            expect(accepts("n", "1")).toBe(false);
            expect(accepts("b", true)).toBe(true);
            expect(accepts("a", ["x"])).toBe(true);
            expect(accepts("o", {})).toBe(true);
            expect(accepts("u", "x")).toBe(true);
        });

        it("rejects an operation without a name", () => {
            expect(() =>
                new MedusaAdminService().defineTools({
                    paths: { "/admin/products": {} }
                })
            ).toThrow("No name found for path: /admin/products");
        });
    });

    describe("buildTools", () => {
        const names = (tools: McpTool[]) => tools.map((t) => t.name).sort();

        it("keeps admin tools when login fails, and they recover", async () => {
            const healthy = await buildTools();
            const works = loginResponse;
            loginResponse = () => json(401, { message: "Invalid login" });
            const degraded = await buildTools();
            expect(names(degraded)).toEqual(names(healthy));
            expect(console.error).toHaveBeenCalledWith(
                expect.stringContaining("admin login FAILED"),
                expect.anything()
            );

            const tool = degraded.find((t) => t.name === "AdminGetProducts");
            expect(await tool?.handler({})).toMatchObject({
                isError: true,
                content: [{ text: "Error: Invalid login" }]
            });
            loginResponse = works;
            valid = "token-2";
            expect(await tool?.handler({})).not.toHaveProperty("isError");
        });

        it("rejects a login that returns a redirect, not a token", async () => {
            loginResponse = () => json(200, { location: "https://idp.test" });
            await expect(new MedusaAdminService().init()).rejects.toThrow(
                "did not return a token"
            );
        });

        it("registers every tool on a server", async () => {
            const tools = await buildTools();
            expect(() => makeServer(tools)).not.toThrow();
        });
    });
});
