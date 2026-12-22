import type { RequestHandler } from "express";
import {
    getOAuthProtectedResourceMetadataUrl,
    mcpAuthRouter
} from "@modelcontextprotocol/sdk/server/auth/router.js";
import { loginRoutes } from "./login-routes";
import { MedusaAuth } from "./medusa-auth";
import { MedusaOAuthProvider } from "./provider";
import type { RequestUser } from "./request-user";
import { Sealer } from "./sealer";

/** Callbacks of Claude on the web, desktop and mobile. */
const CLAUDE_CALLBACKS = [
    "https://claude.ai/api/mcp/auth_callback",
    "https://claude.com/api/mcp/auth_callback"
];

export interface SignInConfig {
    /** Public origin of this server, such as https://mcp.example.com. */
    publicUrl: string;
    secret: string;
    medusaUrl: string;
    allowedRedirects?: string[];
}

export interface SignIn {
    /** Where clients learn how to sign in; goes in WWW-Authenticate. */
    metadataUrl: string;
    oauthRouter: RequestHandler;
    loginRouter: RequestHandler;
    /** The person behind an access token; undefined if it is not valid. */
    authenticate(token: string): Promise<RequestUser | undefined>;
}

/**
 * Sign-in is on when MCP_OAUTH_SECRET is set. Railway provides the public
 * domain; set MCP_PUBLIC_URL elsewhere or behind a custom domain.
 */
export function signInConfigFromEnv(
    env: NodeJS.ProcessEnv = process.env
): SignInConfig | undefined {
    const secret = env.MCP_OAUTH_SECRET;
    if (!secret) return undefined;
    const publicUrl =
        env.MCP_PUBLIC_URL ??
        (env.RAILWAY_PUBLIC_DOMAIN && `https://${env.RAILWAY_PUBLIC_DOMAIN}`);
    if (!publicUrl) {
        throw new Error("MCP_OAUTH_SECRET is set, but MCP_PUBLIC_URL is not");
    }
    return {
        publicUrl,
        secret,
        medusaUrl: env.MEDUSA_BACKEND_URL ?? "http://localhost:9000",
        allowedRedirects: env.MCP_ALLOWED_REDIRECTS?.split(",")
            .map((uri) => uri.trim())
            .filter(Boolean)
    };
}

export function createSignIn(config: SignInConfig, mcpPath: string): SignIn {
    const issuerUrl = new URL(config.publicUrl);
    const resource = new URL(mcpPath, issuerUrl);
    const sealer = new Sealer(config.secret, resource.href);
    const medusa = new MedusaAuth(config.medusaUrl);
    const provider = new MedusaOAuthProvider({
        sealer,
        medusa,
        resource,
        allowedRedirects: [
            ...CLAUDE_CALLBACKS,
            ...(config.allowedRedirects ?? [])
        ]
    });
    return {
        metadataUrl: getOAuthProtectedResourceMetadataUrl(resource),
        oauthRouter: mcpAuthRouter({
            provider,
            issuerUrl,
            resourceServerUrl: resource,
            resourceName: "Medusa store",
            clientRegistrationOptions: { clientIdGeneration: false }
        }),
        loginRouter: loginRoutes({ sealer, medusa, provider }),
        authenticate: async (token) => {
            try {
                const { extra } = await provider.verifyAccessToken(token);
                return { medusaToken: String(extra?.medusaToken) };
            } catch {
                return undefined;
            }
        }
    };
}
