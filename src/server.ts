import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import MedusaStoreService from "./services/medusa-store";
import MedusaAdminService from "./services/medusa-admin";
import { loadToolModules } from "./tools/registry";
import type { McpTool } from "./tools/types";

/**
 * Build the full tool set once: the generated store + admin tools plus every
 * auto-discovered tool module (tools/registry). The admin login here is only an
 * early check. If it fails, the admin tools are still registered: each call
 * logs in on demand, so they recover once Medusa does, and until then they
 * report the real error instead of silently going missing.
 */
export async function buildTools(): Promise<McpTool[]> {
    const store = new MedusaStoreService();
    const admin = new MedusaAdminService();
    try {
        await admin.init();
        console.error("[mcp] Medusa admin login OK");
    } catch (error) {
        console.error(
            "[mcp] Medusa admin login FAILED; admin tools will retry on use:",
            error
        );
    }
    const moduleTools = await loadToolModules({
        admin,
        store,
        request: admin.request
    });
    // Medusa refuses Store API requests that have no publishable key.
    const storeTools = process.env.PUBLISHABLE_KEY ? store.defineTools() : [];
    return [...storeTools, ...admin.defineTools(), ...moduleTools];
}

/** A fresh McpServer with the given tools registered. */
export function makeServer(tools: McpTool[]): McpServer {
    const server = new McpServer(
        { name: "Medusa Store MCP Server", version: "1.0.0" },
        { capabilities: { tools: {} } }
    );
    for (const tool of tools) {
        // The generated tools are loosely typed (defineTool's per-tool inferred
        // handler); cast at the registration boundary, as the original index.ts did.
        /* eslint-disable @typescript-eslint/no-explicit-any -- the call wraps over several lines */
        server.tool(
            tool.name,
            tool.description,
            tool.inputSchema as any,
            tool.annotations ?? {},
            tool.handler as any
        );
        /* eslint-enable @typescript-eslint/no-explicit-any */
    }
    return server;
}
