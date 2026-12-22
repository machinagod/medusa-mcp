import type { McpTool } from "../tools/types";

const DEFAULT_LIMIT = 50;

/** Ids go into the path, so nothing that could change the route is allowed. */
export const ID = /^[\w-]+$/;

export interface Paging {
    limit?: number;
    offset?: number;
}

/** Pages a route that has no paging of its own and returns every row. */
export function page(name: string, rows: unknown[], input: Paging) {
    const { offset = 0, limit = DEFAULT_LIMIT } = input;
    return {
        count: rows.length,
        offset,
        limit,
        [name]: rows.slice(offset, offset + limit)
    };
}

export const readOnly = (tool: McpTool): McpTool => ({
    ...tool,
    annotations: { readOnlyHint: true }
});

/** Changes something, but only adds to it or can be taken back. */
export const writes = (tool: McpTool): McpTool => ({
    ...tool,
    annotations: { readOnlyHint: false, destructiveHint: false }
});

/** Replaces or removes something, or changes what shoppers see. */
export const destructive = (tool: McpTool): McpTool => ({
    ...tool,
    annotations: { readOnlyHint: false, destructiveHint: true }
});
