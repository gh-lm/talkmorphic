'use strict';

const { say } = require('../lib/say');
const { spawn: nodeSpawn } = require('node:child_process');

const DEFAULT_URL = 'rtmp://a.rtmp.youtube.com/live2';
const H264 = /h264|avc1/i;
const MAX_QUEUED = 16 << 20;

function target(youtube = {}) {
  const base = String(youtube.url || DEFAULT_URL).trim().replace(/\/+$/, '');
  const key = String(youtube.key || '').trim();
  if (!key) return null;
  if (!/^rtmps?:\/\//i.test(base)) return null;
  return `${base}/${key}`;
}

function argsFor(out) {
  return [
    '-hide_banner', '-loglevel', 'error',
    '-fflags', '+genpts', '-i', 'pipe:0',
    '-map', '0:v:0', '-map', '0:a:0?',
    '-c:v', 'copy',
    '-c:a', 'aac', '-b:a', '128k', '-ar', '44100', '-ac', '2',
    '-f', 'flv', out,
  ];
}

function relay({ youtube, mime = '', onEnd = () => {}, spawn = nodeSpawn, ffmpeg = 'ffmpeg' }) {
  const out = target(youtube);
  if (!out) return { problem: say.key('No stream key. Add it in Going Live.') };
  if (!H264.test(String(mime))) return { problem: say.key('Streaming needs Chrome, Edge or Safari.') };
  let child;
  try { child = spawn(ffmpeg, argsFor(out), { stdio: ['pipe', 'ignore', 'pipe'] }); }
  catch { return { problem: say.key('YouTube streaming unavailable') }; }
  let said = '';
  let ended = false;
  const end = (problem) => { if (ended) return; ended = true; onEnd(problem || null); };
  child.stderr.on('data', (d) => { said = (said + d.toString()).slice(-600); });
  child.on('error', () => end(say.key('YouTube streaming unavailable')));
  const key = String(youtube.key).trim();
  const lastWords = () => said.split(key).join('***').trim().split('\n').pop();
  child.on('close', (code) => end(code ? (said ? `YouTube stopped taking the stream: ${lastWords()}` : say.key('YouTube stopped taking the stream.')) : null));
  child.stdin.on('error', () => { });
  return {
    write(chunk) {
      if (ended || !child.stdin.writable) return;
      if (child.stdin.writableLength > MAX_QUEUED) {
        end(say.key('The link to YouTube is too slow to keep up.'));
        try { child.kill('SIGKILL'); } catch { }
        return;
      }
      child.stdin.write(chunk);
    },
    stop() {
      if (ended) return;
      try { child.stdin.end(); } catch { }
      setTimeout(() => { if (!ended) { try { child.kill('SIGKILL'); } catch { } } }, 5000).unref();
    },
  };
}

module.exports = { relay, target, argsFor, DEFAULT_URL };
