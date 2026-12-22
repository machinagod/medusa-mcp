import { randomUUID } from "node:crypto";

const GRACE_MS = 60 * 1000;

interface Family {
    currentId: string;
    previousId?: string;
    rotatedAtMs: number;
    revoked: boolean;
    expiresAtMs: number;
}

/**
 * Detects reuse of refresh tokens. Every sign-in starts a family, and each
 * refresh replaces the family's token. A replaced token that shows up again
 * means someone holds a copy, so the whole family is revoked.
 *
 * Held in memory, like authorization codes: after a restart a family is
 * unknown, and the first token presented becomes its current one.
 */
export class SessionFamilies {
    private readonly families = new Map<string, Family>();

    isRevoked(familyId: string): boolean {
        return this.families.get(familyId)?.revoked ?? false;
    }

    /**
     * Swap a presented token for the next one: returns the new token id, or
     * undefined when the presented token was reused. The last replaced token is
     * accepted for a minute, and leads to the same successor, so that retries
     * and parallel refreshes do not sign anyone out.
     */
    rotate(
        familyId: string,
        tokenId: string,
        expiresAtMs: number
    ): string | undefined {
        this.dropExpired();
        const family = this.families.get(familyId);
        if (family?.revoked) return undefined;
        if (family && family.currentId !== tokenId) {
            const isRetry =
                family.previousId === tokenId &&
                Date.now() - family.rotatedAtMs <= GRACE_MS;
            if (isRetry) return family.currentId;
            family.revoked = true;
            return undefined;
        }
        const currentId = randomUUID();
        this.families.set(familyId, {
            currentId,
            previousId: tokenId,
            rotatedAtMs: Date.now(),
            revoked: false,
            expiresAtMs
        });
        return currentId;
    }

    private dropExpired(): void {
        for (const [id, { expiresAtMs }] of this.families) {
            if (expiresAtMs <= Date.now()) this.families.delete(id);
        }
    }
}
