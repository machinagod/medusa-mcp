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
     * Whether a presented token may still be refreshed. A reused one revokes
     * its family. The last replaced token stays valid for a minute, so that
     * retries and parallel refreshes do not sign anyone out.
     */
    accept(familyId: string, tokenId: string): boolean {
        this.dropExpired();
        const family = this.families.get(familyId);
        if (!family) return true;
        if (family.revoked) return false;
        if (family.currentId === tokenId) return true;
        const isRetry =
            family.previousId === tokenId &&
            Date.now() - family.rotatedAtMs <= GRACE_MS;
        if (!isRetry) family.revoked = true;
        return isRetry;
    }

    /**
     * Replace a presented token: returns the id of its successor, or undefined
     * if it is not acceptable. A retry gets the successor it already has.
     */
    rotate(
        familyId: string,
        tokenId: string,
        expiresAtMs: number
    ): string | undefined {
        if (!this.accept(familyId, tokenId)) return undefined;
        const family = this.families.get(familyId);
        if (family && family.currentId !== tokenId) return family.currentId;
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
