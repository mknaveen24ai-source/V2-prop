import workspaceConfig from "../../eslint.config.mjs";

export default [
  ...workspaceConfig,
  {
    files: ["src/**/*.ts", "src/**/*.tsx"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          patterns: [
            {
              regex: "^@propfirm/(?!ui(?:/|$)|shared/observability$)",
              message:
                "Marketing may only use the shared UI public exports and the browser-safe PII scrubber.",
            },
            {
              group: ["@propfirm/*/src/**", "**/apps/**", "**/packages/**", "**/api-client*"],
              message: "Use public UI exports; application and private package source is isolated.",
            },
          ],
        },
      ],
      "no-restricted-globals": ["error", "fetch", "WebSocket", "XMLHttpRequest", "EventSource"],
    },
  },
];
