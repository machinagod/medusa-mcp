import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { Response } from "express";
import type { OAuthRegisteredClientsStore } from "@modelcontextprotocol/sdk/server/auth/clients.js";
import {
    InvalidClientMetadataError,
    InvalidGrantError,
    InvalidTargetError,
    InvalidTokenError
} from "@modelcontextprotocol/sdk/server/auth/errors.js";
import type {
    AuthorizationParams,
    OAuthServerProvider
} from "@modelcontextprotocol/sdk/server/auth/provider.js";
import type { AuthInfo } from "@modelcontextprotocol/sdk/server/auth/types.js";
import type {
    OAuthClientInformationFull,
    OAuthTokens
} from "@modelcontextprotocol/sdk/shared/auth.js";
import { sendLoginPage } from "./login-page";
import { MedusaAuth, MedusaAuthError, tokenExpiry } from "./medusa-auth";
import type { Sealer } from "./sealer";
import { SessionFamilies } from "./session-families";

const ACCESS_TOKEN_SECONDS = 60 * 60;
const SESSION_SECONDS = 30 * 24 * 60 * 60;
const LOGIN_SECONDS = 10 * 60;
const CODE_MILLISECONDS = 60 * 1000;

const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/** An authorization request, carried through the sign-in pages. */
export interface LoginRequest {
    clientName: string;
    clientHash: string;
    redirectUri: string;
    codeChallenge: string;
    state?: string;
}

interface Session {
    clientHash: string;
    medusaToken: string;
    /** When the person last typed their password, in epoch seconds. */
    signedInAt: number;
    /** Shared by every token that descends from one sign-in. */
    familyId: string;
    /** Identifies the refresh token within its family. */
    tokenId: string;
}

interface PendingCode extends Session {
    codeChallenge: string;
    redirectUri: string;
    expiresAtMs: number;
}

export interface ProviderOptions {
    sealer: Sealer;
    medusa: MedusaAuth;
    /** The MCP endpoint that the issued tokens are for. */
    resource: URL;
    /** Non-loopback callback URLs that may receive a sign-in. */
    allowedRedirects: readonly string[];
}

/**
 * OAuth authorization server that signs people in with their Medusa admin
 * account. Clients, access tokens and refresh tokens are sealed strings, so
 * they survive restarts without a database. Only authorization codes are kept
 * in memory: they must be single-use and live for a minute. That needs a single
 * replica.
 */
export class MedusaOAuthProvider implements OAuthServerProvider {
    private readonly codes = new Map<string, PendingCode>();
    private readonly families = new SessionFamilies();

    constructor(private readonly options: ProviderOptions) {}

    readonly clientsStore: OAuthRegisteredClientsStore = {
        getClient: async (clientId) => {
            const client = await this.options.sealer.open<{
                redirect_uris: string[];
                client_name?: string;
            }>("client", clientId);
            if (!client?.redirect_uris.every((uri) => this.mayRedirect(uri))) {
                return undefined;
            }
            return {
                client_id: clientId,
                client_name: client.client_name,
                redirect_uris: client.redirect_uris,
                token_endpoint_auth_method: "none"
            };
        },
        registerClient: async (client) => {
            const { redirect_uris, client_name } = client;
            // Anyone can register, so an open redirect list would let a
            // look-alike client collect sign-ins.
            if (
                !redirect_uris.length ||
                !redirect_uris.every((uri) => this.mayRedirect(uri))
            ) {
                throw new InvalidClientMetadataError(
                    "redirect_uris must be loopback or allowed by this server"
                );
            }
            return {
                ...client,
                client_id: await this.options.sealer.seal("client", {
                    redirect_uris,
                    client_name: client_name?.slice(0, 80)
                }),
                client_id_issued_at: now(),
                // Clients are public: PKCE protects the code exchange.
                client_secret: undefined,
                client_secret_expires_at: undefined,
                token_endpoint_auth_method: "none"
            };
        }
    };

    async authorize(
        client: OAuthClientInformationFull,
        params: AuthorizationParams,
        res: Response
    ): Promise<void> {
        this.checkResource(params.resource);
        const request: LoginRequest = {
            clientName: client.client_name ?? "An MCP client",
            clientHash: hash(client.client_id),
            redirectUri: params.redirectUri,
            codeChallenge: params.codeChallenge,
            state: params.state
        };
        sendLoginPage(res, {
            step: "password",
            request,
            transaction: await this.options.sealer.seal(
                "login",
                { ...request },
                now() + LOGIN_SECONDS
            )
        });
    }

