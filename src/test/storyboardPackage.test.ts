// @vitest-environment node
/**
 * 絵コンテの交換パッケージ（.vsbx）の読み込みのテスト。台本はすべて架空のもの。
 */
import { describe, it, expect } from 'vitest';
import {
  importStoryboardPackage,
  loadPackageImages,
  matchLinesToBlocks,
  parseScriptCsv,
  parseStoryboardManifest,
  readStoryboardPackage,
  StoryboardPackageError,
  summarizeStoryboardImport,
  textSimilarity,
  PackageManifest
} from '../utils/storyboardPackage';
import { Character, Project, ScriptBlock } from '../types';

// ---------- テスト用の zip 書き込み（stored / deflate） ----------

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
const crc32 = (data: Uint8Array) => {
  let c = 0xffffffff;
  for (const b of data) c = CRC_TABLE[(c ^ b) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
const deflateRaw = async (data: Uint8Array) => {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
};

const makeZip = async (files: Record<string, Uint8Array | string>, deflate = true): Promise<Uint8Array> => {
  const enc = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const raw = typeof content === 'string' ? enc.encode(content) : content;
    const method = deflate ? 8 : 0;
    const data = deflate ? await deflateRaw(raw) : raw;
    const nameBytes = enc.encode(name);
    const local = new Uint8Array(30 + nameBytes.length + data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, method, true);
    lv.setUint32(14, crc32(raw), true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, raw.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.length);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, method, true);
    cv.setUint32(16, crc32(raw), true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, raw.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    central.set(nameBytes, 46);

    locals.push(local);
    centrals.push(central);
    offset += local.length;
  }
  const cdSize = centrals.reduce((n, c) => n + c.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, centrals.length, true);
  ev.setUint16(10, centrals.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + cdSize + 22);
  let p = 0;
  for (const part of [...locals, ...centrals, eocd]) {
    out.set(part, p);
    p += part.length;
  }
  return out;
};

// ---------- 架空のプロジェクト ----------

const FAKE_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);

const characters: Character[] = [
  { id: 'c-hana', name: 'ハナ', group: 'テスト', emotions: { normal: { iconUrl: '' } } },
  { id: 'c-sora', name: 'ソラ', group: 'テスト', emotions: { normal: { iconUrl: '' } } }
];

const block = (id: string, characterId: string, text: string): ScriptBlock => ({ id, characterId, emotion: 'normal', text });

const makeProject = (): Project => ({
  id: 'proj-1',
  name: '架空の作品',
  scenes: [
    {
      id: 'scene-a',
      name: '第1幕',
      scripts: [{
        id: 'script-a',
        title: '第1幕',
        characters: [],
        blocks: [
          block('b1', '', '放課後の屋上'),
          block('b2', 'c-hana', 'いい風だね'),
          block('b3', 'c-sora', 'そうだね、雲がきれい'),
          block('b4', 'c-hana', '帰りにパン屋に寄ろう')
        ],
        storySegments: [{ id: 'seg-head', anchorBlockId: null }]
      }]
    },
    {
      id: 'scene-b',
      name: '第2幕',
      scripts: [{
        id: 'script-b',
        title: '第2幕',
        characters: [],
        blocks: [block('x1', 'c-sora', 'まったく別の話')],
        storySegments: [{ id: 'seg-b', anchorBlockId: null, label: '既存' }]
      }]
    }
  ]
});

/** VoiScripter から来た台本（ブロック ID 付き）で作ったパッケージ */
const linkedManifest = (): PackageManifest =>
  parseStoryboardManifest(JSON.stringify({
    format: 'voiscripter-storyboard',
    formatVersion: 1,
    generator: { app: 'VoiScripterBoard', version: '0.8.0' },
    title: '架空の作品',
    video: { width: 1920, height: 1080, fps: 30 },
    speakerColors: { ハナ: '#E07AB0' },
    somethingNew: { ignored: true },
    scenes: [{
      name: '第1幕',
      voiScripterSceneId: 'scene-a',
      script: 'S01_script.csv',
      lines: [
        { kind: 'direction', speaker: '', text: '放課後の屋上', blockId: 'b1' },
        { kind: 'dialogue', speaker: 'ハナ', text: 'いい風だね', blockId: 'b2' },
        { kind: 'dialogue', speaker: 'ソラ', text: 'そうだね、雲がきれい', blockId: 'b3' },
        { kind: 'dialogue', speaker: 'ハナ', text: '帰りにパン屋に寄ろう', blockId: 'b4' }
      ],
      cuts: [
        { number: 1, firstLine: 0, lines: [0, 1], image: 'images/S01_C001.png', durationMs: 2300, action: '放課後の屋上', dialogue: 'ハナ「いい風だね」' },
        { number: 2, firstLine: 2, lines: [2], image: 'images/S01_C002.png', durationMs: 1500, action: '', dialogue: 'ソラ「そうだね、雲がきれい」' },
        { number: 3, firstLine: null, lines: [], image: null, durationMs: 900, action: '', dialogue: 'ハナ「帰りにパン屋に寄ろう」' }
      ]
    }]
  }));

