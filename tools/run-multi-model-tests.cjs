const puppeteer = require('puppeteer-core');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const http = require('http');

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const FFPROBE = 'E:\\ffmpeg\\bin\\ffprobe.exe';
const WEB_DIR = path.resolve(__dirname, '..');
const OUT_DIR = path.resolve(WEB_DIR, '.test-outputs', 'multi-model');
const REPORT_OUT = path.resolve(WEB_DIR, '.test-outputs', 'multi-model-report.json');

function getFreePort() {
  return 5600 + Math.floor(Math.random() * 300);
}

function waitForServer(port) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + 60000;
    const poll = () => {
      const req = http.get({ host: '127.0.0.1', port, path: '/', timeout: 2000 }, (res) => {
        res.resume();
        resolve();
      });
      req.on('error', () => {
        if (Date.now() > deadline) reject(new Error('vite server did not start'));
        else setTimeout(poll, 250);
      });
    };
    poll();
  });
}

function runFfprobe(args) {
  return new Promise((resolve) => {
    const p = spawn(FFPROBE, args);
    let stdout = '';
    let stderr = '';
    p.stdout.on('data', (d) => { stdout += d; });
    p.stderr.on('data', (d) => { stderr += d; });
    p.on('close', (code) => resolve({ code, stdout, stderr }));
  });
}

async function ffprobeVerify(filePath) {
  const [streamRes, audioRes] = await Promise.all([
    runFfprobe([
      '-v', 'error',
      '-select_streams', 'v:0',
      '-show_entries', 'stream=codec_name,width,height,nb_frames,duration',
      '-of', 'json',
      filePath,
    ]),
    runFfprobe([
      '-v', 'error',
      '-select_streams', 'a:0',
      '-show_entries', 'stream=codec_name,duration',
      '-of', 'json',
      filePath,
    ]),
  ]);
  let videoStream = null;
  let audioStream = null;
  try { videoStream = JSON.parse(streamRes.stdout).streams?.[0] || null; } catch {}
  try { audioStream = JSON.parse(audioRes.stdout).streams?.[0] || null; } catch {}
  return { ok: streamRes.code === 0 && Boolean(videoStream), videoStream, audioStream };
}

(async () => {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const port = getFreePort();
  const viteBin = path.join(WEB_DIR, 'node_modules', 'vite', 'bin', 'vite.js');
  const vite = spawn(process.execPath, [viteBin, '--port', String(port), '--strictPort', '--host', '127.0.0.1'], {
    cwd: WEB_DIR,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  vite.stderr.on('data', (d) => process.stderr.write(`[vite] ${d}`));

  let browser = null;
  try {
    await waitForServer(port);
    browser = await puppeteer.launch({
      executablePath: CHROME,
      headless: 'new',
      args: [
        '--ignore-gpu-blocklist',
        '--disable-gpu-sandbox',
        '--enable-unsafe-webgpu',
        '--autoplay-policy=no-user-gesture-required',
      ],
      protocolTimeout: 600000,
    });

    const page = await browser.newPage();
    await page.exposeFunction('__writeExportChunk', (filename, b64, reset) => {
      const target = path.join(OUT_DIR, path.basename(filename));
      const bytes = Buffer.from(b64, 'base64');
      if (reset) fs.writeFileSync(target, bytes);
      else fs.appendFileSync(target, bytes);
    });

    const allResults = [];
    page.on('console', (m) => {
      const t = m.text();
      if (t.startsWith('RESULT:')) {
        allResults.push(t);
        if (!t.includes(' FINAL ')) process.stdout.write(`  ${t.slice('RESULT: '.length)}\n`);
      } else if (t.startsWith('INFO:')) {
        process.stdout.write(`  ${t}\n`);
      } else if (m.type() === 'error' || m.type() === 'warning') {
        process.stdout.write(`  [${m.type()}] ${t}\n`);
      }
    });
    page.on('requestfailed', (req) => {
      process.stdout.write(`  [REQFAIL] ${req.url()} ${req.failure()?.errorText || ''}\n`);
    });
    page.on('pageerror', (e) => {
      allResults.push(`RESULT: FAIL pageerror ${e.message}`);
      process.stderr.write(`  PAGEERROR: ${e.message}\n`);
    });

    process.stdout.write(`Navigating to http://127.0.0.1:${port}/test/multi-model.html ...\n`);
    await page.goto(`http://127.0.0.1:${port}/test/multi-model.html`, { waitUntil: 'load', timeout: 60000 });
    await page.waitForFunction(() => {
      const s = document.getElementById('summary');
      return s && s.textContent.startsWith('FINISHED');
    }, { polling: 500, timeout: 600000 });

    const { modelReport, savedExports } = await page.evaluate(() => ({
      modelReport: window.__modelReport || {},
      savedExports: window.__savedExports || [],
    }));
    fs.writeFileSync(REPORT_OUT, JSON.stringify(modelReport, null, 2));

    console.log('\n=== FFPROBE VERIFICATION ===');
    for (const exp of savedExports) {
      const fp = path.join(OUT_DIR, `${exp.id}.${exp.ext}`);
      const v = await ffprobeVerify(fp);
      const frames = Number(v.videoStream?.nb_frames || 0);
      const ok =
        v.ok &&
        v.videoStream.width === exp.expectedWidth &&
        v.videoStream.height === exp.expectedHeight &&
        frames === exp.expectedFrames &&
        (!exp.expectAudio || Boolean(v.audioStream));
      const detail = `${v.videoStream?.width}x${v.videoStream?.height} frames=${frames}/${exp.expectedFrames} audio=${v.audioStream?.codec_name || 'none'}`;
      console.log(`${ok ? '\u2713' : '\u2717'} ffprobe ${exp.id}: ${detail}`);
      allResults.push(`RESULT: ${ok ? 'PASS' : 'FAIL'} ffprobe-${exp.id} ${detail}`);
    }

    let fails = 0;
    let passes = 0;
    let skips = 0;
    for (const t of allResults) {
      if (t.match(/RESULT: (\w+) FINAL /)) continue;
      const st = t.slice('RESULT: '.length).split(' ')[0];
      if (st === 'FAIL') fails += 1;
      else if (st === 'PASS') passes += 1;
      else if (st === 'SKIP') skips += 1;
    }
    console.log(`\nTOTAL: ${passes} passed, ${fails} failed, ${skips} skipped`);
    console.log(`Saved model report: ${REPORT_OUT}`);
    if (fails > 0) process.exitCode = 1;
  } finally {
    if (browser) await browser.close().catch(() => {});
    vite.kill();
  }
})().catch((e) => {
  console.error('RUNNER ERROR', e);
  process.exit(2);
});
