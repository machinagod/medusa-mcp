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
        destructive(setupTool(call)),
        readOnly(courierPriceTool(call)),
        destructive(testerLinkTool(call))
    ];
}

function getSettingsTool(call: BackendCall): McpTool {
    return defineTool(() => ({
        name: "checkout_settings_get",
        description:
            "The shop's checkout settings: the courier (the normal delivery) and its standard box in cm, our own vans (own_normal, only for orders the courier can't take: on or off, and their fees in EUR without VAT by value of the products), whether companies may ask for an invoice, and who gets an email for each new order.",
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
                own_normal: delivery.describe(
                    "Our vans, only for orders the courier can't take. enabled: false turns them off everywhere."
                ),
                own_long: delivery.describe(
                    "Our vans also in the areas marked as long runs, with their own fees."
                ),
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

function courierPriceTool(call: BackendCall): McpTool {
    return defineTool((z) => ({
        name: "checkout_courier_price",
        description:
            'What the courier would charge to deliver some products from our warehouse: EUR without VAT, with the parcels it was asked about. Only a price: nothing is booked. "refused" means the courier can\'t take them (a chemical, over 30 kg, or no size and no box), "no_answer" that it didn\'t reply. A line with size_cm null travels in our standard box.',
        inputSchema: {
            postal_code: z
                .string()
                .describe("Where it goes, in Portugal: 1100-001."),
            items: z
                .array(
                    z.strictObject({
                        sku: z.string().min(1),
                        quantity: z.number().int().min(1).max(1000)
                    })
                )
                .min(1)
                .max(100)
        },
        handler: (body) => call("post", `${CHECKOUT}/courier-price`, { body })
    }));
}

function testerLinkTool(call: BackendCall): McpTool {
    return defineTool((z) => ({
        name: "store_tester_link_create",
        description:
            'Makes a private link, as "Testes da loja" does in the store admin. The browser that opens it sees what the store flags show to testers (prices, checkout) until it expires. Anyone with the link gets the same, so give it only to the person who asked, never on a shared page. /pt/teste?sair=1 on the shop leaves the test mode.',
        inputSchema: {
            name: z.string().trim().min(1).max(60).describe("Who it is for."),
            days: z.number().int().min(1).max(90).optional()
        },
        handler: (body) => call("post", "/admin/store-testers", { body })
    }));
}
