# REDCap-PRO end-to-end tests

Playwright tests that drive REDCap-PRO in a real browser against a real REDCap server.
GitHub Actions runs them against three REDCap versions: `test-dev.yml`, `test-standard.yml` and
`test-lts.yml` in `.github/workflows` each call `redcap-tests.yml`, which runs the PHPUnit
unit tests and then this suite. This page explains how the suite is put together and how to
run it yourself.

## What the tests need

- **A disposable REDCap server.** The tests create projects and participants and change
  REDCap-PRO's system settings. Use the
  [redcap-docker testing container](https://github.com/AndrewPoppe/redcap-docker/tree/main/testing_container),
  never a server that holds real data.
- **The users that container creates**: `admin` (administrator) and `alice`, `bob`, `carol`,
  `dan`, all with the password `password`.
- **Mailpit**, catching every email REDCap sends. The tests read account links, password
  reset links and MFA codes from Mailpit's API. `tests/docker/docker-compose.mailpit.yml`
  adds Mailpit to the testing container.
- This module in REDCap's `modules` directory (for example as `redcap_pro_v99`). The tests
  enable it themselves.

## Running locally

```bash
# 1. Start REDCap (in redcap-docker/testing_container, with a REDCap zip unpacked into data/)
docker compose -f docker-compose.yaml -f <this repo>/tests/docker/docker-compose.mailpit.yml up -d --wait

# 2. Put the module in data/redcap/modules/redcap_pro_v99

# 3. Run the tests
cd tests/playwright
npm ci
npx playwright install chromium
npx playwright test                    # everything
npx playwright test e2e/02-*.spec.js   # one file
npx playwright show-report             # screenshots, steps and traces of the last run
```

A full run takes about 40-45 minutes. Each test may take up to 120 s. In GitHub Actions the
job has a 90-minute limit, and Playwright stops itself after 60 minutes so that the report is
still written and uploaded.

Settings come from environment variables (defaults in `fixtures/config.js`):

| Variable | Default | Meaning |
| --- | --- | --- |
| `REDCAP_URL` | `http://localhost` | REDCap webroot |
| `REDCAP_VERSION` | read from the home page | e.g. `17.6.7` |
| `MAILPIT_URL` | `http://localhost:8025` | Mailpit web/API address |
| `MODULE_PREFIX` | `redcap_pro` | External module prefix (directory name without the version) |
| `RUN_NAME` | (none) | Label that keeps the results of simultaneous runs against different servers apart |

## Layout

| Path | Contents |
| --- | --- |
| `e2e/NN-*.spec.js` | The tests, one file per feature area, run in file-name order |
| `global-setup.js` | Runs once: logs the REDCap users in, creates an API token for `admin`, enables the module system-wide |
| `fixtures/test.js` | The `test` object the specs use: `adminPage`, `userPage()`, `participantPage`, `mail`, `snap()` |
| `fixtures/redcap.js` | REDCap helpers: API client, module enabling and settings, URLs, `asAdmin()` for `beforeAll` hooks, logging in again when a saved session has expired |
| `fixtures/rcpro.js` | REDCap-PRO helpers: test project, register/enroll, passwords, survey login |
| `fixtures/mailpit.js` | Reads the emails REDCap-PRO sends |
| `fixtures/totp.js` | Authenticator-app codes for the MFA tests (the dev dependencies `jsqr` and `pngjs` read the QR code in `07-mfa-authenticator`) |
| `data_files/REDCapPRO_TestProject.xml` | The REDCap project every spec starts from |

## Conventions

- Each spec file creates its own REDCap project (`createTestProject()`), so files do not
  depend on each other and can be run alone.
- Participants get unique `@example.org` addresses (`uniqueEmail()`).
- A spec that changes a system-wide module setting puts it back when it is done.
- Participants use their own browser context (`participantPage`): REDCap-PRO ends a
  participant's session when a REDCap user is logged in in the same browser, and the
  other way round.
- `snap(page, 'label')` stores a screenshot in the report. Every test also gets a
  screenshot of its final state. Video is off.

## Known module bugs

Tests that describe the correct behaviour of a module bug that has not been fixed yet do not
fail the run:

- in the end-to-end tests they are `test.fixme(...)`, which Playwright reports as skipped
  without running them;
- in the unit tests they start with `$this->markTestIncomplete(...)`.

Each one says what is wrong: the comment (or the markTestIncomplete message) starts with
`Module bug:` and names the module source file and line, followed by what should happen and
what happens instead. `grep -rn 'Module bug:' tests` lists them all.

When a bug is fixed, change its `test.fixme` to `test` (or remove the markTestIncomplete
call) and check that the test now passes. Nothing turns red by itself when a bug is fixed,
and the line numbers in the comments go stale as the module changes.

## Unit tests

The PHPUnit tests are `tests/*Test.php` (they must sit directly in `tests/`), configured by
`phpunit.xml` at the module root. They use the External Module Framework's test base class
and run inside REDCap with the PHPUnit that REDCap bundles; every test runs in a database
transaction that is rolled back afterwards. `redcap-tests.yml` runs them in the REDCap
container before the end-to-end tests. To run them yourself against the testing container:

```bash
docker compose exec -T redcap php /var/www/html/redcap_v<version>/UnitTests/vendor/bin/phpunit \
    -c /var/www/html/modules/redcap_pro_v99/phpunit.xml --testdox
```
