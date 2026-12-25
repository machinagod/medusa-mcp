import type { BackendCall, McpTool } from "../tools/types";
import { defineTool } from "../utils/define-tools";
import { destructive, readOnly } from "../utils/tool-helpers";

const CHECKOUT = "/admin/checkout";

/**
 * The office's checkout settings (store admin, "Encomendas da loja" >
 * "Definições"). Same routes as the page, so a change made here is the change
 * its buttons make.
 */
export function defineCheckoutTools(call: BackendCall): McpTool[] {
    return [
        readOnly(getSettingsTool(call)),
        destructive(setSettingsTool(call)),
        destructive(setupTool(call))
    ];
}

function getSettingsTool(call: BackendCall): McpTool {
    return defineTool(() => ({
        name: "checkout_settings_get",
        description:
            "The shop's checkout settings: our own delivery fees (EUR without VAT, by value of the products), the courier and its standard box in cm, whether companies may ask for an invoice, and who gets an email for each new order.",
        inputSchema: {},
        handler: () => call("get", `${CHECKOUT}/settings`)
    }));
}

interface Groups {
    own_normal: object;
    own_long: object;
    courier: object;
}
type Settings = Record<string, unknown> & Groups;
type Change = Record<string, unknown> & Partial<Groups>;

function setSettingsTool(call: BackendCall): McpTool {
    return defineTool((z) => {
        const delivery = z
            .strictObject({
                enabled: z.boolean(),
                steps: z
                    .array(
                        z.strictObject({
                            from: z.number().nonnegative(),
                            fee: z.number().nonnegative()
                        })
                    )
                    .min(1)
                    .max(10)
                    .describe(
                        "Replaces every step. The first starts at 0; from is the value of the products and fee the delivery price, EUR without VAT."
                    )
            })
            .partial()
            .optional();
        return {
            name: "checkout_settings_set",
            description:
                "Changes the shop's checkout settings. Send only what changes: the rest stays as it is. Prices and emails here reach customers and staff, so set only what a person asked for.",
            inputSchema: {
                own_normal: delivery.describe("Our vans, on normal routes."),
                own_long: delivery.describe("Our vans, on long runs."),
                courier: z
                    .strictObject({
                        enabled: z.boolean(),
                        box_cm: z
                            .array(z.number().positive().max(200))
                            .length(3)
                            .nullable()
                            .describe(
                                "Box for products without their own size, in cm. null: those can't go by courier."
                            ),
                        islands: z
                            .boolean()
                            .describe("Also to Madeira and the Azores.")
                    })
                    .partial()
                    .optional(),
                invoice_enabled: z
                    .boolean()
                    .optional()
                    .describe("Companies may ask for an invoice."),
                notify_emails: z
                    .array(z.email())
                    .max(10)
                    .optional()
                    .describe(
                        "Replaces the list of who gets each new order. Empty: nobody."
                    )
            },
            handler: async (input: Change) => {
                // The route takes the whole settings, so read them first.
                const { settings } = (await call(
                    "get",
                    `${CHECKOUT}/settings`
                )) as { settings: Settings };
                return call("post", `${CHECKOUT}/settings`, {
                    body: {
                        ...settings,
                        ...input,
                        own_normal: {
                            ...settings.own_normal,
                            ...input.own_normal
                        },
                        own_long: { ...settings.own_long, ...input.own_long },
                        courier: { ...settings.courier, ...input.courier }
                    }
                });
            }
        };
    });
}

function setupTool(call: BackendCall): McpTool {
    return defineTool((z) => ({
        name: "checkout_setup",
        description:
            'What "Preparar a loja" does in the store admin: adds what the checkout still needs in the store (payment and VAT for Portugal, delivery options, the areas our vans serve, orders for products out of stock). Only lists what is missing unless dry_run is false. It adds and leaves the sample regions and warehouse alone; the one thing it takes away is a reduced VAT rate from a product that no longer has it in Moloni. Show the user the dry run before a real run. Safe to repeat.',
        inputSchema: {
            dry_run: z
                .boolean()
                .optional()
                .describe("Defaults to true. false changes the live store.")
        },
        handler: (input) =>
            call("post", `${CHECKOUT}/setup`, {
                body: { dryRun: input.dry_run ?? true }
            })
    }));
}
