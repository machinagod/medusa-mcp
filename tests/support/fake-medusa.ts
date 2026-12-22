import { UnsecuredJWT } from "jose";
import { vi } from "vitest";

export const MEDUSA_URL = "http://localhost:9000";

interface Account {
    password: string;
    actorId: string;
    mfa?: boolean;
    unverified?: boolean;
}

const json = (status: number, body: unknown) =>
    new Response(JSON.stringify(body), {
        status,
        headers: { "Content-Type": "application/json" }
    });

/** In-memory Medusa behind global fetch; other hosts use the real fetch. */
export class FakeMedusa {
    accounts: Record<string, Account> = {
        "ana@shop.test": { password: "pw-ana", actorId: "user_ana" },
        "rui@shop.test": { password: "pw-rui", actorId: "user_rui" },
        "mfa@shop.test": { password: "pw", actorId: "user_mfa", mfa: true },
        "new@shop.test": { password: "pw", actorId: "", unverified: true },
        "none@shop.test": { password: "pw", actorId: "" },
        "medusa_user": { password: "medusa_pass", actorId: "service" }
    };
    /** Who made each admin request, by actor id. */
    adminCalls: string[] = [];
    /** Answer every auth route with this status, when set. */
    authStatus: number | undefined;
    rejectAdminCalls = false;
    challengeId = "chal_1";
    tokenSeconds = 24 * 60 * 60;

    install(): void {
        const realFetch = globalThis.fetch;
        vi.stubGlobal(
            "fetch",
            async (input: string | URL | Request, init?: RequestInit) => {
                const url = new URL(
                    input instanceof Request ? input.url : input
                );
                return url.origin === MEDUSA_URL
                    ? this.respond(url.pathname, init)
                    : realFetch(input, init);
            }
        );
    }

    private token(actorId: string): string {
        const exp = Math.floor(Date.now() / 1000) + this.tokenSeconds;
        return new UnsecuredJWT({ actor_id: actorId })
            .setExpirationTime(exp)
            .encode();
    }

    private async respond(
        path: string,
        init: RequestInit = {}
    ): Promise<Response> {
        const actor = this.actor(init);
        if (path.startsWith("/auth/")) {
            if (this.authStatus) return json(this.authStatus, {});
            const body = JSON.parse(String(init.body));
            if (path === "/auth/user/emailpass") return this.signIn(body);
            if (path === "/auth/token/refresh") {
                return json(200, { token: this.token(actor) });
            }
            return body.code === "123456" && body.method === "totp"
                ? json(200, { token: this.token("user_mfa") })
                : json(400, { message: "Invalid code" });
        }
        if (this.rejectAdminCalls) return json(401, { message: "no" });
        // Give concurrent requests a chance to overlap.
        await new Promise((resolve) => setTimeout(resolve, 5));
        this.adminCalls.push(actor);
        return json(200, { actor });
    }

    private signIn(body: { email: string; password: string }): Response {
        const account = this.accounts[body.email.trim()];
        if (!account || account.password !== body.password) {
            return json(401, { message: "Invalid email or password" });
        }
        if (account.unverified) {
            return json(200, {
                verification_required: true,
                token: this.token("")
            });
        }
        if (account.mfa) {
            return json(200, {
                mfa_required: true,
                mfa_challenge: {
                    id: this.challengeId,
                    methods: ["totp", "recovery_code"]
                },
                token: this.token("")
            });
        }
        return json(200, { token: this.token(account.actorId) });
    }

    private actor(init: RequestInit): string {
        const header = new Headers(init.headers).get("authorization") ?? "";
        const payload = header.split(".")[1];
        if (!payload) return "";
        return JSON.parse(Buffer.from(payload, "base64url").toString())
            .actor_id;
    }
}
