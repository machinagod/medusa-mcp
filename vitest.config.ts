import { defineConfig } from "vitest/config";

export default defineConfig({
    test: {
        // Only our unit tests — the repo's test-server/ holds pre-existing
        // jest integration specs that aren't part of this harness.
        include: ["tests/**/*.test.ts"],
        coverage: {
            provider: "v8",
            // The units we unit-test: the discovery tool builder, the
            // auto-discovery harness, the HTTP transport, sign-in, and the admin
            // session, service and tool bootstrap (against a stubbed SDK).
            include: [
                "src/auth/**",
                "src/server.ts",
                "src/services/admin-session.ts",
                "src/services/competitor-discovery.ts",
                "src/services/medusa-admin.ts",
                "src/services/medusa-store.ts",
                "src/services/content-review.ts",
                "src/services/product-documents.ts",
                "src/services/product-images.ts",
                "src/services/store-activity.ts",
                "src/services/store-extensions.ts",
                "src/tools/**",
                "src/utils/openapi-*.ts",
                "src/utils/tool-helpers.ts",
                "src/http.ts"
            ],
            reporter: ["text", "lcov"],
            thresholds: {
                lines: 90,
                functions: 90,
                branches: 75,
                statements: 90
            }
        }
    }
});
