import { FetchError } from "@medusajs/js-sdk";

/** Logs in to Medusa and resolves to a fresh admin JWT. */
export type AdminLogin = () => Promise<string>;

/**
 * Keeps an admin JWT usable for the life of the process. Medusa tokens are
 * short-lived (one day by default), so a token fetched at startup is not enough
 * for a long-running server.
 *
 * Medusa's own 401 is the renewal signal rather than the token's `exp`: it also
 * covers a rotated JWT secret and clock skew. Medusa authenticates before it
 * runs a route, so a request rejected with 401 had no effect and is safe to
 * send again, writes included.
 */
export class AdminSession {
    private token: string | undefined;
    private pendingLogin: Promise<string> | undefined;

    constructor(private readonly login: AdminLogin) {}

    /**
     * Run `call` with a valid token, logging in first if there is none. A 401
     * renews the token and retries once; a second 401 reaches the caller.
     */
    async run<T>(call: (token: string) => Promise<T>): Promise<T> {
        const token = this.token ?? (await this.renew());
        try {
            return await call(token);
        } catch (error) {
            if (!isUnauthorized(error)) throw error;
            // A concurrent request may already have replaced the stale token.
            const current = this.token;
            const fresh =
                current && current !== token ? current : await this.renew();
            return call(fresh);
        }
    }

    /** Log in now. Concurrent callers share a single login request. */
    renew(): Promise<string> {
        this.pendingLogin ??= this.login()
            .then((token) => {
                this.token = token;
                return token;
            })
            .finally(() => {
                this.pendingLogin = undefined;
            });
        return this.pendingLogin;
    }
}

export function isUnauthorized(error: unknown): boolean {
    return error instanceof FetchError && error.status === 401;
}
