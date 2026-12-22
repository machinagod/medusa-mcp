import Medusa from "@medusajs/js-sdk";
import { config } from "dotenv";
import storeJson from "../oas/store.oas.json";
import type { McpTool } from "../tools/types";
import { defineOpenApiTools, type OasDocument } from "../utils/openapi-tools";

config();

const MEDUSA_BACKEND_URL =
    process.env.MEDUSA_BACKEND_URL ?? "http://localhost:9000";

/** Medusa's public Store API, as an anonymous shopper sees it. */
export default class MedusaStoreService {
    sdk: Medusa;
    constructor(
        medusaBackendUrl: string = MEDUSA_BACKEND_URL,
        apiKey: string = process.env.PUBLISHABLE_KEY ?? ""
    ) {
        this.sdk = new Medusa({
            baseUrl: medusaBackendUrl,
            debug: process.env.NODE_ENV === "development",
            // Sent as x-publishable-api-key, which the Store API requires.
            publishableKey: apiKey,
            auth: {
                type: "session"
            }
        });
    }

    defineTools(store: OasDocument = storeJson as OasDocument): McpTool[] {
        return defineOpenApiTools(store, {
            toolName: (operationId) => operationId,
            describe: (text) => text,
            send: ({ method, path, query, body }) =>
                this.sdk.client.fetch(path, { method, query, body })
        });
    }
}
