const puppeteer = require('puppeteer-core');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const http = require('http');

const CHROME = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const FFPROBE = 'E:\\ffmpeg\\bin\\ffprobe.exe';
const WEB_DIR = path.resolve(__dirname, '..');
const OUT_DIR = process.env.RVE_TEST_OUT_DIR || path.resolve(WEB_DIR, '.test-outputs');

function getFreePort() {
  return 5200 + Math.floor(Math.random() * 400);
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
  const [streamRes, frameRes, audioRes] = await Promise.all([
    runFfprobe([
      '-v', 'error',
      '-select_streams', 'v:0',
      '-show_entries', 'stream=codec_name,width,height,r_frame_rate,avg_frame_rate,nb_frames,duration',
      '-of', 'json',
      filePath,
    ]),
    runFfprobe([
      '-v', 'error',
      '-select_streams', 'v:0',
      '-show_entries', 'frame=pts_time,duration_time',
      '-of', 'csv=p=0',
      filePath,
    ]),
    runFfprobe([
      '-v', 'error',
      '-select_streams', 'a:0',
      '-show_entries', 'stream=codec_name,sample_rate,channels,nb_frames,duration',
      '-of', 'json',
      filePath,
    ]),
  ]);

  let videoStream = null;
  let audioStream = null;
  try {
    const vJson = JSON.parse(streamRes.stdout);
    videoStream = (vJson.streams && vJson.streams[0]) || null;
  } catch {}
  try {
    const aJson = JSON.parse(audioRes.stdout);
    audioStream = (aJson.streams && aJson.streams[0]) || null;
  } catch {}

  const pts = [];
  const durations = [];
  for (const rawLine of frameRes.stdout.split(/\r?\n/)) {
    const line = rawLine.trim().replace(/,+$/, '');
    if (!line) continue;
    const cols = line.split(',');
    const t = Number(cols[0]);
    if (Number.isFinite(t)) {
      pts.push(t);
      durations.push(cols[1] !== undefined && Number.isFinite(Number(cols[1])) ? Number(cols[1]) : null);
    }
  }

  let strictlyIncreasing = pts.length > 0;
  let dupCount = 0;
  for (let i = 1; i < pts.length; i += 1) {
    if (pts[i] === pts[i - 1]) {
      dupCount += 1;
      strictlyIncreasing = false;
    } else if (pts[i] < pts[i - 1]) {
      strictlyIncreasing = false;
    }
  }

  return {
    ok: streamRes.code === 0 && frameRes.code === 0 && videoStream !== null && pts.length > 0,
    videoStream,
    audioStream,
    frameCount: pts.length,
    pts,
    durations,
    strictlyIncreasing,
    dupCount,
    stderr: (streamRes.stderr + frameRes.stderr).trim(),
  };
}

