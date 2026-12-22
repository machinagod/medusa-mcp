import { createHash, timingSafeEqual } from "node:crypto";
import type { Server } from "node:http";
import express, { type ErrorRequestHandler, type Response } from "express";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { makeServer } from "./server";
import type { McpTool } from "./tools/types";
import { createSignIn, signInConfigFromEnv, type SignInConfig } from "./auth";
import { runAsUser, type RequestUser } from "./auth/request-user";

/**
 * Shared bearer token, for automation. It acts as the service account in
 * MEDUSA_USERNAME, so people should sign in instead (see ./auth).
 */
export function authorized(
    authHeader: string | undefined,
    token: string | undefined
): boolean {
    if (!token) return false;
    return timingSafeEqual(digest(authHeader ?? ""), digest(`Bearer ${token}`));
}

function digest(value: string): Buffer {
    return createHash("sha256").update(value).digest();
}

export interface HttpOptions {
    port?: number;
    path?: string;
    token?: string;
    signIn?: SignInConfig;
    /** Whether one reverse proxy sets X-Forwarded-For. */
    trustProxy?: boolean;
}

/** On behind Railway's edge; set MCP_TRUST_PROXY=true behind another proxy. */
export function trustProxyFromEnv(
    env: NodeJS.ProcessEnv = process.env
): boolean {
    return env.MCP_TRUST_PROXY !== undefined
        ? env.MCP_TRUST_PROXY === "true"
        : Boolean(env.RAILWAY_PUBLIC_DOMAIN);
}

type Caller =
    | { kind: "user"; user: RequestUser }
    | { kind: "service" }
    | { kind: "unauthorized" };

/**
 * Serve the MCP over Streamable HTTP. Stateless (a fresh server + transport per
 * POST, JSON responses) — simple and horizontally scalable for a tool server.
 * `GET <path>/health` is an unauthenticated liveness probe. The MCP endpoint is
 * POST-only and accepts a signed-in person's access token or the shared token.
 * It proxies Medusa **admin** operations, so with neither configured it is open
 * and only fit for local development.
 */
export async function startHttp(
    tools: McpTool[],
    opts: HttpOptions = {}
): Promise<Server> {
    const port = opts.port ?? Number(process.env.PORT ?? 3000);
    const path = opts.path ?? process.env.MCP_HTTP_PATH ?? "/mcp";
    const token = opts.token ?? process.env.MCP_AUTH_TOKEN;
    const signInConfig = opts.signIn ?? signInConfigFromEnv();
    const trustProxy = opts.trustProxy ?? trustProxyFromEnv();
    const signIn = signInConfig && createSignIn(signInConfig, path);
    if (!token && !signIn) {
        console.error(
            "[mcp] WARNING: neither MCP_OAUTH_SECRET nor MCP_AUTH_TOKEN is set — the HTTP endpoint is UNAUTHENTICATED"
        );
    }

    async function identify(header: string | undefined): Promise<Caller> {
        if (!token && !signIn) return { kind: "service" };
        if (authorized(header, token)) return { kind: "service" };
        const bearer = /^Bearer (.+)$/i.exec(header ?? "")?.[1];
        const user = bearer && (await signIn?.authenticate(bearer));
        return user ? { kind: "user", user } : { kind: "unauthorized" };
    }

    const app = express();
    app.disable("x-powered-by");
    // Rate limits need the client IP. Without a proxy in front, clients could
    // forge the header, so it only counts when one is known to be there.
    app.set("trust proxy", trustProxy ? 1 : false);

    app.get(`${path}/health`, (_req, res) => {
        res.json({ status: "ok" });
    });
    if (signIn) {
        app.use(signIn.oauthRouter);
        app.use("/login", signIn.loginRouter);
    }

    app.all(
        path,
        async (req, res, next) => {
            const caller = await identify(req.headers.authorization);
            if (caller.kind === "unauthorized") {
                res.set(
                    "WWW-Authenticate",
                    signIn
                        ? `Bearer error="invalid_token", resource_metadata="${signIn.metadataUrl}"`
                        : "Bearer"
                );
                res.status(401).json({ error: "unauthorized" });
                return;
            }
            if (req.method !== "POST") {
                res.status(405).json({
                    error: "method not allowed (stateless: POST only)"
                });
                return;
            }
            res.locals.caller = caller;
            next();
        },
        express.json({ limit: "4mb" }),
        async (req, res) => {
            const caller = res.locals.caller as Caller;
            const handle = () => handleMcp(tools, req, res);
            await (caller.kind === "user"
                ? runAsUser(caller.user, handle)
                : handle());
        }
    );

    app.use((_req, res) => {
        res.status(404).json({ error: "not found" });
    });
    app.use(onError);

    const httpServer = await new Promise<Server>((resolve, reject) => {
        const server = app.listen(port, (error?: Error) =>
            error ? reject(error) : resolve(server)
        );
    });
    console.error(
        `Medusa MCP HTTP server listening on :${port}${path} (sign-in ${signIn ? "on" : "off"})`
    );
    return httpServer;
}

async function handleMcp(
    tools: McpTool[],
    req: express.Request,
    res: Response
): Promise<void> {
    const server = makeServer(tools);
    const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined, // stateless
        enableJsonResponse: true
    });
    res.on("close", () => {
        void transport.close();
        void server.close();
    });
    await server.connect(transport);
    await transport.handleRequest(req, res, req.body);
}

const onError: ErrorRequestHandler = (error, _req, res, next) => {
    if (res.headersSent) return next(error);
    // Body parser errors carry the client's fault as a 4xx status.
    const status =
        error?.status >= 400 && error?.status < 500 ? error.status : 500;
    if (status === 500) console.error("[mcp] request error:", error);
    res.status(status).json({
        error: status === 500 ? "internal error" : "invalid request"
    });
};
