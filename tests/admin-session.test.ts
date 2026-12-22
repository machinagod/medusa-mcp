import { FetchError } from "@medusajs/js-sdk";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { AdminSession } from "../src/services/admin-session";

const unauthorized = () => new FetchError("Unauthorized", "Unauthorized", 401);

describe("AdminSession", () => {
    let logins: number;
    let login: ReturnType<typeof vi.fn<() => Promise<string>>>;
    let session: AdminSession;

    beforeEach(() => {
        logins = 0;
        login = vi.fn(async () => `token-${++logins}`);
        session = new AdminSession(login);
    });

    /** A backend that accepts only the given token. */
    const accepting = (valid: string) =>
        vi.fn(async (token: string) => {
            if (token !== valid) throw unauthorized();
            return `ok:${token}`;
        });

    it("logs in on first use and reuses the token", async () => {
        const call = accepting("token-1");
        await session.run(call);
        await session.run(call);
        expect(login).toHaveBeenCalledTimes(1);
    });

    it("renews an expired token and retries the request", async () => {
        await session.renew();
        const call = accepting("token-2");
        await expect(session.run(call)).resolves.toBe("ok:token-2");
        expect(call.mock.calls).toEqual([["token-1"], ["token-2"]]);
    });

    it("retries only once when the fresh token is rejected too", async () => {
        const call = accepting("never");
        await expect(session.run(call)).rejects.toMatchObject({ status: 401 });
        expect(call).toHaveBeenCalledTimes(2);
    });

    it.each([
        ["another HTTP error", new FetchError("Forbidden", "Forbidden", 403)],
        ["a network error", new TypeError("fetch failed")]
    ])("does not retry or log in again on %s", async (_name, error) => {
        const call = vi.fn().mockRejectedValue(error);
        await expect(session.run(call)).rejects.toBe(error);
        expect(call).toHaveBeenCalledTimes(1);
        expect(login).toHaveBeenCalledTimes(1);
    });

    it("shares one login between concurrent rejected requests", async () => {
        await session.renew();
        const call = accepting("token-2");
        await Promise.all([session.run(call), session.run(call)]);
        expect(login).toHaveBeenCalledTimes(2);
    });

    it("uses a token another request already renewed", async () => {
        await session.renew();
        const call = vi.fn(async (token: string) => {
            if (token === "token-1") {
                await session.renew();
                throw unauthorized();
            }
            return token;
        });
        await expect(session.run(call)).resolves.toBe("token-2");
        expect(login).toHaveBeenCalledTimes(2);
    });

    it("surfaces a failed login and tries again on the next call", async () => {
        login.mockRejectedValueOnce(new Error("backend down"));
        const call = accepting("token-1");
        await expect(session.run(call)).rejects.toThrow("backend down");
        await expect(session.run(call)).resolves.toBe("ok:token-1");
    });
});
