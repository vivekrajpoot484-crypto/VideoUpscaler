const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    headless: false,
    args: ['--autoplay-policy=no-user-gesture-required'],
  });
  const page = await browser.newPage();
  page.on('console', (m) => console.log('PAGE:', m.text()));
  page.on('pageerror', (e) => console.log('ERR', e.message));
  try {
    const resp = await page.goto('chrome://version', { waitUntil: 'load' });
    console.log('status', resp?.status());
    const text = await page.evaluate(() => document.body.innerText);
    console.log(text.slice(0, 3000));
  } catch (e) {
    console.log('nav error', e.message);
  }
  await browser.close();
})();
