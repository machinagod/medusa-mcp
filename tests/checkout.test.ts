import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import checkoutModule from "../src/tools/checkout.module";
import type { McpTool } from "../src/tools/types";

const SETTINGS = "/admin/checkout/settings";
const settings = {
    own_normal: { enabled: true, steps: [{ from: 0, fee: 9 }] },
    own_long: { enabled: false, steps: [{ from: 0, fee: 15 }] },
    courier: { enabled: true, box_cm: [62, 42, 28], islands: false },
    invoice_enabled: true,
    notify_emails: ["office@example.com"]
};

describe("checkout tools", () => {
    const call = vi.fn();
    let tools: McpTool[];

    beforeEach(() => {
        call.mockReset();
        call.mockResolvedValue({ settings, courier_connected: true });
        tools = checkoutModule.defineTools({ request: call } as any);
    });

    const parse = (name: string, input: unknown) => {
        const tool = tools.find((t) => t.name === name)!;
        return z.object(tool.inputSchema as any).safeParse(input);
    };
    const run = async (name: string, input: unknown): Promise<any> => {
        const { data, error } = parse(name, input);
        if (error) throw error;
        return tools.find((t) => t.name === name)!.handler(data);
    };
    const saved = () => call.mock.calls.find(([m]) => m === "post")?.[2].body;

    it("marks what changes the live store", () => {
        expect(tools.map((t) => [t.name, t.annotations])).toEqual([
            ["checkout_settings_get", { readOnlyHint: true }],
            [
                "checkout_settings_set",
                { readOnlyHint: false, destructiveHint: true }
            ],
            ["checkout_setup", { readOnlyHint: false, destructiveHint: true }],
            ["checkout_courier_price", { readOnlyHint: true }],
            [
                "store_tester_link_create",
                { readOnlyHint: false, destructiveHint: true }
            ]
        ]);
    });

    it("reads the settings", async () => {
        await run("checkout_settings_get", {});
        expect(call.mock.calls).toEqual([["get", SETTINGS]]);
    });

    it("only lists what is missing unless told to change the store", async () => {
        const bodies = [];
        for (const input of [{}, { dry_run: true }, { dry_run: false }]) {
            call.mockClear();
            await run("checkout_setup", input);
            expect(call).toHaveBeenCalledTimes(1);
            const [method, path, { body }] = call.mock.calls[0];
            expect([method, path]).toEqual(["post", "/admin/checkout/setup"]);
            bodies.push(body);
        }
        expect(bodies).toEqual([
            { dryRun: true },
            { dryRun: true },
            { dryRun: false }
        ]);
        expect(parse("checkout_setup", { dry_run: "false" }).success).toBe(
            false
        );
    });

    it("changes one setting and keeps the rest", async () => {
        await run("checkout_settings_set", {
            notify_emails: ["ana@example.com"]
        });
        expect(call.mock.calls.map(([m, path]) => [m, path])).toEqual([
            ["get", SETTINGS],
            ["post", SETTINGS]
        ]);
        expect(saved()).toEqual({
            ...settings,
            notify_emails: ["ana@example.com"]
        });
    });

    it("changes part of a group and keeps the rest of it", async () => {
        await run("checkout_settings_set", {
            courier: { box_cm: null },
            own_long: { enabled: true },
            own_normal: { steps: [{ from: 0, fee: 7 }] }
        });
        expect(saved()).toEqual({
            ...settings,
            courier: { ...settings.courier, box_cm: null },
            own_long: { ...settings.own_long, enabled: true },
            own_normal: { enabled: true, steps: [{ from: 0, fee: 7 }] }
        });
    });

    it("asks the courier for a price", async () => {
        const body = {
            postal_code: "1100-001",
            items: [{ sku: "PA1", quantity: 2 }]
        };
        await run("checkout_courier_price", body);
        expect(call.mock.calls).toEqual([
            ["post", "/admin/checkout/courier-price", { body }]
        ]);
        expect(
            parse("checkout_courier_price", { ...body, items: [] }).success
        ).toBe(false);
    });

    it("makes a tester's link", async () => {
        await run("store_tester_link_create", { name: "Ana", days: 7 });
        expect(call.mock.calls).toEqual([
            ["post", "/admin/store-testers", { body: { name: "Ana", days: 7 } }]
        ]);
        expect(
            parse("store_tester_link_create", { name: "Ana", days: 91 }).success
        ).toBe(false);
    });

    it("refuses a wrong email, box or an unknown setting before asking the store", () => {
        for (const input of [
            { notify_emails: ["office"] },
            { courier: { box_cm: [62, 42] } },
            { courier: { box_cm: [62, 42, 0] } },
            { courier: { price: 1 } },
            { own_normal: { steps: [] } }
        ]) {
            expect(parse("checkout_settings_set", input).success).toBe(false);
        }
    });

    it("saves nothing when the settings can't be read", async () => {
        call.mockRejectedValue(new Error("down"));
        const answer = await run("checkout_settings_set", {
            invoice_enabled: false
        });
        expect(answer.isError).toBe(true);
        expect(saved()).toBeUndefined();
    });
});
