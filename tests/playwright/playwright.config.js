// @ts-check
const { defineConfig, devices } = require('@playwright/test');
const { config } = require('./fixtures/config');

/**
 * The tests share one REDCap server and change system-wide module settings, so they
 * run one at a time, in file-name order (01-..., 02-...).
 * See README.md in this directory for how to run them.
 */
module.exports = defineConfig({
    testDir: './e2e',
    globalSetup: require.resolve('./global-setup'),
    fullyParallel: false,
    workers: 1,
    forbidOnly: !!process.env.CI,
    retries: process.env.CI ? 1 : 0,
    timeout: 120000,
    expect: { timeout: 15000 },
    outputDir: config.outputDir,
    reporter: process.env.CI
        ? [['github'], ['list'], ['html', { open: 'never', outputFolder: config.reportDir }]]
        : [['list'], ['html', { open: 'never', outputFolder: config.reportDir }]],
    use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1440, height: 900 },
        actionTimeout: 20000,
        navigationTimeout: 45000,
        // A screenshot of the final state of every test, plus the step screenshots the
        // tests take themselves with snap() (see fixtures/test.js). No video.
        screenshot: 'on',
        video: 'off',
        trace: 'retain-on-failure',
    },
    projects: [
        { name: 'chromium' },
    ],
});
