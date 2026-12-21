const puppeteer = require('puppeteer-core');

(async () => {
  const browser = await puppeteer.launch({
    executablePath: 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    headless: false,
    args: ['--ignore-gpu-blocklist', '--disable-gpu-sandbox', '--autoplay-policy=no-user-gesture-required'],
  });
  const page = await browser.newPage();
  const result = await page.evaluate(() => new Promise((resolve) => {
    if (!navigator.gpu) return resolve({ webgpu: false });
    navigator.gpu.requestAdapter({ powerPreference: 'high-performance' }).then((a) => {
      resolve({ webgpu: true, adapter: !!a, f16: a ? a.features.has('shader-f16') : false });
    }).catch((e) => resolve({ webgpu: true, err: e.message }));
  }));
  console.log('HEADED:', JSON.stringify(result));
  await browser.close();
})();
