import type { BackendCall, McpTool } from "../tools/types";
import { defineTool } from "../utils/define-tools";
import { ID, destructive, readOnly, writes } from "../utils/tool-helpers";

const IMAGES = "/admin/product-images";
/** The longest address the routes take. */
const MAX_URL = 2048;

/** Tools for the "Imagens" admin screen. */
export function defineProductImageTools(call: BackendCall): McpTool[] {
    return [
        ...imageReads(call).map(readOnly),
        ...imageAdditions(call).map(writes),
        ...imageChanges(call).map(destructive)
    ];
}

function imageReads(call: BackendCall): McpTool[] {
    return [
        defineTool((z) => ({
            name: "product_images_list",
            description:
                "Products with their active images in order, disabled images and correction flags, plus counts. Each row's updated_at is needed to change its images.",
            inputSchema: {
                q: z.string().max(200).optional().describe("Title or SKU."),
                status: z
                    .enum(["draft", "proposed", "published", "rejected"])
                    .optional(),
                image_filter: z
                    .enum([
                        "with_images",
                        "single",
                        "multiple",
                        "none",
                        "disabled",
                        "to_fix"
                    ])
                    .optional()
                    .describe("to_fix is flagged or without any image."),
                stock: z.enum(["in_stock", "out_of_stock"]).optional(),
                category_id: z
                    .string()
                    .optional()
                    .describe("Includes its subcategories."),
                order: z.enum(["title", "-updated_at", "-images"]).optional(),
                limit: z.number().int().positive().max(100).optional(),
                offset: z.number().int().nonnegative().optional()
            },
            handler: (input) =>
                call("get", IMAGES, { query: { limit: 10, ...input } })
        })),
        defineTool((z) => ({
            name: "product_image_duplicates",
            description: "Groups of identical image files on one product.",
            inputSchema: { product_id: z.string().regex(ID) },
            handler: (input) =>
                call("get", `${IMAGES}/${input.product_id}/duplicates`)
        })),
        defineTool((z) => ({
            name: "product_image_trim_analysis",
            description:
                "How much of the store's tile each active image of a product fills, now and with its margins trimmed. Changes nothing.",
            inputSchema: { product_id: z.string().regex(ID) },
            handler: (input) =>
                call("get", `${IMAGES}/${input.product_id}/trim-analysis`)
        })),
        defineTool((z) => ({
            name: "product_image_generation_status",
            description:
                "Progress of a product_image_generate job, with the new image once done. Jobs are forgotten after an hour.",
            inputSchema: {
                product_id: z.string().regex(ID),
                job_id: z.string().regex(ID)
            },
            handler: (input) =>
                call(
                    "get",
                    `${IMAGES}/${input.product_id}/generate/${input.job_id}`
                )
        })),
        defineTool(() => ({
            name: "product_image_settings_get",
            description:
                "The default image generation prompt, and the image models with their prices.",
            inputSchema: {},
            handler: () => call("get", "/admin/product-image-settings")
        }))
    ];
}

