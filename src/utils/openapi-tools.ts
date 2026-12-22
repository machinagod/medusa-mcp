import { z } from "zod";
import type { McpTool } from "../tools/types";
import { defineTool } from "./define-tools";
import {
    SchemaConverter,
    type InputShape,
    type OasSchema
} from "./openapi-schema";
import { clampToolName, isApiSafePropertyKey } from "./tool-name";

const METHODS = ["get", "post", "delete"] as const;
export type HttpMethod = (typeof METHODS)[number];

interface OasParameter {
    name: string;
    in: string;
    required?: boolean;
    description?: string;
    schema?: OasSchema;
}

interface OasOperation {
    operationId?: string;
    description?: string;
    parameters?: OasParameter[];
    requestBody?: {
        content?: Record<string, { schema?: OasSchema } | undefined>;
    };
}

export interface OasDocument {
    paths: Record<string, Partial<Record<string, unknown>>>;
    components?: { schemas?: Record<string, OasSchema> };
}

/** An HTTP request built from a tool's input. */
export interface ToolRequest {
    method: HttpMethod;
    path: string;
    query?: Record<string, unknown>;
    body?: Record<string, unknown>;
}

export interface OpenApiToolOptions {
    toolName: (operationId: string) => string;
    describe: (description: string) => string;
    include?: (path: string) => boolean;
    send: (request: ToolRequest) => Promise<unknown>;
}

/** Input that holds the whole body when the spec does not list its fields. */
const FREE_BODY = "body";

/** Shorter text for parameters that nearly every operation repeats. */
const COMMON_PARAMETERS: Record<string, string> = {
    fields: "Fields to return, comma-separated. + adds to the defaults, - removes.",
    created_at: 'Date filter, such as {"$gte": "2026-01-31"}.',
    updated_at: "Date filter.",
    deleted_at: "Date filter.",
    with_deleted: "Include deleted items.",
    order: "Sort field. Prefix with - for descending.",
    limit: "Page size.",
    offset: "Items to skip.",
    q: "Search text."
};

/** One tool for every operation of an OpenAPI document. */
export function defineOpenApiTools(
    document: OasDocument,
    options: OpenApiToolOptions
): McpTool[] {
    const converter = new SchemaConverter(document.components?.schemas);
    return Object.entries(document.paths)
        .filter(([path]) => options.include?.(path) ?? true)
        .flatMap(([path, item]) =>
            METHODS.filter((method) => item[method]).map((method) =>
                defineOperation(
                    path,
                    method,
                    item[method] as OasOperation,
                    converter,
                    options
                )
            )
        );
}

function defineOperation(
    path: string,
    method: HttpMethod,
    operation: OasOperation,
    converter: SchemaConverter,
    options: OpenApiToolOptions
): McpTool {
    const { operationId, description = "", parameters = [] } = operation;
    if (!operationId) {
        throw new Error(`No operationId for ${method} ${path}`);
    }

    const bodySchema =
        operation.requestBody?.content?.["application/json"]?.schema;
    const bodyShape = bodySchema ? bodyFields(converter, bodySchema) : {};
    const inPath = parameters.filter((p) => p.in === "path");
    // Medusa's spec repeats a few body fields as query parameters.
    const inQuery = parameters.filter(
        (p) =>
            p.in === "query" &&
            isApiSafePropertyKey(p.name) &&
            !(p.name in bodyShape)
    );

    const inputSchema: InputShape = {
        ...bodyShape,
        ...parameterFields(converter, inQuery),
        ...parameterFields(converter, inPath)
    };
    const pathNames = inPath.map((p) => p.name);
    const bodyNames = Object.keys(bodyShape).filter(
        (name) => !pathNames.includes(name)
    );

    const tool = defineTool(() => ({
        name: clampToolName(options.toolName(operationId)),
        description: options.describe(description),
        inputSchema,
        handler: (input: Record<string, unknown>) => {
            // The MCP server has checked this already; other callers may not.
            const values = z.object(inputSchema).parse(input);
            const query = pick(
                values,
                inQuery.map((p) => p.name)
            );
            for (const { name, schema } of inQuery) {
                if (name in query && takesList(schema)) {
                    query[name] = [query[name]].flat();
                }
            }
            const body = pick(values, bodyNames);
            return options.send({
                method,
                path: fillPath(path, values),
                ...(Object.keys(query).length ? { query } : {}),
                ...(bodySchema ? { body: unwrapFreeBody(body, bodyShape) } : {})
            });
        }
    }));
    return {
        ...tool,
        annotations: {
            readOnlyHint: method === "get",
            // POST also cancels, archives and batch-deletes.
            destructiveHint: method !== "get"
        }
    };
}

/**
 * The spec offers "one or a list" for many filters, but Medusa rejects a single
 * value for some of them (such as a product's status). A list always works.
 */
function takesList(schema?: OasSchema): boolean {
    return schema?.oneOf?.some((option) => option.type === "array") ?? false;
}

function bodyFields(converter: SchemaConverter, schema: OasSchema) {
    const fields = converter.fields(schema);
    return Object.keys(fields).length
        ? fields
        : { [FREE_BODY]: z.record(z.string(), z.any()).optional() };
}

function unwrapFreeBody(
    body: Record<string, unknown>,
    shape: InputShape
): Record<string, unknown> {
    const names = Object.keys(shape);
    return names.length === 1 && names[0] === FREE_BODY
        ? ((body[FREE_BODY] as Record<string, unknown>) ?? {})
        : body;
}

function parameterFields(
    converter: SchemaConverter,
    parameters: OasParameter[]
): InputShape {
    return Object.fromEntries(
        parameters.map((p) => {
            if (p.in === "path") return [p.name, z.string().min(1)];
            const type = converter.parameter({
                ...p.schema,
                description: COMMON_PARAMETERS[p.name] ?? p.description
            });
            return [p.name, p.required ? type : type.optional()];
        })
    );
}

function pick(
    values: Record<string, unknown>,
    names: string[]
): Record<string, unknown> {
    return Object.fromEntries(
        names
            .filter((name) => values[name] !== undefined)
            .map((name) => [name, values[name]])
    );
}

/** Encoded, so that a value can never reach a different route. */
function fillPath(path: string, values: Record<string, unknown>): string {
    return path.replace(/\{([^}]+)\}/g, (_match, name: string) => {
        const value = String(values[name] ?? "");
        if (!value || value === "." || value === "..") {
            throw new Error(`Invalid ${name}`);
        }
        return encodeURIComponent(value);
    });
}
