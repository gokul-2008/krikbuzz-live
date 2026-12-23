import { expect, test } from '@playwright/test';

test.describe('Stage 8.6.2: Mobile, Desktop & Accessibility Verification', () => {
  test('mobile 390x844 layout, overflow, tab navigation, keyboard focus, labels, and screenshot', async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    const failedRequests: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        consoleErrors.push(msg.text());
      }
    });
    page.on('pageerror', (err) => {
      pageErrors.push(err.message);
    });
    page.on('response', (res) => {
      if (res.status() >= 400) {
        failedRequests.push(`${res.status()} ${res.url()}`);
      }
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/', { waitUntil: 'domcontentloaded' });

    await expect(page.locator('h1')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('Stream Connected')).toBeVisible({ timeout: 15_000 });

    const initialOverflow = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(initialOverflow.scrollWidth).toBeLessThanOrEqual(initialOverflow.clientWidth);

    const tablist = page.getByRole('tablist', { name: 'Match centre sections' });
    await expect(tablist).toBeVisible();

    const tabLabels = ['All', 'Feed', 'Predict', 'Chat', 'Ask AI'];
    for (const label of tabLabels) {
      await expect(tablist.getByRole('tab', { name: label })).toBeVisible();
    }

    // Keyboard navigation: focus All tab -> ArrowRight -> End -> Home -> ArrowLeft
    const allTab = tablist.getByRole('tab', { name: 'All' });
    const feedTab = tablist.getByRole('tab', { name: 'Feed' });
    const askTab = tablist.getByRole('tab', { name: 'Ask AI' });

    await allTab.focus();
    await expect(allTab).toHaveAttribute('aria-selected', 'true');

    await page.keyboard.press('ArrowRight');
    await expect(feedTab).toHaveAttribute('aria-selected', 'true');
    await expect(feedTab).toBeFocused();

    const focusStyle = await feedTab.evaluate((el) => {
      const style = window.getComputedStyle(el);
      return {
        boxShadow: style.boxShadow,
        outlineStyle: style.outlineStyle,
        outlineWidth: style.outlineWidth,
      };
    });
    expect(focusStyle.boxShadow !== 'none' || focusStyle.outlineWidth !== '0px').toBe(true);

    await page.keyboard.press('End');
    await expect(askTab).toHaveAttribute('aria-selected', 'true');
    await expect(askTab).toBeFocused();

    await page.keyboard.press('Home');
    await expect(allTab).toHaveAttribute('aria-selected', 'true');
    await expect(allTab).toBeFocused();

    await page.keyboard.press('ArrowLeft');
    await expect(askTab).toHaveAttribute('aria-selected', 'true');

    // Switch across all 5 tabs and verify panel visibility + zero horizontal overflow
    const tabChecks: Array<{ tab: string; heading: string }> = [
      { tab: 'Feed', heading: 'Ball-by-Ball Commentary' },
      { tab: 'Predict', heading: 'Next-Over Prediction' },
      { tab: 'Chat', heading: 'Live Fan Chat' },
      { tab: 'Ask AI', heading: 'Ask the Match (Grounded AI)' },
      { tab: 'All', heading: 'Ball-by-Ball Commentary' },
    ];

    for (const check of tabChecks) {
      await tablist.getByRole('tab', { name: check.tab }).click();
      await expect(page.getByRole('heading', { name: check.heading })).toBeVisible();
      const dims = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        clientWidth: document.documentElement.clientWidth,
      }));
      expect(dims.scrollWidth).toBeLessThanOrEqual(dims.clientWidth);
    }

    // Verify all visible buttons have accessible names
    const unnamedButtons = await page.evaluate(() => {
      const buttons = Array.from(document.querySelectorAll('button'));
      return buttons
        .filter((btn) => {
          const style = window.getComputedStyle(btn);
          return style.display !== 'none' && style.visibility !== 'hidden' && btn.offsetParent !== null;
        })
        .filter((btn) => {
          const text = btn.textContent?.trim() ?? '';
          const aria = btn.getAttribute('aria-label')?.trim() ?? '';
          return text.length === 0 && aria.length === 0;
        }).length;
    });
    expect(unnamedButtons).toBe(0);

    // Open AuthModal briefly to verify input labels & Escape close (no submission)
    await page.getByRole('button', { name: 'Log in', exact: true }).click();
    await expect(page.getByRole('dialog')).toBeVisible();
    await expect(page.getByLabel('Email Address', { exact: true })).toBeVisible();
    await expect(page.getByLabel('Password', { exact: true })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();

    await page.screenshot({ path: 'test-results/mobile-390x844.png', fullPage: false });

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    expect(failedRequests).toEqual([]);
  });

  test('desktop 1280x800 two-column layout, hidden mobile tablist, no overflow, and screenshot', async ({
    page,
  }) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];

    page.on('console', (msg) => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/', { waitUntil: 'domcontentloaded' });

    await expect(page.locator('h1')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole('tablist', { name: 'Match centre sections' })).toBeHidden();
    await expect(page.getByRole('heading', { name: 'Ball-by-Ball Commentary' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Next-Over Prediction' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'Live Fan Chat' })).toBeVisible();

    const dims = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      clientWidth: document.documentElement.clientWidth,
    }));
    expect(dims.scrollWidth).toBeLessThanOrEqual(dims.clientWidth);

    await page.screenshot({ path: 'test-results/desktop-1280x800.png', fullPage: false });

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('displays retryable error state cleanly when matches API fails', async ({ page }) => {
    await page.route('**/api/matches', async (route) => {
      await route.fulfill({
        status: 500,
        contentType: 'application/json',
        body: JSON.stringify({ error: 'Simulated server failure' }),
      });
    });

    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto('/', { waitUntil: 'domcontentloaded' });

    await expect(page.getByRole('alert')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByRole('button', { name: /Retry/i })).toBeVisible();
  });
});
