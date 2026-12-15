// Обгортка над ffmpeg-static: запуск, тривалість медіафайлу, прогрес.
const { spawn } = require('child_process');
const fs = require('fs');

function ffmpegPath() {
  let p = require('ffmpeg-static');
  // У зібраному застосунку бінарник лежить поза asar-архівом
  if (p && p.includes('app.asar')) p = p.replace('app.asar', 'app.asar.unpacked');
  return p;
}

/**
 * Запустити ffmpeg. onTime(seconds) викликається з поточною позицією кодування.
 * Повертає stderr (там ffmpeg пише інформацію про файли).
 */
function run(args, { onTime, signal } = {}) {
  return new Promise((resolve, reject) => {
    const proc = spawn(ffmpegPath(), ['-hide_banner', '-y', ...args], { windowsHide: true });
    let stderr = '';
    if (signal) {
      if (signal.aborted) { proc.kill('SIGKILL'); return reject(new Error('Скасовано')); }
      signal.addEventListener('abort', () => proc.kill('SIGKILL'), { once: true });
    }
    proc.stderr.on('data', (d) => {
      const s = d.toString();
      stderr += s;
      if (stderr.length > 200000) stderr = stderr.slice(-100000);
      if (onTime) {
        const m = /time=(\d+):(\d+):(\d+\.?\d*)/.exec(s);
        if (m) onTime(+m[1] * 3600 + +m[2] * 60 + +m[3]);
      }
    });
    proc.on('error', reject);
    proc.on('close', (code) => {
      if (signal && signal.aborted) return reject(new Error('Скасовано'));
      if (code === 0) resolve(stderr);
      else reject(new Error('ffmpeg завершився з кодом ' + code + ':\n' + stderr.split('\n').slice(-15).join('\n')));
    });
  });
}

/** Тривалість аудіо/відео у секундах (через `ffmpeg -i`, бо ffprobe у ffmpeg-static немає). */
async function duration(file) {
  if (!file || !fs.existsSync(file)) return 0;
  const out = await new Promise((resolve) => {
    const proc = spawn(ffmpegPath(), ['-hide_banner', '-i', file, '-f', 'null', '-'], { windowsHide: true });
    let s = '';
    proc.stderr.on('data', (d) => { s += d.toString(); });
    proc.on('close', () => resolve(s));
    proc.on('error', () => resolve(s));
  });
  // Беремо останній time= (точний після повного декодування), інакше Duration:
  const times = [...out.matchAll(/time=(\d+):(\d+):(\d+\.?\d*)/g)];
  if (times.length) {
    const m = times[times.length - 1];
    const t = +m[1] * 3600 + +m[2] * 60 + +m[3];
    if (t > 0) return t;
  }
  const m = /Duration: (\d+):(\d+):(\d+\.?\d*)/.exec(out);
  return m ? +m[1] * 3600 + +m[2] * 60 + +m[3] : 0;
}

module.exports = { ffmpegPath, run, duration };
