/**
 * Bun's test runner discovers *.spec.ts files too. The Playwright CLI passes
 * its own path in argv, so only register Playwright tests during a Playwright run.
 */
export const IS_PLAYWRIGHT_RUN = process.argv.some((arg) => /playwright/i.test(arg));
