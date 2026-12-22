import { createHash } from "node:crypto";
import type { Response } from "express";
import type { LoginRequest } from "./provider";

export interface LoginPage {
    step: "password" | "mfa";
    request: Pick<LoginRequest, "clientName" | "redirectUri">;
    /** Sealed state that comes back with the form. */
    transaction: string;
    /** Two-step methods Medusa offers. */
    methods?: string[];
    email?: string;
    error?: string;
}

const STYLE = `
:root{color-scheme:light dark;--bg:#f4f4f5;--card:#fff;--text:#18181b;--muted:#52525b;--line:#a1a1aa;--error:#b91c1c}
@media(prefers-color-scheme:dark){:root{--bg:#18181b;--card:#27272a;--text:#fafafa;--muted:#d4d4d8;--line:#71717a;--error:#fca5a5}}
*{box-sizing:border-box}
body{margin:0;min-height:100vh;display:grid;place-items:center;padding:16px;background:var(--bg);color:var(--text);font:16px/1.5 system-ui,sans-serif}
main{width:100%;max-width:400px;padding:32px;background:var(--card);border-radius:12px}
h1{margin:0 0 8px;font-size:22px}
p{margin:0 0 20px;color:var(--muted);overflow-wrap:anywhere}
label{display:block;margin:0 0 16px;font-weight:500}
input,select,button{display:block;width:100%;min-height:44px;margin-top:4px;padding:8px 12px;font:inherit;border:1px solid var(--line);border-radius:8px;background:transparent;color:inherit}
button{margin-top:8px;background:var(--text);color:var(--card);font-weight:600;cursor:pointer}
.error{color:var(--error)}`;

const STYLE_HASH = createHash("sha256").update(STYLE).digest("base64");

const METHOD_LABELS: Record<string, string> = {
    totp: "Authenticator app",
    recovery_code: "Recovery code"
};

export function sendLoginPage(res: Response, page: LoginPage): void {
    const callback = new URL(page.request.redirectUri);
    res.status(page.error ? 401 : 200)
        .set({
            // form-action also covers the redirect that follows the form.
            "Content-Security-Policy": [
                "default-src 'none'",
                `style-src 'sha256-${STYLE_HASH}'`,
                `form-action 'self' ${callback.origin}`,
                "frame-ancestors 'none'",
                "base-uri 'none'"
            ].join("; "),
            "Cache-Control": "no-store",
            "Referrer-Policy": "no-referrer",
            "X-Content-Type-Options": "nosniff"
        })
        .type("html")
        .send(renderPage(page, callback.host));
}

/** For a sign-in that cannot continue, such as an expired page. */
export function sendExpiredPage(res: Response): void {
    res.status(400)
        .set("Cache-Control", "no-store")
        .type("text")
        .send("This sign-in has expired. Go back to your app and try again.");
}

function renderPage(page: LoginPage, callbackHost: string): string {
    const { step, request, transaction, error } = page;
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>Sign in to Medusa</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<h1>Sign in to Medusa</h1>
<p><strong>${escapeHtml(request.clientName)}</strong> will be able to view and change your store as you. You will return to ${escapeHtml(callbackHost)}.</p>
${error ? `<p class="error" role="alert">${escapeHtml(error)}</p>` : ""}
<form method="post" action="/login/${step}">
<input type="hidden" name="transaction" value="${escapeHtml(transaction)}">
${step === "password" ? passwordFields(page) : mfaFields(page)}
<button type="submit">Sign in</button>
</form>
</main>
</body>
</html>`;
}

function passwordFields({ email = "" }: LoginPage): string {
    return `<label>Email<input type="email" name="email" value="${escapeHtml(email)}" autocomplete="username" required autofocus></label>
<label>Password<input type="password" name="password" autocomplete="current-password" required></label>`;
}

function mfaFields({ methods = [] }: LoginPage): string {
    const options = methods.map(
        (method) =>
            `<option value="${escapeHtml(method)}">${escapeHtml(METHOD_LABELS[method] ?? method)}</option>`
    );
    return `<label>Verify with<select name="method">${options.join("")}</select></label>
<label>Code<input name="code" autocomplete="one-time-code" required autofocus></label>`;
}

function escapeHtml(value: string): string {
    return value.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}
