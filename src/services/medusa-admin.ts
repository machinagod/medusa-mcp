import Medusa, { type FetchArgs } from "@medusajs/js-sdk";
import { config } from "dotenv";
import { z, ZodTypeAny } from "zod";
import adminJson from "../oas/admin.oas.json";
import { AdminJson, SdkRequestType, Parameter } from "../types/admin-json";
import { defineTool, InferToolHandlerInput } from "../utils/define-tools";
import type { BackendCall } from "../tools/types";
import { clampToolName, isApiSafePropertyKey } from "../utils/tool-name";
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

    wrapPath(refPath: string, refFunction: SdkRequestType) {
        return defineTool((z) => {
            let name;
            let description;
            let parameters: Parameter[] = [];
            let method = "get";
            if ("get" in refFunction) {
                method = "get";
                name = refFunction.get.operationId;
                description = refFunction.get.description;
                const rawParams = (refFunction.get as any).parameters;
                if (Array.isArray(rawParams)) {
                    parameters = rawParams;
                } else if (!rawParams) {
                    parameters = [];
                } else {
                    parameters = [rawParams];
                }
            } else if ("post" in refFunction) {
                method = "post";
                name = refFunction.post.operationId;
                description = refFunction.post.description;
                const rawParams = (refFunction.post as any).parameters;
                if (Array.isArray(rawParams)) {
                    parameters = rawParams;
                } else if (!rawParams) {
                    parameters = [];
                } else {
                    parameters = [rawParams];
                }
            } else if ("delete" in refFunction) {
                method = "delete";
                name = (refFunction.delete as any).operationId;
                description = (refFunction.delete as any).description;
                const rawParams = (refFunction.delete as any).parameters;
                if (Array.isArray(rawParams)) {
                    parameters = rawParams;
                } else if (!rawParams) {
                    parameters = [];
                } else {
                    parameters = [rawParams];
                }
            }
            if (!name) {
                throw new Error("No name found for path: " + refPath);
            }
            return {
                name: clampToolName(`Admin${name}`),
                description: `This tool helps store administors. ${description}`,
                inputSchema: {
                    ...(parameters ?? [])
                        .filter((p) => p.in != "header")
                        .filter((p) => isApiSafePropertyKey(p.name))
                        .reduce((acc, param) => {
                            switch (param.schema.type) {
                                case "string":
                                    acc[param.name] = z.string().optional();
                                    break;
                                case "number":
                                    acc[param.name] = z.number().optional();
                                    break;
                                case "boolean":
                                    acc[param.name] = z.boolean().optional();
                                    break;
                                case "array":
                                    acc[param.name] = z
                                        .array(z.string())
                                        .optional();
                                    break;
                                case "object":
                                    acc[param.name] = z.object({}).optional();
                                    break;
                                default:
                                    acc[param.name] = z.string().optional();
                            }
                            return acc;
                        }, {} as any)
                },

                handler: async (
                    input: InferToolHandlerInput<Record<string, ZodTypeAny>>
                ): Promise<any> => {
                    const query = new URLSearchParams(input as any);
                    const body = Object.entries(input).reduce(
                        (acc, [key, value]) => {
                            if (
                                parameters.find(
                                    (p) => p.name === key && p.in === "body"
                                )
                            ) {
                                acc[key] = value;
                            }
                            return acc;
                        },
                        {} as Record<string, any>
                    );
                    return this.fetchAsAdmin(
                        refPath,
                        method === "get"
                            ? { method, query }
                            : { method, body: JSON.stringify(body) }
                    );
                }
            };
        });
    }

    defineTools(admin = adminJson as any): any[] {
        const paths = Object.entries(admin.paths) as [string, SdkRequestType][];
        const tools = paths
            .filter(([path]) => isAdminPathAllowed(path))
            .map(([path, refFunction]) => this.wrapPath(path, refFunction));
        return tools;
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
            ...(opts.body ? { body: JSON.stringify(opts.body) } : {})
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
