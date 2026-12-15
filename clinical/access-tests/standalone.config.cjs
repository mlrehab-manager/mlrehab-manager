const { defineConfig } = require("@playwright/test");
const base = require("./playwright.config.cjs");
module.exports = defineConfig({
  ...base,
  webServer: {
    ...base.webServer,
    command: "python3 -m http.server 4180 --directory clinical/standalone-dist",
  },
});
