# REDCap-PRO end-to-end tests

Playwright tests that drive REDCap-PRO in a real browser against a real REDCap server.
GitHub Actions runs them against three REDCap versions (see `.github/workflows/redcap-tests.yml`);
this page explains how the suite is put together and how to run it yourself.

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

Settings come from environment variables (defaults in `fixtures/config.js`):

| Variable | Default | Meaning |
| --- | --- | --- |
| `REDCAP_URL` | `http://localhost` | REDCap webroot |
| `REDCAP_VERSION` | read from the home page | e.g. `17.6.7` |
| `MAILPIT_URL` | `http://localhost:8025` | Mailpit web/API address |
| `RUN_NAME` | (none) | Label that keeps the results of simultaneous runs against different servers apart |

## Layout

| Path | Contents |
| --- | --- |
| `e2e/NN-*.spec.js` | The tests, one file per feature area, run in file-name order |
| `global-setup.js` | Runs once: logs the REDCap users in, creates an API token for `admin`, enables the module system-wide |
| `fixtures/test.js` | The `test` object the specs use: `adminPage`, `userPage()`, `participantPage`, `mail`, `snap()` |
| `fixtures/redcap.js` | REDCap helpers: API client, module enabling and settings, URLs |
| `fixtures/rcpro.js` | REDCap-PRO helpers: test project, register/enroll, passwords, survey login |
| `fixtures/mailpit.js` | Reads the emails REDCap-PRO sends |
| `fixtures/totp.js` | Authenticator-app codes for the MFA tests |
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
