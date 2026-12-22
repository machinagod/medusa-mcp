import { decodeJwt } from "jose";

export interface MfaChallenge {
    id: string;
    methods: string[];
}

export type SignInResult =
    | { status: "signed-in"; token: string }
    | { status: "mfa"; token: string; challenge: MfaChallenge };

/** Medusa refused the credentials, code or token. */
export class MedusaAuthError extends Error {}

interface AuthResponse {
    token?: string;
    mfa_required?: boolean;
    mfa_challenge?: MfaChallenge;
    verification_required?: boolean;
    message?: string;
}

/** Medusa's admin authentication routes, called for one person at a time. */
export class MedusaAuth {
    constructor(private readonly backendUrl: string) {}

    async signIn(email: string, password: string): Promise<SignInResult> {
        const res = await this.post("/auth/user/emailpass", {
            email,
            password
        });
        if (res.verification_required) {
            throw new MedusaAuthError(
                "Verify your account in Medusa Admin first."
            );
        }
        if (res.mfa_required && res.mfa_challenge && res.token) {
            return {
                status: "mfa",
                token: res.token,
                challenge: res.mfa_challenge
            };
        }
        return { status: "signed-in", token: adminToken(res) };
    }

    async verifyMfa(
        token: string,
        challengeId: string,
        method: string,
        code: string
    ): Promise<string> {
        const path = `/auth/mfa/challenges/${encodeURIComponent(challengeId)}/verify`;
        return adminToken(await this.post(path, { method, code }, token));
    }

    async refresh(token: string): Promise<string> {
        return adminToken(await this.post("/auth/token/refresh", {}, token));
    }

    private async post(
        path: string,
        body: Record<string, string>,
        token?: string
    ): Promise<AuthResponse> {
        const res = await fetch(new URL(path, this.backendUrl), {
            method: "POST",
            headers: {
                "Content-Type": "application/json",
                "Accept": "application/json",
                ...(token ? { Authorization: `Bearer ${token}` } : {})
            },
            body: JSON.stringify(body)
        });
        const data = (await res.json().catch(() => ({}))) as AuthResponse;
        if (res.ok) return data;
        if (res.status >= 500 || res.status === 429) {
            throw new Error(`Medusa auth is unavailable (${res.status})`);
        }
        throw new MedusaAuthError(data.message ?? "Medusa refused the request");
    }
}

/** Expiry of a Medusa JWT in epoch seconds. */
export function tokenExpiry(token: string): number {
    const { exp } = decodeJwt(token);
    if (exp === undefined) throw new Error("Medusa token has no expiry");
    return exp;
}

/** Medusa also issues tokens to identities that have no admin user. */
function adminToken(res: AuthResponse): string {
    if (!res.token || !decodeJwt(res.token).actor_id) {
        throw new MedusaAuthError("This account is not a Medusa admin user.");
    }
    return res.token;
}
