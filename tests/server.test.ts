import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { makeServer } from "../src/server";
import { loadToolModules } from "../src/tools/registry";
import type { McpTool } from "../src/tools/types";
import { defineTool } from "../src/utils/define-tools";

describe("makeServer", () => {
    let client: Client;

    beforeEach(() => {
        client = new Client({ name: "test", version: "1.0.0" });
    });

    afterEach(async () => {
        await client.close();
    });

    const connect = async (tools: McpTool[]) => {
        const [near, far] = InMemoryTransport.createLinkedPair();
        await makeServer(tools).connect(far);
        await client.connect(near);
    };

    const echo = (annotations?: McpTool["annotations"]): McpTool => ({
        ...defineTool((z) => ({
            name: "echo",
            description: "Echoes.",
            inputSchema: { text: z.string() },
            handler: async (input) => input
        })),
        annotations
    });

    it.each([undefined, {}, { readOnlyHint: true }])(
        "runs a tool with annotations %j",
        async (annotations) => {
            await connect([echo(annotations)]);
            const { tools } = await client.listTools();
            expect(tools[0]).toMatchObject({
                name: "echo",
                description: "Echoes.",
                inputSchema: { required: ["text"] }
            });
            expect(tools[0].annotations).toEqual(annotations);
            const result: any = await client.callTool({
                name: "echo",
                arguments: { text: "hi" }
            });
            expect(JSON.parse(result.content[0].text)).toEqual({ text: "hi" });
        }
    );

    it("runs the real competitor tools", async () => {
        vi.spyOn(console, "error").mockImplementation(() => undefined);
        const request = vi.fn().mockResolvedValue({ due: 1 });
        await connect(
            await loadToolModules({ admin: {}, store: {}, request } as any)
        );
        const result = await client.callTool({
            name: "competitor_discovery_stats",
            arguments: {}
        });
        expect(result.isError).toBeFalsy();
        expect(request).toHaveBeenCalledOnce();
        vi.restoreAllMocks();
    });
});
