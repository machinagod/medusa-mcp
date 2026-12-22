import Medusa, { type FetchArgs } from "@medusajs/js-sdk";
import { config } from "dotenv";
import adminJson from "../oas/admin.oas.json";
import { defineOpenApiTools, type OasDocument } from "../utils/openapi-tools";
import type { BackendCall, McpTool } from "../tools/types";
import { isAdminPathAllowed } from "../utils/admin-allowlist";
import { currentUser } from "../auth/request-user";
import { AdminSession, isUnauthorized } from "./admin-session";

config();

const MEDUSA_BACKEND_URL =
    process.env.MEDUSA_BACKEND_URL ?? "http://localhost:9000";

const MEDUSA_USERNAME = process.env.MEDUSA_USERNAME ?? "medusa_user";
const MEDUSA_PASSWORD = process.env.MEDUSA_PASSWORD ?? "medusa_pass";

export default class MedusaAdminService {
    sdk: Medusa;
    private readonly session = new AdminSession(() => this.login());

    constructor() {
        this.sdk = new Medusa({
            baseUrl: MEDUSA_BACKEND_URL,
            debug: process.env.NODE_ENV === "development",
            publishableKey: process.env.NEXT_PUBLIC_MEDUSA_PUBLISHABLE_KEY,
            auth: {
                type: "jwt"
            }
        });
    }

    /** Log in eagerly, so bad credentials show up in the startup logs. */
    async init(): Promise<void> {
        await this.session.renew();
    }

    private async login(): Promise<string> {
        const res = await this.sdk.auth.login("user", "emailpass", {
            email: MEDUSA_USERNAME,
            password: MEDUSA_PASSWORD
        });
        if (typeof res !== "string") {
            throw new Error("Medusa admin login did not return a token");
        }
        return res;
    }

    defineTools(admin: OasDocument = adminJson as OasDocument): McpTool[] {
        return defineOpenApiTools(admin, {
            toolName: (operationId) => `Admin${operationId}`,
            describe: (text) => `Admin: ${text}`,
            include: isAdminPathAllowed,
            send: ({ method, path, query, body }) =>
                this.fetchAsAdmin(path, { method, query, body })
        });
    }

    /**
     * Authenticated request to any backend route; returns parsed JSON. Handed to
     * auto-discovered tool modules (see tools/registry) as `ctx.request`.
     */
    request: BackendCall = (method, path, opts = {}) => {
        const query = opts.query
            ? Object.fromEntries(
                  Object.entries(opts.query).filter(([, v]) => v !== undefined)
              )
            : undefined;
        return this.fetchAsAdmin(path, {
            method,
            ...(query ? { query } : {}),
            // The SDK encodes the body itself.
            ...(opts.body ? { body: opts.body } : {})
        });
    };

    /**
     * Send a request as the signed-in person, or as the service account when
     * there is none. A rejected person never falls back to that account.
     */
    private async fetchAsAdmin(
        path: string,
        init: FetchArgs
    ): Promise<unknown> {
        const send = (token: string): Promise<unknown> =>
            this.sdk.client.fetch(path, {
                ...init,
                headers: {
                    "Content-Type": "application/json",
                    "Accept": "application/json",
                    "Authorization": `Bearer ${token}`
                }
            });
        const user = currentUser();
        if (!user) return this.session.run(send);
        try {
            return await send(user.medusaToken);
        } catch (error) {
            if (isUnauthorized(error)) {
                throw new Error(
                    "Medusa no longer accepts your sign-in. Reconnect this MCP server to sign in again."
                );
            }
            throw error;
        }
    }
}
