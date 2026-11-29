module.exports = {
    // parser: `@babel/eslint-parser`,
    parserOptions: {
        requireConfigFile: false,
        ecmaFeatures: {
            experimentalDecorators: true
        },
        ecmaVersion: "latest",
        sourceType: "module"
    },
    plugins: ["file-progress"],
    // Formatting is Prettier's job (.prettierrc, the pre-commit hook and the CI
    // format job); "prettier" (eslint-config-prettier) comes last so it turns
    // off the style rules of the configs before it.
    extends: ["eslint:recommended", "google", "prettier"],
    rules: {
        "no-use-before-define": "off",
        "@typescript-eslint/explicit-function-return-type": "warn",
        "@typescript-eslint/no-use-before-define": ["error"],
        // "react/jsx-filename-extension": ["warn", { extensions: [".tsx"] }],
        "file-progress/activate": 1,
        "quotes": [2, "double", { avoidEscape: true }],
        "curly": [2, "all"],
        "new-cap": "off",
        "require-jsdoc": "off",
        "no-unused-expressions": "off",
        "camelcase": "off",
        "no-invalid-this": "off"
    },
    env: {
        es6: true,
        node: true,
        jest: true
    },
    ignorePatterns: ["**/reports", "**/dist", "**/coverage,**/*/*.js"],
    overrides: [
        {
            files: ["*.ts", "*.tsx"],
            parser: "@typescript-eslint/parser",
            plugins: ["@typescript-eslint/eslint-plugin"],
            extends: ["plugin:@typescript-eslint/recommended"],
            rules: {
                "valid-jsdoc": [
                    "error",
                    {
                        requireParamType: false,
                        requireReturnType: false,
                        prefer: {
                            arg: "param",
                            argument: "param",
                            class: "constructor",
                            return: "return",
                            virtual: "abstract"
                        }
                    }
                ],
                "@typescript-eslint/explicit-function-return-type": ["warn"],
                "@typescript-eslint/no-non-null-assertion": ["off"],
                // Formatting; Prettier owns it.
                "@typescript-eslint/no-extra-semi": ["off"]
            }
        },
        {
            files: [
                "**/common/**/*.ts",
                "**/bin/**/*.ts",
                "**/api/**/*.ts",
                "**/medusa-js/**/resources/**/*.ts"
            ],
            rules: {
                "valid-jsdoc": ["off"]
            }
        },
        {
            // Medusa JS client
            files: ["**/medusa-js/**/resources/**/*.ts"],
            rules: {
                "valid-jsdoc": ["off"]
            }
        },
        {
            files: ["**/api/**/*.ts"],
            rules: {
                "valid-jsdoc": ["off"],
                "@typescript-eslint/explicit-function-return-type": ["off"],
                "@typescript-eslint/no-var-requires": ["off"]
            }
        }
    ]
};
