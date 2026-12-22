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
    body: unknown;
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
                    body: init.body ? JSON.parse(String(init.body)) : undefined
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
            // Encoded once, as an object.
            expect(requests.map((r) => r.body)).toEqual([{ a: 1 }, { a: 1 }]);
        });

        it("drops undefined query values", async () => {
            await admin.request("get", "/admin/x", {
                query: { q: "shoe", limit: undefined }
            });
            expect(requests[0].url.search).toBe("?q=shoe");
        });

        it("sends deletes", async () => {
            await admin.request("delete", "/admin/x/1");
            expect(requests).toMatchObject([
                { method: "delete", url: { pathname: "/admin/x/1" } }
            ]);
        });

        it("renews the token for generated tools too", async () => {
            valid = "token-2";
            const [tool] = admin.defineTools(
                spec("get", [param("q", "string")])
            );
            const result = await tool.handler({ q: "shoe" });
            expect(result.isError).toBeUndefined();
            expect(requests).toHaveLength(2);
            expect(requests[1].url.search).toBe("?q=shoe");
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

        it("offers shopper tools only with a publishable key", async () => {
            vi.stubEnv("PUBLISHABLE_KEY", undefined);
            expect(names(await buildTools())).not.toContain("GetProducts");
            vi.stubEnv("PUBLISHABLE_KEY", "pk_test");
            expect(names(await buildTools())).toContain("GetProducts");
            vi.unstubAllEnvs();
        });

        it("registers every tool on a server", async () => {
            const tools = await buildTools();
            expect(() => makeServer(tools)).not.toThrow();
        });
    });
});