function imageAdditions(call: BackendCall): McpTool[] {
    return [
        defineTool((z) => ({
            name: "product_image_flag",
            description:
                "Flags an active image as needing correction, resolves the flag, or clears it. The image stays as it is.",
            inputSchema: {
                product_id: z.string().regex(ID),
                url: z.string().min(1).max(MAX_URL),
                action: z.enum(["flag", "resolve", "clear"]),
                comment: z
                    .string()
                    .max(500)
                    .optional()
                    .describe("What is wrong. Needed to flag.")
            },
            handler: async ({
                product_id,
                comment,
                ...body
            }: {
                product_id: string;
                url: string;
                action: "flag" | "resolve" | "clear";
                comment?: string;
            }) => {
                if (body.action === "flag" && !comment?.trim()) {
                    throw new Error("comment is needed to flag an image");
                }
                return call("post", `${IMAGES}/${product_id}/flag`, {
                    body: {
                        ...body,
                        ...(body.action === "flag" ? { comment } : {})
                    }
                });
            }
        })),
        defineTool((z) => ({
            name: "product_image_generate",
            description:
                "Makes a new AI image from one of a product's images. COSTS MONEY per call; see product_image_settings_get for prices. The result is added disabled, for a person to approve. Returns a job for product_image_generation_status.",
            inputSchema: {
                product_id: z.string().regex(ID),
                source_url: z
                    .string()
                    .min(1)
                    .max(MAX_URL)
                    .describe("An image already on the product."),
                prompt: z
                    .string()
                    .max(4000)
                    .optional()
                    .describe("Added to the default prompt."),
                full_prompt: z
                    .boolean()
                    .optional()
                    .describe("true uses prompt instead of the default."),
                size: z
                    .enum(["1024x1024", "1536x1024", "1024x1536"])
                    .optional(),
                model: z
                    .string()
                    .max(80)
                    .optional()
                    .describe("Defaults to the cheapest.")
            },
            handler: ({ product_id, ...body }) =>
                call("post", `${IMAGES}/${product_id}/generate`, { body })
        }))
    ];
}

function imageChanges(call: BackendCall): McpTool[] {
    return [
        defineTool((z) => ({
            name: "product_image_upload",
            description:
                "Copies a PNG, JPEG or WebP (up to 10 MB) from a web address and shows it in the store at once, as the product's last image.",
            inputSchema: {
                product_id: z.string().regex(ID),
                source_url: z.url({ protocol: /^https?$/ }).max(MAX_URL),
                filename: z.string().min(1).max(200).optional()
            },
            handler: ({ product_id, ...body }) =>
                call("post", `${IMAGES}/${product_id}/upload`, { body })
        })),
        defineTool((z) => ({
            name: "product_images_update",
            description:
                "Reorders, disables, enables or trims a product's images in the live store. Read the row with product_images_list first and place EVERY image in exactly one list. The first active image becomes the thumbnail. Nothing is deleted.",
            inputSchema: {
                product_id: z.string().regex(ID),
                images: z
                    .array(z.string().min(1).max(MAX_URL))
                    .max(200)
                    .describe("Active image addresses, in order."),
                // Required: the route refuses a save that leaves an image out.
                disabled: z
                    .array(z.string().min(1).max(MAX_URL))
                    .max(200)
                    .describe("Disabled image addresses; may be empty."),
                // Required, so a save never overwrites someone else's edit.
                updated_at: z
                    .string()
                    .min(1)
                    .max(64)
                    .describe("The row's updated_at. Refused if out of date."),
                trim: z
                    .array(z.string().min(1).max(MAX_URL))
                    .max(20)
                    .optional()
                    .describe(
                        "Active images to replace with a copy without margins; the originals are kept, disabled."
                    )
            },
            handler: ({ product_id, ...body }) =>
                call("post", `${IMAGES}/${product_id}`, { body })
        })),
        defineTool((z) => ({
            name: "product_images_delete",
            description:
                "PERMANENTLY deletes images from a product and their files. Cannot be undone; get the user's approval of the exact images first. To only hide them, use product_images_update.",
            inputSchema: {
                product_id: z.string().regex(ID),
                urls: z.array(z.string().min(1).max(MAX_URL)).min(1).max(200),
                updated_at: z
                    .string()
                    .min(1)
                    .max(64)
                    .describe("The row's updated_at. Refused if out of date.")
            },
            handler: ({ product_id, ...body }) =>
                call("post", `${IMAGES}/${product_id}/delete`, { body })
        })),
        defineTool((z) => ({
            name: "product_image_settings_set",
            description:
                "Replaces the default image generation prompt for everyone.",
            inputSchema: {
                prompt: z
                    .string()
                    .trim()
                    .min(1)
                    .max(4000)
                    .nullable()
                    .describe("null restores the built-in prompt.")
            },
            handler: (input) =>
                call("post", "/admin/product-image-settings", {
                    body: { prompt: input.prompt }
                })
        }))
    ];
}
