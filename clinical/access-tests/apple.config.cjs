const { defineConfig, devices } = require("@playwright/test");
const base = require("./playwright.config.cjs");

// WebKit checks complement the full suite. Real iPad/macOS acceptance remains separate.
module.exports = defineConfig({
  ...base,
  grep: /(database snapshot downloads encrypted|private agenda books|clinical record details|monthly billing|weekly calendar has|agenda patient search|patient birth date|the entire compact week fits|visit colours|browser patient tab keeps the directory|browser patient tabs all clear|calendar browser tab|consent document|consent drafts|consent uncertain)/,
  use: { ...base.use, browserName: "webkit", launchOptions: {} },
  projects: [
    {
      name: "Safari-iPad",
      use: {
        ...devices["iPad Pro 11"],
        viewport: { width: 820, height: 1180 },
      },
    },
    {
      name: "Safari-Mac",
      use: {
        ...devices["Desktop Safari"],
        viewport: { width: 1440, height: 900 },
      },
    },
  ],
});
