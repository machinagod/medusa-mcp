import { createHash } from "node:crypto";
import { EncryptJWT, jwtDecrypt, type JWTPayload } from "jose";

/** What a sealed value is for. One kind is never accepted as another. */
export type SealPurpose = "client" | "login" | "mfa" | "access" | "refresh";

const MIN_SECRET_LENGTH = 32;

/**
 * Encrypts state into opaque, tamper-proof strings (JWE), so the server can
 * hand it to clients instead of keeping a database.
 */
export class Sealer {
    private readonly key: Uint8Array;

    constructor(
        secret: string,
        private readonly issuer: string
    ) {
        if (secret.length < MIN_SECRET_LENGTH) {
            throw new Error(
                `MCP_OAUTH_SECRET must have at least ${MIN_SECRET_LENGTH} characters`
            );
        }
        this.key = createHash("sha256").update(secret).digest();
    }

    /** `expiresAt` is in epoch seconds; leave it out for no expiry. */
    seal(
        purpose: SealPurpose,
        data: JWTPayload,
        expiresAt?: number
    ): Promise<string> {
        const jwt = new EncryptJWT(data)
            .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
            .setIssuer(this.issuer)
            .setAudience(purpose);
        if (expiresAt !== undefined) jwt.setExpirationTime(expiresAt);
        return jwt.encrypt(this.key);
    }

    /** The sealed data, or undefined if invalid, expired or another kind. */
    async open<T>(
        purpose: SealPurpose,
        sealed: string
    ): Promise<T | undefined> {
        try {
            const { payload } = await jwtDecrypt(sealed, this.key, {
                issuer: this.issuer,
                audience: purpose,
                keyManagementAlgorithms: ["dir"],
                contentEncryptionAlgorithms: ["A256GCM"]
            });
            return payload as T;
        } catch {
            return undefined;
        }
    }
}