    /** Finish a sign-in: the callback URL to send the browser to. */
    completeLogin(request: LoginRequest, medusaToken: string): string {
        this.dropExpiredCodes();
        const code = randomBytes(32).toString("base64url");
        this.codes.set(code, {
            clientHash: request.clientHash,
            medusaToken,
            signedInAt: now(),
            familyId: randomUUID(),
            tokenId: randomUUID(),
            codeChallenge: request.codeChallenge,
            redirectUri: request.redirectUri,
            expiresAtMs: Date.now() + CODE_MILLISECONDS
        });
        const url = new URL(request.redirectUri);
        url.searchParams.set("code", code);
        if (request.state !== undefined) {
            url.searchParams.set("state", request.state);
        }
        return url.href;
    }

    async challengeForAuthorizationCode(
        client: OAuthClientInformationFull,
        code: string
    ): Promise<string> {
        return this.pendingCode(client, code).codeChallenge;
    }

    async exchangeAuthorizationCode(
        client: OAuthClientInformationFull,
        code: string,
        _codeVerifier?: string,
        redirectUri?: string,
        resource?: URL
    ): Promise<OAuthTokens> {
        const pending = this.pendingCode(client, code);
        this.codes.delete(code);
        this.checkResource(resource);
        if (redirectUri !== undefined && redirectUri !== pending.redirectUri) {
            throw new InvalidGrantError("redirect_uri does not match");
        }
        return this.issueTokens(pending);
    }

    async exchangeRefreshToken(
        client: OAuthClientInformationFull,
        refreshToken: string,
        _scopes?: string[],
        resource?: URL
    ): Promise<OAuthTokens> {
        this.checkResource(resource);
        const session = await this.options.sealer.open<Session>(
            "refresh",
            refreshToken
        );
        if (!session || session.clientHash !== hash(client.client_id)) {
            throw new InvalidGrantError("Sign in again");
        }
        // Before asking Medusa, so that its errors cannot hide a reused token.
        if (!this.families.accept(session.familyId, session.tokenId)) {
            console.error("[mcp] refresh token refused: reused or revoked");
            throw new InvalidGrantError("Sign in again");
        }
        try {
            const medusaToken = await this.options.medusa.refresh(
                session.medusaToken
            );
            const tokenId = this.families.rotate(
                session.familyId,
                session.tokenId,
                (session.signedInAt + SESSION_SECONDS) * 1000
            );
            // Revoked while Medusa was answering.
            if (!tokenId) {
                throw new InvalidGrantError("Sign in again");
            }
            return await this.issueTokens({
                ...session,
                medusaToken,
                tokenId
            });
        } catch (error) {
            // Only a refusal ends the session; an outage must not.
            if (error instanceof MedusaAuthError) {
                throw new InvalidGrantError("Sign in again");
            }
            throw error;
        }
    }

    async verifyAccessToken(token: string): Promise<AuthInfo> {
        const session = await this.options.sealer.open<
            Session & { exp: number }
        >("access", token);
        if (!session || this.families.isRevoked(session.familyId)) {
            throw new InvalidTokenError("Invalid or expired access token");
        }
        return {
            token,
            clientId: session.clientHash,
            scopes: [],
            expiresAt: session.exp,
            extra: { medusaToken: session.medusaToken }
        };
    }

    private async issueTokens(session: Session): Promise<OAuthTokens> {
        const { clientHash, medusaToken, signedInAt, familyId, tokenId } =
            session;
        const data = {
            clientHash,
            medusaToken,
            signedInAt,
            familyId,
            tokenId
        };
        const sessionEnd = Math.min(
            tokenExpiry(medusaToken),
            signedInAt + SESSION_SECONDS
        );
        const accessEnd = Math.min(sessionEnd, now() + ACCESS_TOKEN_SECONDS);
        const { sealer } = this.options;
        return {
            access_token: await sealer.seal("access", data, accessEnd),
            refresh_token: await sealer.seal("refresh", data, sessionEnd),
            token_type: "bearer",
            expires_in: Math.max(0, accessEnd - now())
        };
    }

    private pendingCode(
        client: OAuthClientInformationFull,
        code: string
    ): PendingCode {
        this.dropExpiredCodes();
        const pending = this.codes.get(code);
        if (!pending || pending.clientHash !== hash(client.client_id)) {
            throw new InvalidGrantError("Invalid or expired code");
        }
        return pending;
    }

    private dropExpiredCodes(): void {
        for (const [code, { expiresAtMs }] of this.codes) {
            if (expiresAtMs <= Date.now()) this.codes.delete(code);
        }
    }

    private mayRedirect(uri: string): boolean {
        if (this.options.allowedRedirects.includes(uri)) return true;
        if (!URL.canParse(uri)) return false;
        const { protocol, hostname } = new URL(uri);
        return protocol === "http:" && LOOPBACK_HOSTS.has(hostname);
    }

    private checkResource(resource: URL | undefined): void {
        if (resource && resource.href !== this.options.resource.href) {
            throw new InvalidTargetError("Unknown resource");
        }
    }
}

function now(): number {
    return Math.floor(Date.now() / 1000);
}

function hash(value: string): string {
    return createHash("sha256").update(value).digest("base64url");
}
