'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { PassThrough } = require('node:stream');
const youtube = require('../studio/youtube');

function fakeSpawn() {
  const calls = [];
  const spawn = (cmd, args) => {
    const child = new EventEmitter();
    child.stdin = new PassThrough();
    child.stderr = new PassThrough();
    child.got = [];
    child.stdin.on('data', (d) => child.got.push(d));
    child.kill = () => child.emit('close', 137);
    calls.push({ cmd, args, child });
    return child;
  };
  return { spawn, calls };
}

test('the video is copied, the sound made AAC, and the key goes only to ffmpeg', () => {
  const { spawn, calls } = fakeSpawn();
  const r = youtube.relay({ youtube: { key: 'abcd-1234-efgh' }, mime: 'video/webm;codecs=h264,opus', spawn });
  assert.equal(r.problem, undefined);
  const { cmd, args, child } = calls[0];
  assert.equal(cmd, 'ffmpeg');
  assert.deepEqual(args.slice(args.indexOf('-c:v'), args.indexOf('-c:v') + 2), ['-c:v', 'copy'], 'the picture is never encoded');
  assert.ok(args.includes('aac'));
  assert.equal(args[args.length - 1], 'rtmp://a.rtmp.youtube.com/live2/abcd-1234-efgh');
  r.write(Buffer.from('chunk'));
  assert.equal(Buffer.concat(child.got).toString(), 'chunk', 'what the browser sends is what ffmpeg reads');
});

test('no key, a bad server, or a browser without H.264: refused, and nothing started', () => {
  const { spawn, calls } = fakeSpawn();
  assert.match(youtube.relay({ youtube: {}, mime: 'video/webm;codecs=h264', spawn }).problem, /stream key/);
  assert.match(youtube.relay({ youtube: { key: 'k1234', url: 'http://example.test' }, mime: 'video/webm;codecs=h264', spawn }).problem, /stream key/);
  assert.match(youtube.relay({ youtube: { key: 'k1234' }, mime: 'video/webm;codecs=vp8,opus', spawn }).problem, /Chrome, Edge or Safari/);
  assert.equal(calls.length, 0, 'no ffmpeg for any of them');
});

test('when ffmpeg stops, the room is told once, with its last words', () => {
  const { spawn, calls } = fakeSpawn();
  const ends = [];
  youtube.relay({ youtube: { key: 'k1234' }, mime: 'video/mp4;codecs=avc1', spawn, onEnd: (p) => ends.push(p) });
  const { child } = calls[0];
  child.stderr.write('Connection refused\n');
  setImmediate(() => {
    child.emit('close', 1);
    child.emit('close', 1);
    assert.equal(ends.length, 1);
    assert.match(ends[0], /Connection refused/);
  });
});

test('the stream key never reaches the page, even inside ffmpeg\'s last words', async () => {
  const { spawn, calls } = fakeSpawn();
  const ends = [];
  youtube.relay({ youtube: { key: 'k9999-secret' }, mime: 'video/mp4;codecs=avc1', spawn, onEnd: (p) => ends.push(p) });
  calls[0].child.stderr.write('rtmp://a.rtmp.youtube.com/live2/k9999-secret: Input/output error\n');
  await new Promise((r) => setImmediate(r));
  calls[0].child.emit('close', 1);
  assert.doesNotMatch(ends[0], /k9999-secret/);
  assert.match(ends[0], /Input\/output error/);
});

test('a link too slow to keep up is stopped, not queued without end', () => {
  const { spawn, calls } = fakeSpawn();
  const ends = [];
  const r = youtube.relay({ youtube: { key: 'k1234' }, mime: 'video/mp4;codecs=avc1', spawn, onEnd: (p) => ends.push(p) });
  const { child } = calls[0];
  child.stdin.removeAllListeners('data');
  child.stdin.pause();
  for (let i = 0; i < 20; i++) r.write(Buffer.alloc(1 << 20));
  child.emit('close', 1);
  assert.match(ends[0], /too slow/);
});
