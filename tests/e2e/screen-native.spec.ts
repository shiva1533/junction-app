import { chromium, expect, test } from '@playwright/test';

test('native Chromium tab capture returns a live display track', async ({}, info) => {
  test.skip(process.env.TEST_SCREEN_NATIVE !== '1' || info.project.name !== 'desktop',
    'Enable a desktop browser picker run with TEST_SCREEN_NATIVE=1.');
  test.setTimeout(25_000);
  const browser = await chromium.launch({ executablePath: process.env.TEST_CHROMIUM_EXECUTABLE,
    args: ['--auto-select-tab-capture-source-by-title=Junction Screen Capture Source'] });
  try {
    const context = await browser.newContext();
    await context.route('https://junction-screen.example/**', route => route.fulfill({
      contentType: 'text/html', body: route.request().url().endsWith('/source')
        ? '<title>Junction Screen Capture Source</title><h1>Screen capture reference</h1>'
        : '<title>Junction Screen Presenter</title><button>Choose display</button>',
    }));
    const source = await context.newPage();
    await source.goto('https://junction-screen.example/source');
    const presenter = await context.newPage();
    await presenter.goto('https://junction-screen.example/');
    await presenter.evaluate(() => {
      document.querySelector('button')!.onclick = async () => {
        try {
          const stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
          const track = stream.getVideoTracks()[0];
          document.body.dataset.result = track?.readyState ?? 'missing video';
          stream.getTracks().forEach(item => item.stop());
        } catch (error) {
          document.body.dataset.result = error instanceof Error ? error.name : 'unsupported';
        }
      };
    });
    await presenter.getByRole('button', { name: 'Choose display' }).click();
    await expect(presenter.locator('body')).toHaveAttribute('data-result', 'live', { timeout: 12000 });
  } finally { await browser.close(); }
});
