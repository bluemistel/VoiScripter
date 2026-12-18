/**
 * 絵コンテの交換パッケージ（.vsbx）の書き出しのテスト
 */

import { describe, it, expect } from 'vitest';
import { buildStoryboardPackage, buildScriptCsv, crc32, dataUrlToBytes, writeStoryboardPackage } from '../utils/storyboardPackageWriter';
import { importStoryboardPackage, loadPackageImages, parseScriptCsv, readStoryboardPackage } from '../utils/storyboardPackage';
import { Character, Project, ScriptBlock } from '../types';

const characters: Character[] = [
  { id: 'c-hana', name: 'ハナ', group: 'テスト', emotions: { normal: { iconUrl: '' } }, backgroundColor: '#e07ab0' },
  { id: 'c-sora', name: 'ソラ', group: 'テスト', emotions: { normal: { iconUrl: '' } }, backgroundColor: '#6af' }
];
const block = (id: string, characterId: string, text: string): ScriptBlock => ({ id, characterId, emotion: 'normal', text });
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 9, 8, 7]);

const makeProject = (): Project => ({
  id: 'proj', name: '架空の作品',
  scenes: [
    {
      id: 'scene-a', name: 'アバン',
      scripts: [{
        id: 'script-a', title: 'アバン', characters: [],
        blocks: [
          block('b1', '', '放課後の屋上'),
          block('b2', 'c-hana', 'いい風だね'),
          block('b3', 'c-sora', 'そうだね、"雲"がきれい\n本当に'),
          block('b4', 'c-hana', '帰ろう')
        ],
        storySegments: [
          { id: 'seg-2', anchorBlockId: 'b3', label: 'C2' },
          { id: 'seg-1', anchorBlockId: 'b1', label: 'C1', imageRef: { assetId: 'a1' } },
          { id: 'seg-gone', anchorBlockId: 'deleted' }
        ]
      }]
    },
    {
      id: 'scene-b', name: '本編',
      scripts: [{
        id: 'script-b', title: '本編', characters: [],
        blocks: [block('x1', 'c-sora', 'つづき')],
        storySegments: [{ id: 'seg-x', anchorBlockId: 'x1', label: 'C3' }]
      }]
    },
    { id: 'scene-c', name: '空のシーン', scripts: [{ id: 'script-c', title: '空', characters: [], blocks: [], storySegments: [] }] }
  ]
});

const build = (project = makeProject()) => buildStoryboardPackage(project, {
  characters,
  appVersion: '0.4.1',
  imageFor: (_scriptId, segment) => (segment.imageRef ? { bytes: PNG, extension: 'png' } : null)
});

describe('buildStoryboardPackage', () => {
  it('全シーンを書き出し、区切りを台本の順のカットにする（カット番号は通し番号）', () => {
    const { manifest, files } = build();
    expect(manifest).toMatchObject({ format: 'voiscripter-storyboard', formatVersion: 1, title: '架空の作品' });
    expect(manifest.scenes.map(s => [s.name, s.voiScripterSceneId, s.script])).toEqual([
      ['アバン', 'scene-a', 'S01_script.csv'], ['本編', 'scene-b', 'S02_script.csv'], ['空のシーン', 'scene-c', 'S03_script.csv']
    ]);
    const [a, b, c] = manifest.scenes;
    expect(a.lines.map(l => [l.kind, l.speaker, l.blockId])).toEqual([
      ['direction', '', 'b1'], ['dialogue', 'ハナ', 'b2'], ['dialogue', 'ソラ', 'b3'], ['dialogue', 'ハナ', 'b4']
    ]);
    // どのブロックにも付いていない区切りは書き出さない
    expect(a.cuts.map(cut => [cut.number, cut.firstLine, cut.lines, cut.image])).toEqual([
      [1, 0, [0, 1], 'images/S01_C001.png'],
      [2, 2, [2, 3], null]
    ]);
    expect(a.cuts[0]).toMatchObject({ action: '放課後の屋上', dialogue: 'ハナ「いい風だね」' });
    expect(b.cuts.map(cut => cut.number)).toEqual([3]);
    expect(c.cuts).toEqual([]);
    expect(files.map(f => f.path)).toEqual(['S01_script.csv', 'images/S01_C001.png', 'S02_script.csv', 'S03_script.csv']);
    expect((manifest as unknown as { speakerColors: Record<string, string> }).speakerColors).toEqual({ ハナ: '#E07AB0', ソラ: '#66AAFF' });
  });

  it('台本の CSV は VoiScripter の CSV 読み込みと同じ形（ト書き・改行・引用符）', () => {
    const { manifest } = build();
    const csv = buildScriptCsv(manifest.scenes[0].lines);
    expect(csv.startsWith('﻿')).toBe(true);
    expect(parseScriptCsv(csv)).toEqual(manifest.scenes[0].lines.map(({ kind, speaker, text }) => ({ kind, speaker, text })));
  });

  it('書き出したパッケージを読み直せて、同じプロジェクトに取り込んでも区切りは変わらない', async () => {
    const project = makeProject();
    const { manifest, files } = build(project);
    const zip = writeStoryboardPackage(manifest, files);
    const content = await readStoryboardPackage(zip);
    expect(content.manifest.scenes).toHaveLength(3);
    expect(await content.readFile('images/S01_C001.png')).toEqual(PNG);

    const images = await loadPackageImages(content, () => 'asset_new');
    const result = importStoryboardPackage(project, content.manifest, { characters, images, generateId: () => 'gen' });
    expect(result.scenes.map(r => r.target)).toEqual(['matched', 'matched', 'matched']);
    expect(result.project.scenes[0].scripts[0].storySegments!.map(s => [s.id, s.anchorBlockId, s.label])).toEqual([
      ['seg-1', 'b1', 'C1'], ['seg-2', 'b3', 'C2']
    ]);
    expect(result.project.scenes[0].scripts[0].blocks).toEqual(project.scenes[0].scripts[0].blocks);
  });
});

describe('zip と画像の補助', () => {
  it('CRC32', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });

  it('data URL をバイト列にする', () => {
    expect(dataUrlToBytes('data:image/png;base64,iVBORw==')).toEqual({ bytes: new Uint8Array([0x89, 0x50, 0x4e, 0x47]), mime: 'image/png' });
    expect(dataUrlToBytes('not a data url')).toBeNull();
  });
});
