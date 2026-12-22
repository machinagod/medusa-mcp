import express, { Router, type Request, type Response } from "express";
import { rateLimit } from "express-rate-limit";
import { sendExpiredPage, sendLoginPage, type LoginPage } from "./login-page";
import { MedusaAuthError, type MedusaAuth } from "./medusa-auth";
import type { LoginRequest, MedusaOAuthProvider } from "./provider";
import type { Sealer } from "./sealer";

interface MfaTransaction {
    request: LoginRequest;
    /** Medusa's temporary token, only good for answering the challenge. */
    token: string;
    challengeId: string;
    methods: string[];
}

const MFA_SECONDS = 5 * 60;

export interface LoginRoutesOptions {
    sealer: Sealer;
    medusa: MedusaAuth;
    provider: MedusaOAuthProvider;
}

/** Form targets of the sign-in page: the password, then any two-step code. */
export function loginRoutes(options: LoginRoutesOptions): Router {
    const { sealer, medusa, provider } = options;
    const router = Router();
    router.use(
        rateLimit({
            windowMs: 15 * 60 * 1000,
            limit: 20,
            standardHeaders: true,
            legacyHeaders: false,
            message: "Too many sign-in attempts. Try again in 15 minutes."
        }),
        express.urlencoded({ extended: false })
    );

    router.post("/password", async (req, res) => {
        const transaction = field(req, "transaction");
        const email = field(req, "email");
        const request = await sealer.open<LoginRequest>("login", transaction);
        if (!request) return sendExpiredPage(res);

        const page: LoginPage = {
            step: "password",
            request,
            transaction,
            email
        };
        await showingErrors(res, page, async () => {
            const result = await medusa.signIn(email, field(req, "password"));
            if (result.status === "signed-in") {
                return finish(res, provider, request, result.token);
            }
            const { id, methods } = result.challenge;
            const next: MfaTransaction = {
                request,
                token: result.token,
                challengeId: id,
                methods
            };
            sendLoginPage(res, {
                step: "mfa",
                request,
                methods,
                transaction: await sealer.seal(
                    "mfa",
                    { ...next },
                    Math.floor(Date.now() / 1000) + MFA_SECONDS
                )
            });
        });
    });

    router.post("/mfa", async (req, res) => {
        const transaction = field(req, "transaction");
        const mfa = await sealer.open<MfaTransaction>("mfa", transaction);
        if (!mfa) return sendExpiredPage(res);

        const { request, methods } = mfa;
        const page: LoginPage = { step: "mfa", request, transaction, methods };
        await showingErrors(res, page, async () => {
            const token = await medusa.verifyMfa(
                mfa.token,
                mfa.challengeId,
                field(req, "method"),
                field(req, "code").trim()
            );
            finish(res, provider, request, token);
        });
    });

    return router;
}

function finish(
    res: Response,
    provider: MedusaOAuthProvider,
    request: LoginRequest,
    token: string
): void {
    res.set("Cache-Control", "no-store").redirect(
        303,
        provider.completeLogin(request, token)
    );
}

/** Show the form again, with the reason, when a step fails. */
async function showingErrors(
    res: Response,
    page: LoginPage,
    step: () => Promise<void>
): Promise<void> {
    try {
        await step();
    } catch (error) {
        const refused = error instanceof MedusaAuthError;
        if (!refused) console.error("[mcp] sign-in error:", error);
        sendLoginPage(res, {
            ...page,
            error: refused
                ? error.message
                : "Could not reach Medusa. Try again in a moment."
        });
    }
}

function field(req: Request, name: string): string {
    const value: unknown = req.body?.[name];
    return typeof value === "string" ? value : "";
}
