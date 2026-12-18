/**
 * 絵コンテの交換パッケージ（.vsbx）の書き出し。
 *
 * VoiScripterBoard の「絵コンテのパッケージを読み込む」でそのまま読める形にする（形式の仕様は VoiScripterBoard の
 * docs/exchange-package.md）。書き出すシーンは選ばせず、プロジェクトの全シーンを書き出す
 * （シーンを絞ると VoiScripterBoard 側のカット番号が変わってしまうため）。
 */
import { Character, Project, ScriptBlock, StorySeparatorSegment } from '@/types';
import { STORYBOARD_PACKAGE_FORMAT, STORYBOARD_PACKAGE_VERSION, PackageCut, PackageLine, PackageManifest, PackageScene } from '@/utils/storyboardPackage';

export interface PackageFile {
  path: string;
  data: Uint8Array;
}

/** カットの絵（書き出し用のバイト列と拡張子） */
export interface PackageImage {
  bytes: Uint8Array;
  extension: 'png' | 'jpg';
}

// ===================== zip（無圧縮）の書き出し =====================

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export const crc32 = (bytes: Uint8Array): number => {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
};

/** ファイルを無圧縮（stored）の zip にまとめる。ファイル名は UTF-8（汎用ビットフラグの bit 11）。 */
export const buildZip = (files: PackageFile[]): Uint8Array => {
  const encoder = new TextEncoder();
  const locals: Uint8Array[] = [];
  const centrals: Uint8Array[] = [];
  let offset = 0;

  for (const file of files) {
    const name = encoder.encode(file.path);
    const crc = crc32(file.data);
    const size = file.data.length;

    const local = new Uint8Array(30 + name.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);        // 展開に必要なバージョン
    lv.setUint16(6, 0x0800, true);    // UTF-8 のファイル名
    lv.setUint16(8, 0, true);         // 無圧縮
    lv.setUint16(10, 0, true);        // 時刻
    lv.setUint16(12, 0x21, true);     // 日付（1980-01-01）
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, name.length, true);
    lv.setUint16(28, 0, true);
    local.set(name, 30);

    const central = new Uint8Array(46 + name.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x21, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, name.length, true);
    cv.setUint32(42, offset, true);
    central.set(name, 46);

    locals.push(local, file.data);
    centrals.push(central);
    offset += local.length + size;
  }

  const centralSize = centrals.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const out = new Uint8Array(offset + centralSize + end.length);
  let p = 0;
  for (const part of [...locals, ...centrals, end]) {
    out.set(part, p);
    p += part.length;
  }
  return out;
};

// ===================== manifest と台本の CSV =====================

