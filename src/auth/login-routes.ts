import express, {
    Router,
    type Request,
    type RequestHandler,
    type Response
} from "express";
import { ipKeyGenerator, rateLimit } from "express-rate-limit";
import { sendExpiredPage, sendLoginPage, type LoginPage } from "./login-page";
import { MedusaAuthError, type MedusaAuth } from "./medusa-auth";
import type { LoginRequest, MedusaOAuthProvider } from "./provider";
import type { Sealer } from "./sealer";

interface MfaTransaction {
    request: LoginRequest;
    /** Medusa's temporary token, only good for answering the challenge. */
    token: string;
    challengeId: string;
    /** Whose password was accepted, as counted by the limits. */
    account: string;
    methods: string[];
}

const MFA_SECONDS = 5 * 60;
const LIMIT_WINDOW_MS = 15 * 60 * 1000;
const LIMIT_MESSAGE = "Too many sign-in attempts. Try again in 15 minutes.";

/** Limits failed guesses at one target. Successful sign-ins do not count. */
function limitFailures(
    limit: number,
    key: (req: Request, res: Response) => string
): RequestHandler {
    return rateLimit({
        windowMs: LIMIT_WINDOW_MS,
        limit,
        standardHeaders: true,
        legacyHeaders: false,
        message: LIMIT_MESSAGE,
        skipSuccessfulRequests: true,
        keyGenerator: key
    });
}

const accountOf = (req: Request): string =>
    field(req, "email").trim().toLowerCase();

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
            windowMs: LIMIT_WINDOW_MS,
            limit: 20,
            standardHeaders: true,
            legacyHeaders: false,
            message: LIMIT_MESSAGE
        }),
        express.urlencoded({ extended: false })
    );

    /**
     * Opens the page's sealed state before anything is counted, so that limits
     * use its verified content and requests without a real page cost nobody an
     * attempt.
     */
    const opening =
        (purpose: "login" | "mfa"): RequestHandler =>
        async (req, res, next) => {
            const opened = await sealer.open(
                purpose,
                field(req, "transaction")
            );
            if (!opened) return sendExpiredPage(res);
            res.locals.opened = opened;
            next();
        };

    // The tight limit includes the address, so a stranger cannot lock someone
    // out. The wide one slows guessing spread over many addresses.
    const perAccountAndAddress = limitFailures(
        10,
        (req) => `${ipKeyGenerator(req.ip ?? "")} ${accountOf(req)}`
    );
    const perAccount = limitFailures(100, accountOf);
    const perChallenge = limitFailures(
        5,
        (_req, res) => (res.locals.opened as MfaTransaction).challengeId
    );

    // Each accepted password starts a new challenge, so also count across them.
    // Only someone with the password gets here, so this cannot lock out others.
    const codesPerAccount = limitFailures(
        10,
        (_req, res) => (res.locals.opened as MfaTransaction).account
    );

    router.post(
        "/password",
        opening("login"),
        perAccountAndAddress,
        perAccount,
        async (req, res) => {
            const transaction = field(req, "transaction");
            const email = field(req, "email");
            const request = res.locals.opened as LoginRequest;

            const page: LoginPage = {
                step: "password",
                request,
                transaction,
                email
            };
            await showingErrors(res, page, async () => {
                const result = await medusa.signIn(
                    email,
                    field(req, "password")
                );
                if (result.status === "signed-in") {
                    return finish(res, provider, request, result.token);
                }
                const { id, methods } = result.challenge;
                const next: MfaTransaction = {
                    request,
                    token: result.token,
                    challengeId: id,
                    account: accountOf(req),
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
        }
    );

    router.post(
        "/mfa",
        opening("mfa"),
        perChallenge,
        codesPerAccount,
        async (req, res) => {
            const transaction = field(req, "transaction");
            const mfa = res.locals.opened as MfaTransaction;

            const { request, methods } = mfa;
            const page: LoginPage = {
                step: "mfa",
                request,
                transaction,
                methods
            };
            await showingErrors(res, page, async () => {
                const token = await medusa.verifyMfa(
                    mfa.token,
                    mfa.challengeId,
                    field(req, "method"),
                    field(req, "code").trim()
                );
                finish(res, provider, request, token);
            });
        }
    );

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
