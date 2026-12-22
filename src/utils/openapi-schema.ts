import { z, type ZodTypeAny } from "zod";
import { isApiSafePropertyKey } from "./tool-name";

/** The parts of an OpenAPI schema that tools use. */
export interface OasSchema {
    $ref?: string;
    type?: string;
    description?: string;
    enum?: unknown[];
    items?: OasSchema;
    properties?: Record<string, OasSchema | undefined>;
    required?: string[];
    allOf?: OasSchema[];
    oneOf?: OasSchema[];
}

/** Input fields of a tool, by name. */
export type InputShape = Record<string, ZodTypeAny>;

const MAX_DEPTH = 2;
const MAX_DESCRIPTION = 100;

/**
 * Turns OpenAPI schemas into Zod input schemas. Deliberately shallow: tool
 * definitions are sent to the model on every session, and Medusa validates the
 * full request anyway. Anything deeper or irregular accepts any value.
 */
export class SchemaConverter {
    constructor(private readonly schemas: Record<string, OasSchema> = {}) {}

    /** Top-level fields of an object schema, keyed by name. */
    fields(schema: OasSchema, depth = 0): InputShape {
        const { properties, required } = this.flatten(schema);
        const shape: InputShape = {};
        for (const [name, property] of Object.entries(properties)) {
            const type = this.convert(property, depth);
            shape[name] = required.has(name) ? type : type.optional();
        }
        return shape;
    }

    /** A filter or option: described, but without its nested structure. */
    parameter(schema: OasSchema): ZodTypeAny {
        return describe(this.convert(schema, MAX_DEPTH), schema.description);
    }

    private convert(input: OasSchema, depth: number): ZodTypeAny {
        const schema = this.resolve(input);
        const type = this.typeOf(schema, depth);
        return depth === 0
            ? describe(type, input.description ?? schema.description)
            : type;
    }

    private typeOf(schema: OasSchema, depth: number): ZodTypeAny {
        if (schema.oneOf) {
            const options = schema.oneOf.map((o) => this.convert(o, depth + 1));
            return options.length > 1 ? z.union(options) : z.any();
        }
        const { enum: values } = schema;
        if (values?.length && values.every((v) => typeof v === "string")) {
            return z.enum(values as [string, ...string[]]);
        }
        switch (schema.type) {
            case "string":
                return z.string();
            case "number":
            case "integer":
                return z.number();
            case "boolean":
                return z.boolean();
            case "array":
                return z.array(
                    schema.items
                        ? this.convert(schema.items, depth + 1)
                        : z.any()
                );
            default:
                return schema.type === "object" || schema.allOf
                    ? this.objectType(schema, depth)
                    : z.any();
        }
    }

    private objectType(schema: OasSchema, depth: number): ZodTypeAny {
        const names = Object.keys(this.flatten(schema).properties);
        // Filters have operators such as $gte, which are not legal keys in a
        // tool schema but are fine as data.
        return depth < MAX_DEPTH &&
            names.length > 0 &&
            names.every(isApiSafePropertyKey)
            ? z.looseObject(this.fields(schema, depth + 1))
            : z.record(z.string(), z.any());
    }

    private flatten(input: OasSchema): {
        properties: Record<string, OasSchema>;
        required: Set<string>;
    } {
        const schema = this.resolve(input);
        const properties: Record<string, OasSchema> = {};
        for (const [name, property] of Object.entries(
            schema.properties ?? {}
        )) {
            if (property) properties[name] = property;
        }
        const required = new Set(schema.required);
        for (const part of schema.allOf ?? []) {
            const flat = this.flatten(part);
            Object.assign(properties, flat.properties);
            flat.required.forEach((name) => required.add(name));
        }
        // Alternatives are merged; which fields go together is Medusa's call.
        for (const option of schema.oneOf ?? []) {
            Object.assign(properties, this.flatten(option).properties);
        }
        return { properties, required };
    }

    private resolve(schema: OasSchema): OasSchema {
        const name = schema.$ref?.split("/").pop();
        if (!name) return schema;
        const target = this.schemas[name];
        if (!target) throw new Error(`Unknown schema ${schema.$ref}`);
        return this.resolve(target);
    }
}

function describe(type: ZodTypeAny, description?: string): ZodTypeAny {
    return description && !isObvious(description)
        ? type.describe(shorten(description))
        : type;
}

/** Medusa documents most fields as "The product's title." and the like. */
function isObvious(description: string): boolean {
    return /^(The|A|An) [\w' -]{1,40}\.?$/.test(description);
}

function shorten(text: string): string {
    return text.length <= MAX_DESCRIPTION
        ? text
        : `${text.slice(0, MAX_DESCRIPTION - 1)}…`;
}
