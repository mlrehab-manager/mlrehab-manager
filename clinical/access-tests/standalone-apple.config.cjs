const { defineConfig } = require("@playwright/test");
const apple = require("./apple.config.cjs");
const standalone = require("./standalone.config.cjs");
module.exports = defineConfig({
  ...apple,
  webServer: standalone.webServer,
  grep: /(database snapshot downloads encrypted|private agenda books|clinical record details|monthly billing|weekly calendar has|agenda patient search|patient birth date|the entire compact week fits|visit colours|browser patient tab keeps the directory|browser patient tabs all clear|calendar browser tab|consent document|consent drafts|consent uncertain|independent practice configuration|password recovery|patient contact|hourly appointments|stored long and half-hour|several stored appointments)/,
});