const csvCell = (value: string) => {
  const escaped = value.replace(/\r?\n/g, '\\n');
  return /[",]/.test(escaped) ? `"${escaped.replace(/"/g, '""')}"` : escaped;
};

/** 「話者,セリフ」の CSV（ト書きの話者は「ト書き」、改行は \n の 2 文字。VoiScripter の CSV 読み込みでも読める） */
export const buildScriptCsv = (lines: PackageLine[]): string =>
  '﻿' + lines.map(line => `${csvCell(line.kind === 'direction' ? 'ト書き' : line.speaker)},${csvCell(line.text)}`).join('\r\n') + '\r\n';

const lineOf = (block: ScriptBlock, characters: Character[]): PackageLine => {
  if (!block.characterId) return { kind: 'direction', speaker: '', text: block.text, blockId: block.id };
  const character = characters.find(c => c.id === block.characterId);
  return { kind: 'dialogue', speaker: character?.name ?? '', text: block.text, blockId: block.id };
};

const normalizeColor = (color: string | undefined): string | null => {
  if (!color) return null;
  const hex = color.trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(hex)) return '#' + hex.split('').map(c => c + c).join('').toUpperCase();
  return /^[0-9a-f]{6}$/i.test(hex) ? `#${hex.toUpperCase()}` : null;
};

export interface BuildStoryboardPackageOptions {
  characters: Character[];
  appVersion: string;
  /** 区切りの絵（なければ null） */
  imageFor: (scriptId: string, segment: StorySeparatorSegment) => PackageImage | null;
}

/**
 * プロジェクトの全シーンからパッケージの中身（manifest と台本の CSV・カットの絵）を作る。
 * 区切りが1つのカットになる。カットの行は、区切りのブロックから次の区切りの手前まで。
 * カット番号はプロジェクト全体の通し番号。
 */
export const buildStoryboardPackage = (
  project: Project,
  options: BuildStoryboardPackageOptions
): { manifest: PackageManifest; files: PackageFile[] } => {
  const encoder = new TextEncoder();
  const files: PackageFile[] = [];
  const scenes: PackageScene[] = [];
  let cutNumber = 0;

  project.scenes.forEach((scene, sceneIndex) => {
    const script = scene.scripts[0];
    const blocks = script?.blocks ?? [];
    const prefix = `S${String(sceneIndex + 1).padStart(2, '0')}`;
    const lines = blocks.map(block => lineOf(block, options.characters));
    const csvPath = `${prefix}_script.csv`;
    files.push({ path: csvPath, data: encoder.encode(buildScriptCsv(lines)) });

    // 区切りを台本の順に並べ、どのブロックにも付いていない区切りは書き出さない
    const indexOf = (segment: StorySeparatorSegment) =>
      segment.anchorBlockId === null ? 0 : blocks.findIndex(b => b.id === segment.anchorBlockId);
    const ordered = (script?.storySegments ?? [])
      .map(segment => ({ segment, index: indexOf(segment) }))
      .filter(entry => entry.index >= 0 && entry.index < blocks.length)
      .sort((a, b) => a.index - b.index);

    const cuts: PackageCut[] = ordered.map((entry, k) => {
      cutNumber++;
      const end = k + 1 < ordered.length ? ordered[k + 1].index : blocks.length;
      const lineIndices = Array.from({ length: Math.max(0, end - entry.index) }, (_, i) => entry.index + i);
      const cutLines = lineIndices.map(i => lines[i]);
      let imagePath: string | null = null;
      const image = script ? options.imageFor(script.id, entry.segment) : null;
      if (image) {
        imagePath = `images/${prefix}_C${String(cutNumber).padStart(3, '0')}.${image.extension}`;
        files.push({ path: imagePath, data: image.bytes });
      }
      return {
        number: cutNumber,
        firstLine: entry.index,
        lines: lineIndices,
        image: imagePath,
        durationMs: 0,
        action: cutLines.filter(l => l.kind === 'direction').map(l => l.text).join('\n'),
        dialogue: cutLines.filter(l => l.kind === 'dialogue').map(l => `${l.speaker}「${l.text}」`).join('\n')
      };
    });

    scenes.push({ name: scene.name, voiScripterSceneId: scene.id, script: csvPath, lines, cuts });
  });

  const speakerColors: Record<string, string> = {};
  for (const character of options.characters) {
    const color = normalizeColor(character.backgroundColor);
    if (character.id && character.name && color) speakerColors[character.name] = color;
  }

  const manifest = {
    format: STORYBOARD_PACKAGE_FORMAT,
    formatVersion: STORYBOARD_PACKAGE_VERSION,
    generator: { app: 'VoiScripter', version: options.appVersion },
    title: project.name,
    speakerColors,
    scenes
  } as PackageManifest & { generator: { app: string; version: string }; speakerColors: Record<string, string> };

  return { manifest, files };
};

/** パッケージ（.vsbx）のバイト列を作る */
export const writeStoryboardPackage = (manifest: PackageManifest, files: PackageFile[]): Uint8Array =>
  buildZip([
    { path: 'manifest.json', data: new TextEncoder().encode(JSON.stringify(manifest, null, 2)) },
    ...files
  ]);

/** data URL をバイト列と MIME タイプにする */
export const dataUrlToBytes = (dataUrl: string): { bytes: Uint8Array; mime: string } | null => {
  const match = /^data:([^;,]+)(;base64)?,([\s\S]*)$/.exec(dataUrl);
  if (!match) return null;
  const [, mime, isBase64, body] = match;
  if (isBase64) {
    const binary = atob(body);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return { bytes, mime };
  }
  return { bytes: new TextEncoder().encode(decodeURIComponent(body)), mime };
};
