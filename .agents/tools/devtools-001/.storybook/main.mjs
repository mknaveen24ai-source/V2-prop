import tailwindcss from "@tailwindcss/vite";
export default {
  stories: ["../*.stories.jsx"],
  framework: { name: "@storybook/react-vite", options: {} },
  core: { disableTelemetry: true },
  async viteFinal(config) {
    config.plugins ??= [];
    config.plugins.push(tailwindcss());
    config.resolve ??= {};
    config.resolve.dedupe = ["react", "react-dom"];
    return config;
  },
};
