// What a command says as it goes (a file vendored, a secret encrypted), for whoever runs it: the
// CLI shows it on the console, a script or a test keeps it. A module of logic writes to the
// Reporter it is given, never to the console itself (AGENTS.md, the rule no-console of ESLint).

export interface Reporter {
  // what was done
  info(message: string): void;
  // what was done but needs a look (a file kept, a source skipped)
  warn(message: string): void;
}

// The console: stdout for the information, stderr for the warnings
export const CONSOLE: Reporter = {
  info: (message) => console.log(message),
  warn: (message) => console.warn(message)
};

// A Reporter keeping what is said, for a test or a script that prints it later
export function collectingReporter(): Reporter & { readonly lines: string[] } {
  const lines: string[] = [];
  return {
    lines,
    info: (message) => lines.push(message),
    warn: (message) => lines.push(message)
  };
}