async function runPage(browser, url, pageName, collected, setupPage = null) {
  const page = await browser.newPage();
  if (setupPage) await setupPage(page);
  page.on('console', (m) => {
    const t = m.text();
    if (t.startsWith('RESULT:')) collected.push(t);
    else if (t.startsWith('INFO:')) console.log(`  [${pageName}] ${t}`);
  });
  page.on('pageerror', (e) => collected.push(`RESULT: FAIL ${pageName} pageerror ${e.message}`));
  await page.goto(url, { waitUntil: 'load', timeout: 60000 });
  await page.waitForFunction(() => {
    const s = document.getElementById('summary');
    return s && s.textContent.startsWith('FINISHED');
  }, { timeout: 240000 });
  const savedExports = await page.evaluate(() => window.__savedExports || []).catch(() => []);
  await page.close();
  return { savedExports };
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
    });

    const allResults = [];

    console.log('\n=== UNIT: rife-engine ===');
    await runPage(browser, `http://127.0.0.1:${port}/test/rife-engine.html`, 'rife-engine', allResults);

    console.log('\n=== UNIT: interpolator ===');
    await runPage(browser, `http://127.0.0.1:${port}/test/interpolator.html`, 'interpolator', allResults);

    console.log('\n=== UNIT: ui-phase4c ===');
    await runPage(browser, `http://127.0.0.1:${port}/test/ui-phase4c.html`, 'ui-phase4c', allResults);

    console.log('\n=== INTEGRATION: export-pipeline + real RIFE + upscaler ===');
    const { savedExports } = await runPage(
      browser,
      `http://127.0.0.1:${port}/test/integration.html`,
      'integration',
      allResults,
      async (page) => {
        await page.exposeFunction('__writeExportChunk', (filename, b64, reset) => {
          const safeName = path.basename(filename);
          const target = path.join(OUT_DIR, safeName);
          const bytes = Buffer.from(b64, 'base64');
          if (reset) fs.writeFileSync(target, bytes);
          else fs.appendFileSync(target, bytes);
        });
      }
    );

    console.log('\n=== FFPROBE VERIFICATION OF ALL EXPORTED FILES ===');
    for (const exp of savedExports) {
      if (!exp.saved) {
        allResults.push(`RESULT: FAIL ffprobe-${exp.id} file was not saved`);
        continue;
      }
      const filePath = path.join(OUT_DIR, `${exp.id}.${exp.ext}`);
      const v = await ffprobeVerify(filePath);
      const w = v.videoStream?.width;
      const h = v.videoStream?.height;
      const framesOk = v.frameCount === exp.expectedFrames;
      const dimsOk = w === exp.expectedWidth && h === exp.expectedHeight;
      const audioOk = !exp.expectAudio || Boolean(v.audioStream);
      const ptsOk = v.strictlyIncreasing && v.dupCount === 0;

      let cutOk = true;
      let cutDetail = '';
      if (exp.expectCutAtSec !== null && exp.expectCutAtSec !== undefined) {
        const cutIdx = v.pts.findIndex((t) => Math.abs(t - exp.expectCutAtSec) < 0.002);
        if (cutIdx < 1) {
          cutOk = false;
          cutDetail = `cut frame @${exp.expectCutAtSec}s not found`;
        } else {
          const prevGap = v.pts[cutIdx] - v.pts[cutIdx - 1];
          // For 30fps (33.33ms interval), no interpolated midpoint (~16.7ms) should sit before the cut frame!
          cutOk = prevGap >= 0.030;
          cutDetail = `cutTs=${v.pts[cutIdx].toFixed(6)}s prevTs=${v.pts[cutIdx - 1].toFixed(6)}s gap=${(prevGap * 1000).toFixed(2)}ms`;
        }
      }

      const detail = `frames=${v.frameCount}/${exp.expectedFrames} ${w}x${h} inc=${v.strictlyIncreasing} dups=${v.dupCount} vDur=${v.videoStream?.duration ?? 'n/a'} audio=${v.audioStream ? `${v.audioStream.codec_name}(dur=${v.audioStream.duration ?? 'n/a'})` : 'none'}${cutDetail ? ' ' + cutDetail : ''}`;
      const ok = v.ok && framesOk && dimsOk && audioOk && ptsOk && cutOk;
      console.log(`${ok ? '\u2713' : '\u2717'} ffprobe ${exp.id}: ${detail}`);
      allResults.push(`RESULT: ${ok ? 'PASS' : 'FAIL'} ffprobe-${exp.id} ${detail}`);
      if (exp.id === 'real-vfr-mp4' || exp.id === 'real-dup-mp4' || exp.id === 'real-cut-mp4') {
        console.log(`    pts_time: [${v.pts.map((t) => t.toFixed(6)).join(', ')}]`);
      }
    }

    console.log('\n=== SUMMARY OF ALL CHECKS ===');
    let fails = 0;
    let passes = 0;
    let skips = 0;
    for (const t of allResults) {
      if (t.match(/RESULT: (\w+) FINAL /)) continue;
      const line = t.slice('RESULT: '.length);
      const status = line.split(' ')[0];
      if (status === 'FAIL') {
        fails += 1;
        console.log(`\u2717 ${line}`);
      } else if (status === 'PASS') {
        passes += 1;
      } else if (status === 'SKIP') {
        skips += 1;
        console.log(`\u25cb ${line}`);
      }
    }
    console.log(`\nTOTAL: ${passes} passed, ${fails} failed, ${skips} skipped`);
    if (fails > 0) process.exitCode = 1;
  } finally {
    if (browser) await browser.close().catch(() => {});
    vite.kill();
  }
})().catch((e) => {
  console.error('RUNNER ERROR', e);
  process.exit(2);
});
