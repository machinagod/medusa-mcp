import { AsyncLocalStorage } from "node:async_hooks";

/** The signed-in Medusa admin that the current MCP request acts for. */
export interface RequestUser {
    medusaToken: string;
}

const storage = new AsyncLocalStorage<RequestUser>();

/** Run `fn`, and everything it awaits, on behalf of `user`. */
export function runAsUser<T>(user: RequestUser, fn: () => T): T {
    return storage.run(user, fn);
}

/** The signed-in user, or undefined for the shared service account. */
export function currentUser(): RequestUser | undefined {
    return storage.getStore();
}