const fakeImages = () =>
  new Map([
    ['images/S01_C001.png', { id: 'asset_1', name: 'S01_C001.png', dataUrl: 'data:image/png;base64,AAAA' }],
    ['images/S01_C002.png', { id: 'asset_2', name: 'S01_C002.png', dataUrl: 'data:image/png;base64,BBBB' }]
  ]);

let seq = 0;
const generateId = () => `gen${++seq}`;

// ---------- テスト ----------

describe('parseStoryboardManifest', () => {
  it('format が違えば読まない', () => {
    expect(() => parseStoryboardManifest(JSON.stringify({ format: 'something-else', scenes: [] })))
      .toThrow(StoryboardPackageError);
    expect(() => parseStoryboardManifest('{ not json')).toThrow(StoryboardPackageError);
  });

  it('新しい版でも分かる項目だけを読み、知らない項目は捨てる', () => {
    const m = parseStoryboardManifest(JSON.stringify({
      format: 'voiscripter-storyboard',
      formatVersion: 9,
      futureField: 1,
      scenes: [{ name: 'S', lines: [{ kind: 'direction', speaker: '誰か', text: 'ト', extra: 1 }], cuts: [{ number: 4, firstLine: null }] }]
    }));
    expect(m.formatVersion).toBe(9);
    expect(m.scenes[0].lines[0]).toEqual({ kind: 'direction', speaker: '', text: 'ト', blockId: undefined });
    expect(m.scenes[0].cuts[0]).toMatchObject({ number: 4, firstLine: null, lines: [], image: null });
  });
});

describe('readStoryboardPackage', () => {
  it('zip（deflate / stored）から manifest と絵を読む', async () => {
    for (const deflate of [true, false]) {
      const zip = await makeZip({
        'manifest.json': JSON.stringify({
          format: 'voiscripter-storyboard', formatVersion: 1, title: 'T',
          scenes: [{ name: 'S', script: 'S01_script.csv', lines: [], cuts: [{ number: 1, firstLine: 0, lines: [0], image: 'images/S01_C001.png' }] }]
        }),
        'S01_script.csv': '﻿ト書き,夜の公園\r\nハナ,"星が、見える\\nね"\r\n',
        'images/S01_C001.png': FAKE_PNG
      }, deflate);
      const content = await readStoryboardPackage(zip);
      // lines が無ければ台本の CSV から作る
      expect(content.manifest.scenes[0].lines).toEqual([
        { kind: 'direction', speaker: '', text: '夜の公園' },
        { kind: 'dialogue', speaker: 'ハナ', text: '星が、見える\nね' }
      ]);
      expect(await content.readFile('images/S01_C001.png')).toEqual(FAKE_PNG);
      expect(await content.readFile('images/nothing.png')).toBeNull();

      const images = await loadPackageImages(content, () => 'x');
      const image = images.get('images/S01_C001.png');
      expect(image?.dataUrl).toBe(`data:image/png;base64,${Buffer.from(FAKE_PNG).toString('base64')}`);
      expect(image?.name).toBe('S01_C001.png');
    }
  });

  it('manifest.json が無い zip・zip でないファイルは断る', async () => {
    await expect(readStoryboardPackage(await makeZip({ 'readme.txt': 'hi' }))).rejects.toThrow(/manifest\.json/);
    await expect(readStoryboardPackage(new TextEncoder().encode('not a zip at all'))).rejects.toThrow(StoryboardPackageError);
  });
});

describe('matchLinesToBlocks', () => {
  it('ID が無ければ、話者が同じで本文が近いブロックを前の対応より後ろから探す', () => {
    const blocks = [
      block('k1', 'c-hana', 'おはよう'),
      block('k2', 'c-sora', 'おはよう'),
      block('k3', 'c-hana', '今日は 晴れだね！'),
      block('k4', '', '【モブ】こんにちは')
    ];
    const result = matchLinesToBlocks([
      { kind: 'dialogue', speaker: 'ソラ', text: 'おはよう' },
      { kind: 'dialogue', speaker: 'ハナ', text: 'おはよう' }, // ソラより後ろには無い
      { kind: 'dialogue', speaker: 'ハナ', text: '今日は晴れだね!' },
      { kind: 'dialogue', speaker: 'モブ', text: 'こんにちは' },
      { kind: 'direction', speaker: '', text: '存在しない行' }
    ], blocks, characters);
    expect(result).toEqual([1, null, 2, 3, null]);
  });

  it('本文の近さ', () => {
    expect(textSimilarity('いい風だね', 'いい風だね')).toBe(1);
    expect(textSimilarity('いい風だね', 'いい風だよね')).toBeGreaterThan(0.8);
    expect(textSimilarity('いい風だね', 'まったく違うとても長い文章です')).toBe(0);
  });
});

