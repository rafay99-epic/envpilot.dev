import { nodeConfig } from "@envpilot/eslint-config/node";

export default [
  ...nodeConfig,
  {
    files: ["src/**/*.{ts,tsx}"],
    ignores: ["src/lib/prompt.ts"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          name: "inquirer",
          message:
            "Use ask() from lib/prompt: it never hangs without a terminal.",
        },
      ],
    },
  },
];
