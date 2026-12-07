const fs = require("fs");
const path = require("path");

// Deletes the age key of global-setup.js
module.exports = () => {
  fs.rmSync(path.dirname(process.env.SOPS_AGE_KEY_FILE), { recursive: true, force: true });
};
