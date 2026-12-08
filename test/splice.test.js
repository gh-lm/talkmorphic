'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const splice = require('../studio/web/splice');

const FFMPEG = process.env.FFMPEG || 'ffmpeg';
const FFPROBE = process.env.FFPROBE || 'ffprobe';
const have = spawnSync(FFMPEG, ['-version']).status === 0;

test('an Opus packet says its own length', () => {
  assert.equal(splice.opusPacketSamples(new Uint8Array([0xfc, 0xff, 0xfe])), 960, 'the silence packet is 20 ms');
  assert.equal(splice.opusPacketSamples(new Uint8Array([])), 0);
});

test('with a real ffmpeg: a late joiner who left and came back lines up at 0:00', { skip: !have && 'no ffmpeg here' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'splice-'));
  try {
    const tone = (name, seconds, hz) => {
      const out = path.join(dir, name);
      const codec = ['-c:a', 'libopus', '-f', 'webm'];
      const r = spawnSync(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', `sine=frequency=${hz}:duration=${seconds}:sample_rate=48000`, '-ac', '1', ...codec, out]);
      assert.equal(r.status, 0, String(r.stderr));
      return new Blob([fs.readFileSync(out)]);
    };
    const got = await splice.assemble([{ blob: tone('b', 1, 660), offsetMs: 7000 }, { blob: tone('a', 2, 440), offsetMs: 3000 }]);
    assert.equal(got.format, 'opus');
    assert.equal(got.gaps.length, 2, 'silence before the first part and between the two');
    const out = path.join(dir, 'out.ogg');
    fs.writeFileSync(out, Buffer.from(await got.blob.arrayBuffer()));
    const dur = Number(String(spawnSync(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', out]).stdout).trim());
    assert.ok(Math.abs(dur - 8) < 0.1, `runs to the end of the last part (${dur}s)`);
    const said = String(spawnSync(FFMPEG, ['-hide_banner', '-i', out, '-af', 'silencedetect=noise=-50dB:d=0.3', '-f', 'null', '-']).stderr);
    const starts = [...said.matchAll(/silence_start: ([\d.]+)/g)].map((m) => Number(m[1]));
    const ends = [...said.matchAll(/silence_end: ([\d.]+)/g)].map((m) => Number(m[1]));
    assert.ok(Math.abs(starts[0]) < 0.05, 'silence from 0:00');
    assert.ok(Math.abs(ends[0] - 3) < 0.1, `first words at 0:03 (${ends[0]})`);
    assert.ok(Math.abs(starts[1] - 5) < 0.1, `quiet when they left at 0:05 (${starts[1]})`);
    assert.ok(Math.abs(ends[1] - 7) < 0.1, `back at 0:07 (${ends[1]})`);

    const cut = await splice.assemble([{ blob: tone('c', 5, 550), offsetMs: 1000 }], { untilMs: 4000 });
    const cutOut = path.join(dir, 'cut.ogg');
    fs.writeFileSync(cutOut, Buffer.from(await cut.blob.arrayBuffer()));
    const cutDur = Number(String(spawnSync(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', cutOut]).stdout).trim());
    assert.ok(Math.abs(cutDur - 4) < 0.05, `ends where the take stopped (${cutDur}s)`);

    const lap = await splice.assemble([{ blob: tone('d', 3, 440), offsetMs: 1000 }, { blob: tone('e', 2, 880), offsetMs: 3800 }]);
    const lapOut = path.join(dir, 'lap.ogg');
    fs.writeFileSync(lapOut, Buffer.from(await lap.blob.arrayBuffer()));
    const lapDur = Number(String(spawnSync(FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', lapOut]).stdout).trim());
    assert.ok(Math.abs(lapDur - 5.8) < 0.03, `overlap taken off once (${lapDur}s)`);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