describe('importStoryboardPackage', () => {
  it('voiScripterSceneId と blockId で既存のシーンに差し込み、区切りをカットの分だけにする（台本は変えない）', () => {
    const project = makeProject();
    const result = importStoryboardPackage(project, linkedManifest(), { characters, images: fakeImages(), generateId });
    const script = result.project.scenes[0].scripts[0];
    expect(result.project.scenes).toHaveLength(2);
    expect(script.blocks).toEqual(project.scenes[0].scripts[0].blocks);

    // カット1は先頭のブロック b1（以前の冒頭の区切り seg-head を使い回す）。カット2は b3、カット3は DIALOGUE から b4
    const segs = script.storySegments!;
    expect(segs.map(s => [s.anchorBlockId, s.label])).toEqual([['b1', 'C1'], ['b3', 'C2'], ['b4', 'C3']]);
    expect(segs[0].id).toBe('seg-head');
    expect(segs[0].imageRef).toEqual({ assetId: 'asset_1', name: 'S01_C001.png' });
    expect(segs[1].imageRef).toEqual({ assetId: 'asset_2', name: 'S01_C002.png' });
    expect(segs[2].imageRef).toBeUndefined();
    expect(result.imageWrites.map(w => [w.scriptId, w.segmentId, w.image.id])).toEqual([
      ['script-a', 'seg-head', 'asset_1'],
      ['script-a', segs[1].id, 'asset_2']
    ]);
    expect(result.scenes[0]).toMatchObject({ target: 'matched', sceneId: 'scene-a', segmentsAdded: 2, segmentsUpdated: 1, segmentsRemoved: 0, skippedCuts: [], imagesPlaced: 2 });
    // 元のプロジェクトは書き換えない
    expect(project.scenes[0].scripts[0].storySegments).toEqual([{ id: 'seg-head', anchorBlockId: null }]);
  });

  it('カットに対応しない既存の区切りは消し、同じブロックの区切りは使い回してラベルと絵を置き換える', () => {
    const project = makeProject();
    project.scenes[0].scripts[0].storySegments = [
      { id: 'seg-old', anchorBlockId: 'b3', label: '既存ラベル', imageRef: { assetId: 'old' } },
      { id: 'seg-extra', anchorBlockId: 'b2', label: 'カットにない区切り' }
    ];
    const result = importStoryboardPackage(project, linkedManifest(), { characters, images: fakeImages(), generateId });
    const segs = result.project.scenes[0].scripts[0].storySegments!;
    expect(segs.find(s => s.id === 'seg-old')).toMatchObject({ anchorBlockId: 'b3', label: 'C2', imageRef: { assetId: 'asset_2' } });
    expect(segs.some(s => s.id === 'seg-extra')).toBe(false);
    expect(segs).toHaveLength(3);
    expect(result.scenes[0]).toMatchObject({ segmentsAdded: 2, segmentsUpdated: 1, segmentsRemoved: 1 });
    expect(summarizeStoryboardImport(result)).toContain('削除1件');
  });

  it('ID が合わなくても、名前が同じで本文が合うシーンに差し込む（開いているシーンには左右されない）', () => {
    const manifest = linkedManifest();
    manifest.scenes[0].voiScripterSceneId = 'unknown-scene';
    manifest.scenes[0].lines.forEach(l => { l.blockId = undefined; });
    const result = importStoryboardPackage(makeProject(), manifest, { characters, images: fakeImages(), generateId });
    expect(result.scenes[0]).toMatchObject({ target: 'named', sceneId: 'scene-a', unmatchedLines: 0 });
    expect(result.project.scenes[0].scripts[0].storySegments!.map(s => s.anchorBlockId)).toEqual(['b1', 'b3', 'b4']);
  });

  it('対応するシーンがなければ新しいシーンを作って台本も作る。読み直すとそのシーンを更新する', () => {
    const manifest = linkedManifest();
    manifest.scenes[0].voiScripterSceneId = undefined;
    manifest.scenes[0].name = '第3幕';
    manifest.scenes[0].lines.push({ kind: 'dialogue', speaker: '知らない人', text: 'はじめまして' });
    const project = makeProject();
    const result = importStoryboardPackage(project, manifest, { characters, images: fakeImages(), generateId });

    expect(result.project.scenes).toHaveLength(3);
    expect(result.project.scenes[0]).toEqual(project.scenes[0]);
    expect(result.project.scenes[1]).toEqual(project.scenes[1]);
    const created = result.project.scenes[2];
    expect(created.name).toBe('第3幕');
    const script = created.scripts[0];
    expect(script.blocks.map(b => [b.characterId, b.text])).toEqual([
      ['', '放課後の屋上'],
      ['c-hana', 'いい風だね'],
      ['c-sora', 'そうだね、雲がきれい'],
      ['c-hana', '帰りにパン屋に寄ろう'],
      ['', '【知らない人】はじめまして']
    ]);
    // 区切りはカットの分だけ（冒頭の空の区切りは作らない）
    expect(script.storySegments!.map(s => [s.anchorBlockId, s.label])).toEqual([
      [script.blocks[0].id, 'C1'], [script.blocks[2].id, 'C2'], [script.blocks[3].id, 'C3']
    ]);
    expect(result.scenes[0]).toMatchObject({ target: 'created', createdBlocks: true });
    expect(result.imageWrites.every(w => w.scriptId === script.id)).toBe(true);

    const again = importStoryboardPackage(result.project, manifest, { characters, images: fakeImages(), generateId });
    expect(again.project.scenes).toHaveLength(3);
    expect(again.scenes[0]).toMatchObject({ target: 'named', sceneId: created.id, unmatchedLines: 0, segmentsAdded: 0, segmentsUpdated: 3 });
  });

  it('同名のシーンがあっても本文が合わなければ、番号を付けた新しいシーンを作る', () => {
    const manifest = linkedManifest();
    manifest.scenes[0].voiScripterSceneId = undefined;
    manifest.scenes[0].name = '第2幕';
    const result = importStoryboardPackage(makeProject(), manifest, { characters, images: fakeImages(), generateId });
    expect(result.scenes[0].target).toBe('created');
    expect(result.project.scenes[2].name).toBe('第2幕 (1)');
  });

  it('空の台本のシーンが1つだけのプロジェクトなら、そこに台本を作る', () => {
    const project: Project = {
      id: 'proj-new', name: '新しい作品',
      scenes: [{ id: 'scene-new', name: '新しいシーン', scripts: [{ id: 'script-new', title: '新しいシーン', characters: [], blocks: [block('empty', '', '')], storySegments: [] }] }]
    };
    const manifest = linkedManifest();
    manifest.scenes[0].voiScripterSceneId = undefined;
    const result = importStoryboardPackage(project, manifest, { characters, generateId });
    expect(result.scenes[0]).toMatchObject({ target: 'empty', sceneId: 'scene-new', createdBlocks: true });
    expect(result.project.scenes).toHaveLength(1);
    expect(result.project.scenes[0].scripts[0].blocks).toHaveLength(4);
  });

  it('パッケージの全シーンを取り込む', () => {
    const manifest = linkedManifest();
    manifest.scenes.push({
      name: '第2幕', voiScripterSceneId: 'scene-b', script: 'S02_script.csv',
      lines: [{ kind: 'dialogue', speaker: 'ソラ', text: 'まったく別の話', blockId: 'x1' }],
      cuts: [{ number: 4, firstLine: 0, lines: [0], image: null, durationMs: 0, action: '', dialogue: '' }]
    });
    const result = importStoryboardPackage(makeProject(), manifest, { characters, images: fakeImages(), generateId });
    expect(result.scenes.map(r => [r.sceneId, r.target])).toEqual([['scene-a', 'matched'], ['scene-b', 'matched']]);
    expect(result.project.scenes[1].scripts[0].storySegments!.map(s => [s.anchorBlockId, s.label])).toEqual([['x1', 'C4']]);
  });

  it('台本に見つからないカットは飛ばして数え、無い絵も数える', () => {
    const manifest = linkedManifest();
    manifest.scenes[0].cuts.push({ number: 9, firstLine: null, lines: [], image: null, durationMs: 0, action: '', dialogue: 'ソラ「台本にない台詞」' });
    const images = fakeImages();
    images.delete('images/S01_C002.png');
    const result = importStoryboardPackage(makeProject(), manifest, { characters, images, generateId });
    expect(result.scenes[0].skippedCuts).toEqual([9]);
    expect(result.scenes[0].imagesMissing).toBe(1);
    expect(summarizeStoryboardImport(result)).toContain('飛ばしたカット1件');
  });

  it('CSV の行の読み方（「ト書き」はト書き、\\n は改行）', () => {
    expect(parseScriptCsv('ト書き,朝\r\nハナ,"a,b"\r\n\r\nソラ,x\\ny')).toEqual([
      { kind: 'direction', speaker: '', text: '朝' },
      { kind: 'dialogue', speaker: 'ハナ', text: 'a,b' },
      { kind: 'dialogue', speaker: 'ソラ', text: 'x\ny' }
    ]);
  });
});
