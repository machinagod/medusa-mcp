import type { Server } from "node:http";
import { createHash } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
    UnauthorizedError,
    type OAuthClientProvider
} from "@modelcontextprotocol/sdk/client/auth.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
    afterEach,
    beforeAll,
    beforeEach,
    describe,
    expect,
    it,
    vi
} from "vitest";
import { signInConfigFromEnv } from "../src/auth";
import { Sealer } from "../src/auth/sealer";
import { startHttp, type HttpOptions } from "../src/http";
import type { McpTool } from "../src/tools/types";
import { buildTools } from "../src/server";
import { FakeMedusa, MEDUSA_URL } from "./support/fake-medusa";

const SECRET = "test-secret-test-secret-test-secret";
const CALLBACK = "http://localhost:5555/callback";
const VERIFIER = "v".repeat(64);
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");

const form = (fields: Record<string, string>): RequestInit => ({
    method: "POST",
    body: new URLSearchParams(fields),
    redirect: "manual"
});

describe("Medusa sign-in", () => {
    let medusa: FakeMedusa;
    let server: Server | undefined;
    let tools: McpTool[];
    let base: string;

    const close = async () => {
        server?.closeAllConnections();
        await new Promise((resolve) => server?.close(resolve) ?? resolve(0));
    };

    /** (Re)start the server on the reserved address. */
    const listen = async (options: HttpOptions = {}) => {
        await close();
        server = await startHttp(tools, {
            port: Number(new URL(base).port),
            token: "shared-token",
            signIn: {
                publicUrl: base,
                secret: SECRET,
                medusaUrl: MEDUSA_URL
            },
            ...options
        });
    };

    // Stateless apart from the service login, and slow to build.
    beforeAll(async () => {
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        new FakeMedusa().install();
        tools = await buildTools();
        vi.unstubAllGlobals();
    });

    beforeEach(async () => {
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        medusa = new FakeMedusa();
        medusa.install();
        // The public URL holds the port, so reserve one before configuring.
        const probe = await startHttp([], { port: 0, token: "x" });
        const { port } = probe.address() as { port: number };
        await new Promise((resolve) => probe.close(resolve));
        base = `http://localhost:${port}`;
        server = undefined;
        await listen();
    });

    afterEach(async () => {
        vi.useRealTimers();
        await close();
        vi.unstubAllGlobals();
        vi.restoreAllMocks();
    });

    const register = (redirectUri = CALLBACK, extra = {}) =>
        fetch(`${base}/register`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
                redirect_uris: [redirectUri],
                client_name: "Test app",
                ...extra
            })
        });

    const registerId = async (): Promise<string> =>
        (await (await register()).json()).client_id;

    const authorize = (clientId: string, extra = {}) =>
        fetch(
            `${base}/authorize?${new URLSearchParams({
                client_id: clientId,
                redirect_uri: CALLBACK,
                response_type: "code",
                code_challenge: CHALLENGE,
                code_challenge_method: "S256",
                state: "st",
                ...extra
            })}`,
            { redirect: "manual" }
        );

    const transactionIn = (html: string): string =>
        /name="transaction" value="([^"]+)"/.exec(html)?.[1] ?? "";

    const submitPassword = async (
        clientId: string,
        email: string,
        password: string
    ) => {
        const html = await (await authorize(clientId)).text();
        return fetch(
            `${base}/login/password`,
            form({ transaction: transactionIn(html), email, password })
        );
    };

    const codeFrom = (res: Response): string =>
        new URL(res.headers.get("location") ?? "").searchParams.get("code") ??
        "";

    const exchange = (clientId: string, code: string, extra = {}) =>
        fetch(
            `${base}/token`,
            form({
                grant_type: "authorization_code",
                client_id: clientId,
                code,
                code_verifier: VERIFIER,
                redirect_uri: CALLBACK,
                ...extra
            })
        );

    const refresh = (clientId: string, refreshToken: string, extra = {}) =>
        fetch(
            `${base}/token`,
            form({
                grant_type: "refresh_token",
                client_id: clientId,
                refresh_token: refreshToken,
                ...extra
            })
        );

    const signIn = async (email: string, password: string) => {
        const clientId = await registerId();
        const res = await submitPassword(clientId, email, password);
        const tokens = await (await exchange(clientId, codeFrom(res))).json();
        return { clientId, tokens };
    };

    const callTool = async (accessToken: string) => {
        const res = await fetch(`${base}/mcp`, {
            method: "POST",
            headers: {
                "Authorization": `Bearer ${accessToken}`,
                "Content-Type": "application/json",
                "Accept": "application/json, text/event-stream"
            },
            body: JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                method: "tools/call",
                params: { name: "AdminGetProducts", arguments: {} }
            })
        });
        return { status: res.status, text: await res.text() };
    };

    it("signs a real MCP client in and acts as that person", async () => {
        const saved: Record<string, any> = {};
        const oauth: OAuthClientProvider = {
            redirectUrl: CALLBACK,
            clientMetadata: {
                redirect_uris: [CALLBACK],
                client_name: "Real client"
            },
            clientInformation: () => saved.client,
            saveClientInformation: (client) => void (saved.client = client),
            tokens: () => saved.tokens,
            saveTokens: (tokens) => void (saved.tokens = tokens),
            redirectToAuthorization: (url) => void (saved.url = url),
            saveCodeVerifier: (verifier) => void (saved.verifier = verifier),
            codeVerifier: () => saved.verifier
        };
        const connect = () =>
            new StreamableHTTPClientTransport(new URL(`${base}/mcp`), {
                authProvider: oauth
            });
        const info = { name: "test", version: "1" };

        const first = connect();
        await expect(new Client(info).connect(first)).rejects.toThrow(
            UnauthorizedError
        );
        const html = await (await fetch(saved.url)).text();
        expect(html).toContain("Real client");
        const res = await fetch(
            `${base}/login/password`,
            form({
                transaction: transactionIn(html),
                email: "ana@shop.test",
                password: "pw-ana"
            })
        );
        await first.finishAuth(codeFrom(res));

        const client = new Client(info);
        await client.connect(connect());
        await client.callTool({ name: "AdminGetProducts", arguments: {} });
        await client.close();
        expect(medusa.adminCalls).toEqual(["user_ana"]);
    });

    it("keeps concurrent people and the shared token apart", async () => {
        const ana = await signIn("ana@shop.test", "pw-ana");
        const rui = await signIn("rui@shop.test", "pw-rui");
        const callers = [
            [ana.tokens.access_token, "user_ana"],
            [rui.tokens.access_token, "user_rui"],
            ["shared-token", "service"]
        ];
        const calls = [...callers, ...callers, ...callers];
        const results = await Promise.all(calls.map(([t]) => callTool(t)));
        results.forEach(({ text }, i) => expect(text).toContain(calls[i][1]));
    });

    it("never falls back to the service account", async () => {
        const { tokens } = await signIn("ana@shop.test", "pw-ana");
        medusa.rejectAdminCalls = true;
        const { text } = await callTool(tokens.access_token);
        expect(text).toContain("sign in again");
        expect(medusa.adminCalls).toEqual([]);
    });

    it("points unauthenticated clients at the sign-in metadata", async () => {
        const res = await fetch(`${base}/mcp`, { method: "POST" });
        expect(res.status).toBe(401);
        const url = /resource_metadata="([^"]+)"/.exec(
            res.headers.get("www-authenticate") ?? ""
        )?.[1];
        const metadata = await (await fetch(url ?? "")).json();
        expect(metadata.resource).toBe(`${base}/mcp`);
    });

    describe("client registration", () => {
        it("accepts Claude and issues no client secret", async () => {
            const res = await register(
                "https://claude.ai/api/mcp/auth_callback",
                { token_endpoint_auth_method: "client_secret_post" }
            );
            expect(res.status).toBe(201);
            const client = await res.json();
            expect(client.token_endpoint_auth_method).toBe("none");
            expect(client).not.toHaveProperty("client_secret");
        });

        it.each([
            "https://evil.test/callback",
            "https://claude.ai.evil.test/api/mcp/auth_callback",
            "https://localhost/callback",
            "http://user@evil.test/",
            "javascript:alert(1)"
        ])("refuses to send sign-ins to %s", async (uri) => {
            expect((await register(uri)).status).toBe(400);
        });

        it("rejects a made-up client", async () => {
            expect((await authorize("made-up")).status).toBe(400);
        });
    });

    describe("sign-in page", () => {
        it("escapes the client name and forbids framing", async () => {
            const res = await register(CALLBACK, {
                client_name: `<script>"x"</script>`
            });
            const page = await authorize((await res.json()).client_id);
            const html = await page.text();
            expect(html).not.toContain("<script>");
            const csp = page.headers.get("content-security-policy");
            expect(csp).toContain("frame-ancestors 'none'");
            expect(csp).toContain("form-action 'self' http://localhost:5555");
        });

        it.each([
            ["ana@shop.test", "wrong", "Invalid email or password"],
            ["none@shop.test", "pw", "not a Medusa admin user"],
            ["new@shop.test", "pw", "Verify your account"]
        ])("explains why %s cannot sign in", async (email, pw, message) => {
            const res = await submitPassword(await registerId(), email, pw);
            expect(res.status).toBe(401);
            const html = await res.text();
            expect(html).toContain(message);
            expect(html).toContain(`value="${email}"`);
        });

        it("reports an outage without blaming the password", async () => {
            medusa.authStatus = 503;
            const res = await submitPassword(
                await registerId(),
                "ana@shop.test",
                "pw-ana"
            );
            expect(await res.text()).toContain("Could not reach Medusa");
        });

        const statusesOf = async (
            count: number,
            send: (attempt: number) => Promise<Response>
        ) => {
            const attempts = Array.from({ length: count }, (_, i) => send(i));
            return (await Promise.all(attempts)).map((res) => res.status);
        };

        it("limits attempts per address, ignoring forged ones", async () => {
            const statuses = await statusesOf(21, (i) =>
                fetch(`${base}/login/password`, {
                    ...form({ email: `user${i}@shop.test` }),
                    headers: { "X-Forwarded-For": `10.0.0.${i}` }
                })
            );
            expect(statuses.filter((s) => s === 429)).toHaveLength(1);
        });

        it("limits wrong passwords per account and address", async () => {
            const html = await (await authorize(await registerId())).text();
            const attempt = (password: string) =>
                fetch(
                    `${base}/login/password`,
                    form({
                        transaction: transactionIn(html),
                        email: "ana@shop.test",
                        password
                    })
                );
            // Neither a good sign-in nor a request without a page counts.
            expect((await attempt("pw-ana")).status).toBe(303);
            await fetch(
                `${base}/login/password`,
                form({ email: "ana@shop.test" })
            );
            const statuses = await statusesOf(10, () => attempt("wrong"));
            expect(new Set(statuses)).toEqual(new Set([401]));
            expect((await attempt("pw-ana")).status).toBe(429);
        });

        it("slows guessing from many addresses without a quick lockout", async () => {
            await listen({ trustProxy: true });
            const html = await (await authorize(await registerId())).text();
            const attempt = (i: number, password: string) =>
                fetch(`${base}/login/password`, {
                    ...form({
                        transaction: transactionIn(html),
                        email: "ana@shop.test",
                        password
                    }),
                    headers: { "X-Forwarded-For": `10.0.0.${i}` }
                });
            await statusesOf(99, (i) => attempt(i, "wrong"));
            expect((await attempt(200, "pw-ana")).status).toBe(303);
            await attempt(201, "wrong");
            expect((await attempt(202, "pw-ana")).status).toBe(429);
        });

        it("limits codes per challenge, however the form is encoded", async () => {
            const page = await submitPassword(
                await registerId(),
                "mfa@shop.test",
                "pw"
            );
            const transaction = transactionIn(await page.text());
            // The last base64url character has spare bits, so these variants
            // all decode to the same sealed value.
            const alphabet =
                "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
            const last = alphabet.indexOf(transaction.slice(-1));
            const statuses = await statusesOf(6, (i) =>
                fetch(
                    `${base}/login/mfa`,
                    form({
                        transaction:
                            transaction.slice(0, -1) + alphabet[last + i],
                        method: "totp",
                        code: "000000"
                    })
                )
            );
            expect(statuses.sort()).toEqual([401, 401, 401, 401, 401, 429]);
        });

        it("limits codes per account across new challenges", async () => {
            await listen({ trustProxy: true });
            const clientId = await registerId();
            let address = 0;
            const post = (path: string, fields: Record<string, string>) =>
                fetch(`${base}/login/${path}`, {
                    ...form(fields),
                    headers: { "X-Forwarded-For": `10.0.0.${++address}` }
                });
            const tryCode = async (code: string) => {
                medusa.challengeId = `chal_${address}`;
                const html = await (await authorize(clientId)).text();
                const page = await post("password", {
                    transaction: transactionIn(html),
                    email: address % 2 ? "mfa@shop.test" : " mfa@shop.test",
                    password: "pw"
                });
                const transaction = transactionIn(await page.text());
                return post("mfa", { transaction, method: "totp", code });
            };
            for (let i = 0; i < 10; i++) {
                expect((await tryCode("000000")).status).toBe(401);
            }
            expect((await tryCode("123456")).status).toBe(429);
        });

        it("asks for the second step, then signs in", async () => {
            const clientId = await registerId();
            const page = await submitPassword(clientId, "mfa@shop.test", "pw");
            const html = await page.text();
            expect(html).toContain("Authenticator app");
            const transaction = transactionIn(html);
            const verify = (code: string) =>
                fetch(
                    `${base}/login/mfa`,
                    form({ transaction, method: "totp", code })
                );

            expect(await (await verify("000000")).text()).toContain(
                "Invalid code"
            );
            const done = await verify(" 123456 ");
            expect(done.status).toBe(303);
            const res = await exchange(clientId, codeFrom(done));
            const { access_token } = await res.json();
            expect((await callTool(access_token)).text).toContain("user_mfa");
        });

        it("cannot skip the second step", async () => {
            const page = await submitPassword(
                await registerId(),
                "mfa@shop.test",
                "pw"
            );
            expect(page.headers.get("location")).toBeNull();
            const transaction = transactionIn(await page.text());
            for (const [path, value] of [
                ["password", transaction],
                ["mfa", "junk"]
            ]) {
                const res = await fetch(
                    `${base}/login/${path}`,
                    form({ transaction: value })
                );
                expect(res.status).toBe(400);
            }
        });

        it("refuses a sign-in meant for another server", async () => {
            const res = await authorize(await registerId(), {
                resource: "https://other.test/mcp"
            });
            expect(res.headers.get("location")).toContain("invalid_target");
        });
    });

    describe("tokens", () => {
        const newCode = async () => {
            const clientId = await registerId();
            const res = await submitPassword(
                clientId,
                "ana@shop.test",
                "pw-ana"
            );
            expect(res.headers.get("location")).toContain("state=st");
            return { clientId, code: codeFrom(res) };
        };

        it("accepts a code only once", async () => {
            const { clientId, code } = await newCode();
            expect((await exchange(clientId, code)).status).toBe(200);
            expect((await exchange(clientId, code)).status).toBe(400);
        });

        it.each([
            ["the wrong verifier", { code_verifier: "w".repeat(64) }],
            ["another callback", { redirect_uri: "http://localhost:1/x" }],
            ["another resource", { resource: "https://other.test/mcp" }]
        ])("rejects a code with %s", async (_name, extra) => {
            const { clientId, code } = await newCode();
            expect((await exchange(clientId, code, extra)).status).toBe(400);
        });

        it("rejects a code or refresh token from another client", async () => {
            const { code } = await newCode();
            const other = await register(CALLBACK, { client_name: "Other" });
            const { client_id } = await other.json();
            expect((await exchange(client_id, code)).status).toBe(400);
            const { tokens } = await signIn("ana@shop.test", "pw-ana");
            const res = await refresh(client_id, tokens.refresh_token);
            expect(res.status).toBe(400);
        });

        it("expires codes after a minute", async () => {
            const { clientId, code } = await newCode();
            vi.useFakeTimers({
                toFake: ["Date"],
                now: Date.now() + 61_000
            });
            expect((await exchange(clientId, code)).status).toBe(400);
        });

        it("refreshes, and does not accept one token as the other", async () => {
            const { clientId, tokens } = await signIn(
                "ana@shop.test",
                "pw-ana"
            );
            const res = await refresh(clientId, tokens.refresh_token);
            const renewed = await res.json();
            expect((await callTool(renewed.access_token)).text).toContain(
                "user_ana"
            );
            expect((await callTool(tokens.refresh_token)).status).toBe(401);
            expect((await refresh(clientId, tokens.access_token)).status).toBe(
                400
            );
        });

        it("revokes the sign-in when an old refresh token returns", async () => {
            const { clientId, tokens } = await signIn(
                "ana@shop.test",
                "pw-ana"
            );
            const old = tokens.refresh_token;
            const renewed = await (await refresh(clientId, old)).json();
            // A retry shortly after is not an attack.
            expect((await refresh(clientId, old)).status).toBe(200);

            vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 61_000 });
            expect((await refresh(clientId, old)).status).toBe(400);
            const latest = await refresh(clientId, renewed.refresh_token);
            expect(latest.status).toBe(400);
            expect((await callTool(renewed.access_token)).status).toBe(401);
        });

        it("notices a reused token even while Medusa is failing", async () => {
            const { clientId, tokens } = await signIn(
                "ana@shop.test",
                "pw-ana"
            );
            const old = tokens.refresh_token;
            const renewed = await (await refresh(clientId, old)).json();
            vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 61_000 });
            medusa.authStatus = 503;
            expect((await refresh(clientId, old)).status).toBe(400);
            medusa.authStatus = undefined;
            const latest = await refresh(clientId, renewed.refresh_token);
            expect(latest.status).toBe(400);
        });

        it("keeps parallel refreshes of one token signed in", async () => {
            const { clientId, tokens } = await signIn(
                "ana@shop.test",
                "pw-ana"
            );
            const responses = await Promise.all(
                [1, 2].map(() => refresh(clientId, tokens.refresh_token))
            );
            const pairs = await Promise.all(responses.map((r) => r.json()));
            vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 30_000 });
            for (const { refresh_token } of pairs) {
                expect((await refresh(clientId, refresh_token)).status).toBe(
                    200
                );
            }
        });

        it("ends the session on refusal but not on an outage", async () => {
            const { clientId, tokens } = await signIn(
                "ana@shop.test",
                "pw-ana"
            );
            medusa.authStatus = 503;
            const outage = await refresh(clientId, tokens.refresh_token);
            expect(outage.status).toBe(500);
            medusa.authStatus = 401;
            const refused = await refresh(clientId, tokens.refresh_token);
            expect(await refused.json()).toMatchObject({
                error: "invalid_grant"
            });
        });

        it("never outlives the Medusa token", async () => {
            medusa.tokenSeconds = 120;
            const { tokens } = await signIn("ana@shop.test", "pw-ana");
            expect(tokens.expires_in).toBeLessThanOrEqual(120);
        });

        it("asks for the password again after 30 days", async () => {
            medusa.tokenSeconds = 365 * 24 * 60 * 60;
            const { clientId, tokens } = await signIn(
                "ana@shop.test",
                "pw-ana"
            );
            const day = 24 * 60 * 60 * 1000;
            const start = Date.now();
            vi.useFakeTimers({ toFake: ["Date"], now: start + 29 * day });
            const res = await refresh(clientId, tokens.refresh_token);
            const { refresh_token } = await res.json();
            vi.setSystemTime(start + 31 * day);
            expect((await refresh(clientId, refresh_token)).status).toBe(400);
        });
    });
});

describe("Sealer", () => {
    it("requires a long secret", () => {
        expect(() => new Sealer("short", "i")).toThrow("at least 32");
    });
    it("opens nothing sealed with another secret", async () => {
        const sealed = await new Sealer(SECRET, "i").seal("access", {});
        const other = new Sealer(`${SECRET}!`, "i");
        expect(await other.open("access", sealed)).toBeUndefined();
    });
});

describe("signInConfigFromEnv", () => {
    it("is off without a secret", () => {
        expect(signInConfigFromEnv({})).toBeUndefined();
    });
    it("needs a public URL", () => {
        expect(() => signInConfigFromEnv({ MCP_OAUTH_SECRET: SECRET })).toThrow(
            "MCP_PUBLIC_URL"
        );
    });
    it("uses Railway's domain and the extra callbacks", () => {
        expect(
            signInConfigFromEnv({
                MCP_OAUTH_SECRET: SECRET,
                RAILWAY_PUBLIC_DOMAIN: "mcp.test",
                MCP_ALLOWED_REDIRECTS: "https://a.test/cb, "
            })
        ).toMatchObject({
            publicUrl: "https://mcp.test",
            medusaUrl: "http://localhost:9000",
            allowedRedirects: ["https://a.test/cb"]
        });
    });
});
