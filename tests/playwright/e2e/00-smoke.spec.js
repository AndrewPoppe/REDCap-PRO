// @ts-check
const { test, expect } = require('../fixtures/test');
const { versionUrl } = require('../fixtures/redcap');

test('REDCap-PRO is enabled system-wide', async ({ adminPage, snap }) => {
    await adminPage.goto(versionUrl('ExternalModules/manager/control_center.php'));
    await expect(adminPage.locator('#external-modules-enabled tr[data-module="redcap_pro"]')).toBeVisible();
    await snap(adminPage, 'module enabled');
});
