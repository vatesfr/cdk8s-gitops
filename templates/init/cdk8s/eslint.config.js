const js = require("@eslint/js");
const tseslint = require("typescript-eslint");

module.exports = tseslint.config(
  js.configs.recommended,
  ...tseslint.configs.recommended,
  // alone in its object: ignored by every other one (the generated types of src/imports/)
  { ignores: ["lib/", "node_modules/", "src/imports/"] },
  {
    rules: {
      "@typescript-eslint/no-explicit-any": "off"
    }
  }
);
