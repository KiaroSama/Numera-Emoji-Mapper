import cloudflare from "@cloudflare/oxlint-config";
import { defineConfig } from "oxlint";

export default defineConfig({
    extends: [cloudflare],
    env: cloudflare.env,
    ignorePatterns: [...(cloudflare.ignorePatterns ?? []), "dist/**", ".wrangler/**"],
    options: {
        // TypeScript compilation is enforced separately by `tsc --noEmit` and `tsc -p tsconfig.workerd.json --noEmit`.
        typeCheck: false,
    },
    rules: {
        // Workers Logs consumes structured console.log output directly.
        "eslint/no-console": "off",
        // Cloudflare Worker / Telegram payloads are validated with runtime isRecord guards.
        "quality/no-unsafe-dictionary-type": "off",
        "typescript/no-unsafe-type-assertion": "off",
    },
    overrides: [
        {
            // Vitest/node:test fixtures mock ExecutionContext/D1Database and assert on JSON bodies.
            files: ["test/**"],
            rules: {
                "eslint/no-misleading-character-class": "off",
                "quality/no-array-filter-map": "off",
                "quality/no-chained-type-assertions": "off",
                "quality/no-unknown-returns": "off",
                "typescript/consistent-type-imports": "off",
                "typescript/no-floating-promises": "off",
                "typescript/no-misused-promises": "off",
                "typescript/no-non-null-assertion": "off",
                "typescript/no-unnecessary-type-assertion": "off",
                "typescript/no-unsafe-assignment": "off",
                "typescript/no-unsafe-call": "off",
                "typescript/no-unsafe-member-access": "off",
                "typescript/no-unsafe-return": "off",
                "typescript/use-unknown-in-catch-callback-variable": "off",
                "unicorn/consistent-function-scoping": "off",
            },
        },
    ],
});
