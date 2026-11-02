const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

// An age key for the tests of `secrets` (sops): set here, in the process running Jest,
// because the tests see a copy of process.env, not the one of the sops they run. It also
// keeps the keys of the developer out of the tests.
module.exports = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cdk8s-gitops-age-"));
  const keyFile = path.join(dir, "keys.txt");
  execFileSync("age-keygen", ["-o", keyFile], { stdio: "ignore" });
  process.env.SOPS_AGE_KEY_FILE = keyFile;
  // no other key sops would try: SOPS_AGE_KEY, ~/.ssh/id_ed25519 (an ssh-ed25519 recipient)
  delete process.env.SOPS_AGE_KEY;
  delete process.env.SOPS_AGE_KEY_CMD;
};
