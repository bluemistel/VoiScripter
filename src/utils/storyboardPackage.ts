/**
 * 絵コンテの交換パッケージ（.vsbx）の読み込み。
 *
 * VoiScripterBoard が書き出す zip（manifest.json・シーンごとの台本 CSV・カットの絵）を読み、
 * 台本のブロックとストーリーパネルの区切り（storySegments）として取り込む。
 * 形式の仕様は VoiScripterBoard の docs/exchange-package.md。
 *
 * - 読む側は知らない項目を無視する。formatVersion が新しくても分かる項目だけを読む。
 * - format が違うファイルは読まない（StoryboardPackageError）。
 */
import { Character, Project, Scene, Script, ScriptBlock, StorySeparatorImage, StorySeparatorSegment } from '@/types';
import { buildEmptyScript } from '@/utils/scriptDefaults';
import { nextCopyName } from '@/utils/duplicateNaming';

export const STORYBOARD_PACKAGE_FORMAT = 'voiscripter-storyboard';
export const STORYBOARD_PACKAGE_VERSION = 1;
export const STORYBOARD_PACKAGE_EXTENSION = '.vsbx';
const MANIFEST_NAME = 'manifest.json';

// ===================== manifest の型 =====================

export interface PackageLine {
  kind: 'dialogue' | 'direction';
  speaker: string;
  text: string;
  blockId?: string;
}

export interface PackageCut {
  number: number;
  firstLine: number | null;
  lines: number[];
  image: string | null;
  durationMs: number;
  action: string;
  dialogue: string;
}

export interface PackageScene {
  name: string;
  voiScripterSceneId?: string;
  script: string;
  lines: PackageLine[];
  cuts: PackageCut[];
}

export interface PackageManifest {
  format: string;
  formatVersion: number;
  title: string;
  scenes: PackageScene[];
}

/** パッケージとして読めないときのエラー（message はそのまま利用者に見せられる文） */
export class StoryboardPackageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StoryboardPackageError';
  }
}

// ===================== zip の読み込み =====================

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  localHeaderOffset: number;
}

const normalizePath = (path: string) => path.replace(/\\/g, '/').replace(/^\/+/, '').toLowerCase();

/** zip の中央ディレクトリを読む（中身はまだ展開しない）。ZIP64・暗号化には対応しない。 */
const readZipDirectory = (bytes: Uint8Array): Map<string, ZipEntry> => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const notZip = () => new StoryboardPackageError('絵コンテのパッケージではありません（zip として読めません）。');

  // 末尾の「中央ディレクトリの終わり」を探す（後ろにコメントが付くことがある）
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xffff); i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw notZip();

  const count = view.getUint16(eocd + 10, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (count === 0xffff || cdOffset === 0xffffffff) {
    throw new StoryboardPackageError('このパッケージは大きすぎて読めません（ZIP64 には対応していません）。');
  }

  const entries = new Map<string, ZipEntry>();
  const decoder = new TextDecoder('utf-8');
  let p = cdOffset;
  for (let n = 0; n < count; n++) {
    if (p + 46 > bytes.length || view.getUint32(p, true) !== 0x02014b50) throw notZip();
    const flags = view.getUint16(p + 8, true);
    const method = view.getUint16(p + 10, true);
    const compressedSize = view.getUint32(p + 20, true);
    const nameLength = view.getUint16(p + 28, true);
    const extraLength = view.getUint16(p + 30, true);
    const commentLength = view.getUint16(p + 32, true);
    const localHeaderOffset = view.getUint32(p + 42, true);
    const name = decoder.decode(bytes.subarray(p + 46, p + 46 + nameLength));
    p += 46 + nameLength + extraLength + commentLength;

    if (name.endsWith('/')) continue; // フォルダ
    if (flags & 1) throw new StoryboardPackageError('暗号化されたパッケージは読めません。');
    entries.set(normalizePath(name), { name, method, compressedSize, localHeaderOffset });
  }
  return entries;
};

const inflateRaw = async (data: Uint8Array): Promise<Uint8Array> => {
  const stream = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
};

const readZipEntry = async (bytes: Uint8Array, entry: ZipEntry): Promise<Uint8Array> => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const p = entry.localHeaderOffset;
  if (p + 30 > bytes.length || view.getUint32(p, true) !== 0x04034b50) {
    throw new StoryboardPackageError(`パッケージが壊れています（${entry.name}）。`);
  }
  const start = p + 30 + view.getUint16(p + 26, true) + view.getUint16(p + 28, true);
  const data = bytes.subarray(start, start + entry.compressedSize);
  if (entry.method === 0) return data;
  if (entry.method === 8) return inflateRaw(data);
  throw new StoryboardPackageError(`対応していない圧縮方式です（${entry.name}）。`);
};

// ===================== manifest の解釈 =====================

const asString = (value: unknown): string => (typeof value === 'string' ? value : '');
const asOptionalString = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;
const asInt = (value: unknown): number | null =>
  typeof value === 'number' && Number.isInteger(value) ? value : null;
const asArray = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const asObject = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

const parseLine = (raw: unknown): PackageLine => {
  const o = asObject(raw);
  const kind = o.kind === 'direction' ? 'direction' : 'dialogue';
  return {
    kind,
    speaker: kind === 'direction' ? '' : asString(o.speaker),
    text: asString(o.text),
    blockId: asOptionalString(o.blockId)
  };
};

const parseCut = (raw: unknown, index: number): PackageCut => {
  const o = asObject(raw);
  return {
    number: asInt(o.number) ?? index + 1,
    firstLine: asInt(o.firstLine),
    lines: asArray(o.lines).map(asInt).filter((n): n is number => n !== null),
    image: asOptionalString(o.image) ?? null,
    durationMs: typeof o.durationMs === 'number' ? o.durationMs : 0,
    action: asString(o.action),
    dialogue: asString(o.dialogue)
  };
};

/** manifest.json の文字列を読む。形式が違えば StoryboardPackageError。知らない項目は捨てる。 */
export const parseStoryboardManifest = (json: string): PackageManifest => {
  let data: unknown;
  try {
    data = JSON.parse(json.replace(/^﻿/, ''));
  } catch {
    throw new StoryboardPackageError('manifest.json を読めませんでした。');
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new StoryboardPackageError('manifest.json の中身が正しくありません。');
  }
  const o = data as Record<string, unknown>;
  if (o.format !== STORYBOARD_PACKAGE_FORMAT) {
    throw new StoryboardPackageError(`絵コンテのパッケージではありません（形式: ${String(o.format ?? 'なし')}）。`);
  }
  return {
    format: STORYBOARD_PACKAGE_FORMAT,
    formatVersion: asInt(o.formatVersion) ?? STORYBOARD_PACKAGE_VERSION,
    title: asString(o.title),
    scenes: asArray(o.scenes).map(rawScene => {
      const s = asObject(rawScene);
      return {
        name: asString(s.name),
        voiScripterSceneId: asOptionalString(s.voiScripterSceneId),
        script: asString(s.script),
        lines: asArray(s.lines).map(parseLine),
        cuts: asArray(s.cuts).map(parseCut)
      };
    })
  };
};

/** 「話者,セリフ」の CSV（改行は \n の 2 文字）を行にする。lines が無い古い／手作りのパッケージ用。 */
export const parseScriptCsv = (csv: string): PackageLine[] => {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let inQuotes = false;
  const text = csv.replace(/^﻿/, '');
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQuotes) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (c === '"') inQuotes = false;
      else cell += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ',') { row.push(cell); cell = ''; }
    else if (c === '\r' || c === '\n') {
      if (c === '\r' && text[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += c;
  }
  if (cell !== '' || row.length > 0) { row.push(cell); rows.push(row); }

  return rows
    .filter(r => r.some(v => v.trim() !== ''))
    .map(([speaker = '', body = '']) => {
      const textBody = body.replace(/\\n/g, '\n');
      return speaker.trim() === 'ト書き'
        ? { kind: 'direction' as const, speaker: '', text: textBody }
        : { kind: 'dialogue' as const, speaker: speaker.trim(), text: textBody };
    });
};

export interface StoryboardPackageContent {
  manifest: PackageManifest;
  /** パッケージ内のファイルを読む（パスは manifest の書き方のまま。大文字小文字は区別しない）。無ければ null */
  readFile: (path: string) => Promise<Uint8Array | null>;
}

/** .vsbx を読む。manifest の検証まで行い、画像は必要になったときに展開する。 */
export const readStoryboardPackage = async (bytes: Uint8Array): Promise<StoryboardPackageContent> => {
  const entries = readZipDirectory(bytes);
  const manifestEntry = entries.get(MANIFEST_NAME);
  if (!manifestEntry) {
    throw new StoryboardPackageError('絵コンテのパッケージではありません（manifest.json がありません）。');
  }
  const manifest = parseStoryboardManifest(new TextDecoder('utf-8').decode(await readZipEntry(bytes, manifestEntry)));

  const readFile = async (path: string) => {
    const entry = entries.get(normalizePath(path));
    return entry ? readZipEntry(bytes, entry) : null;
  };

  // 台本の行が無いシーンは、台本の CSV から行を作る
  for (const scene of manifest.scenes) {
    if (scene.lines.length > 0 || !scene.script) continue;
    const csv = await readFile(scene.script);
    if (csv) scene.lines = parseScriptCsv(new TextDecoder('utf-8').decode(csv));
  }
  return { manifest, readFile };
};

const mimeFor = (path: string) => {
  const lower = path.toLowerCase();
  if (lower.endsWith('.jpg') || lower.endsWith('.jpeg')) return 'image/jpeg';
  if (lower.endsWith('.webp')) return 'image/webp';
  if (lower.endsWith('.gif')) return 'image/gif';
  return 'image/png';
};

export const bytesToDataUrl = (bytes: Uint8Array, mime: string): string => {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return `data:${mime};base64,${btoa(binary)}`;
};

/** manifest が指すカットの絵をすべて読み、パス → 画像（data URL）にする。中に無い絵は含めない。 */
export const loadPackageImages = async (
  content: StoryboardPackageContent,
  generateId: () => string = defaultGenerateId
): Promise<Map<string, StorySeparatorImage>> => {
  const images = new Map<string, StorySeparatorImage>();
  for (const scene of content.manifest.scenes) {
    for (const cut of scene.cuts) {
      if (!cut.image || images.has(cut.image)) continue;
      const bytes = await content.readFile(cut.image);
      if (!bytes) continue;
      images.set(cut.image, {
        id: `asset_${generateId()}`,
        name: cut.image.split('/').pop() || cut.image,
        dataUrl: bytesToDataUrl(bytes, mimeFor(cut.image))
      });
    }
  }
  return images;
};

// ===================== 台本との対応 =====================

const defaultGenerateId = () => Date.now().toString() + Math.random().toString(36).slice(2, 11);

const normalizeText = (text: string) => text.normalize('NFKC').replace(/\s+/g, '');

const levenshtein = (a: string, b: string): number => {
  if (a === b) return 0;
  if (a.length === 0) return b.length;
  if (b.length === 0) return a.length;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[b.length];
};

/** 本文の近さ（0〜1）。空白の違いと全角半角の違いは無視する */
export const textSimilarity = (a: string, b: string): number => {
  const x = normalizeText(a);
  const y = normalizeText(b);
  if (x === y) return 1;
  const max = Math.max(x.length, y.length);
  // 編集距離は長さの差以上なので、長さが大きく違えば計算せずに低い値を返す
  if (Math.min(x.length, y.length) / max < 0.5) return 0;
  return 1 - levenshtein(x, y) / max;
};

/** ブロックの話者と本文。話者不明の CSV 取り込みで付く「【話者】本文」もセリフとして扱う */
const describeBlock = (block: ScriptBlock, characters: Character[]): { speaker: string | null; text: string } => {
  if (!block.characterId) {
    const m = /^【([^】]+)】([\s\S]*)$/.exec(block.text);
    return m ? { speaker: m[1], text: m[2] } : { speaker: null, text: block.text };
  }
  const name = characters.find(c => c.id === block.characterId)?.name;
  return { speaker: name ?? `\u0000${block.characterId}`, text: block.text };
};

const speakerOf = (line: PackageLine): string | null => (line.kind === 'direction' ? null : line.speaker);

const STRONG_MATCH = 0.8;
const WEAK_MATCH = 0.5;

/**
 * パッケージの行を台本のブロックに対応づける（戻り値は行ごとのブロックの番号。無ければ null）。
 * 1. blockId があり、同じ ID のブロックがあればそれ。
 * 2. なければ、前の対応より後ろから、話者が同じで本文が近いブロックを探す。
 */
export const matchLinesToBlocks = (
  lines: PackageLine[],
  blocks: ScriptBlock[],
  characters: Character[]
): (number | null)[] => {
  const indexById = new Map(blocks.map((b, i) => [b.id, i]));
  const described = blocks.map(b => describeBlock(b, characters));
  const used = new Set<number>();
  let cursor = 0;

  return lines.map(line => {
    const byId = line.blockId !== undefined ? indexById.get(line.blockId) : undefined;
    if (byId !== undefined && !used.has(byId)) {
      used.add(byId);
      cursor = byId + 1;
      return byId;
    }

    const speaker = speakerOf(line);
    // 十分に近いブロックが見つかればそこで止め、なければ一番近いもの（同点なら前の方）
    let best: number | null = null;
    let bestScore = 0;
    for (let j = cursor; j < blocks.length; j++) {
      if (used.has(j) || described[j].speaker !== speaker) continue;
      const score = textSimilarity(line.text, described[j].text);
      if (score >= STRONG_MATCH) { best = j; break; }
      if (score >= WEAK_MATCH && (best === null || score > bestScore)) { best = j; bestScore = score; }
    }
    if (best !== null) {
      used.add(best);
      cursor = best + 1;
    }
    return best;
  });
};

/** カットの DIALOGUE の最初の行（「めたん「おはよう」」）を話者と本文に分ける */
const firstDialogueLine = (dialogue: string): { speaker: string | null; text: string } | null => {
  const first = dialogue.split('\n').map(s => s.trim()).find(s => s !== '');
  if (!first) return null;
  const m = /^(.+?)「([\s\S]*)」$/.exec(first);
  return m ? { speaker: m[1], text: m[2] } : { speaker: null, text: first };
};

/** firstLine の無いカットを、DIALOGUE の最初の行の本文が近いブロックで探す */
const findBlockForDialogue = (
  dialogue: string,
  blocks: ScriptBlock[],
  characters: Character[]
): number | null => {
  const target = firstDialogueLine(dialogue);
  if (!target) return null;
  let best: number | null = null;
  let bestScore = 0;
  blocks.forEach((block, i) => {
    const d = describeBlock(block, characters);
    if (target.speaker !== null && d.speaker !== target.speaker) return;
    const score = textSimilarity(target.text, d.text);
    if (score >= WEAK_MATCH && (best === null || score > bestScore)) {
      best = i;
      bestScore = score;
    }
  });
  return best;
};

const isEmptyScript = (script: Script) => script.blocks.every(b => b.text.trim() === '');

const blocksFromLines = (lines: PackageLine[], characters: Character[], generateId: () => string): ScriptBlock[] =>
  lines.map(line => {
    const id = generateId();
    if (line.kind === 'direction') return { id, characterId: '', emotion: 'normal', text: line.text };
    const character = characters.find(c => c.name === line.speaker);
    return character
      ? { id, characterId: character.id, emotion: 'normal', text: line.text }
      : { id, characterId: '', emotion: 'normal', text: line.speaker ? `【${line.speaker}】${line.text}` : line.text };
  });

// ===================== 取り込み =====================

/**
 * 差し込み先のシーンの決まり方
 * - matched: voiScripterSceneId と同じ ID のシーン
 * - named: 名前が同じシーン（台本が空か、行の半分以上がブロックに対応するときだけ）
 * - empty: 空の台本のシーンが1つだけのプロジェクト（新規作成直後など）のそのシーン
 * - created: 新しく作ったシーン
 */
export type SceneImportTarget = 'matched' | 'named' | 'empty' | 'created';

export interface SceneImportReport {
  packageSceneName: string;
  sceneId: string;
  target: SceneImportTarget;
  /** 台本が空だったので、パッケージの行からブロックを作った */
  createdBlocks: boolean;
  /** ブロックに対応づけられなかった行の数 */
  unmatchedLines: number;
  segmentsAdded: number;
  /** 既存の区切り（同じブロックのもの）を使い回した数 */
  segmentsUpdated: number;
  /** カットに対応しなかったので消した既存の区切りの数 */
  segmentsRemoved: number;
  /** 対応するブロックが見つからず飛ばしたカットの番号 */
  skippedCuts: number[];
  imagesPlaced: number;
  /** manifest に書かれているのに中に無かった絵 */
  imagesMissing: number;
}

export interface ImageWrite {
  scriptId: string;
  segmentId: string;
  image: StorySeparatorImage;
}

export interface StoryboardImportResult {
  project: Project;
  /** 保存すべき区切りの絵（区切りには imageRef を付けてある） */
  imageWrites: ImageWrite[];
  scenes: SceneImportReport[];
}

export interface StoryboardImportOptions {
  characters: Character[];
  /** パス → 画像（loadPackageImages の結果） */
  images?: Map<string, StorySeparatorImage>;
  generateId?: () => string;
}

/** 行の半分以上がブロックに対応するか（同じ台本とみなせるか） */
const mostlyMatches = (ps: PackageScene, script: Script, characters: Character[]) => {
  const textLines = ps.lines.filter(l => l.text.trim() !== '');
  if (textLines.length === 0) return false;
  const matched = matchLinesToBlocks(ps.lines, script.blocks, characters)
    .filter((m, k) => m !== null && ps.lines[k].text.trim() !== '').length;
  return matched / textLines.length >= 0.5;
};

/**
 * パッケージの全シーンをプロジェクトに取り込む（純粋関数。画像の保存は呼び出し側で行う）。
 * どのシーンを開いているかには左右されない。
 *
 * 差し込み先のシーン（SceneImportTarget の順に探す）:
 *   1. voiScripterSceneId と同じ ID のシーン
 *   2. 名前が同じシーン。ただし台本が空か、行の半分以上がブロックに対応するときだけ
 *   3. 空の台本のシーンが1つだけのプロジェクトなら、そのシーン（最初のパッケージシーンだけ）
 *   4. それ以外は新しいシーンを末尾に追加する（既存の台本は書き換えない）
 * 台本が空のシーン（新しいシーンを含む）には、パッケージの行からブロックを作る。
 * 既存のブロックの本文・順番は変えない。
 *
 * 区切り: 差し込み先のシーンの区切りはカットの分だけにする（パッケージが絵コンテの元になるデータのため）。
 *   - カットごとに、firstLine の行のブロックの上に区切りを置く（label は C1 など）
 *   - 同じブロックに既存の区切りがあれば、その区切りを使い回す（ID を保つ）
 *   - カットに対応しない既存の区切りは消す
 * firstLine が無い・対応しないカットは DIALOGUE の最初の行で探し、見つからなければ飛ばす。
 */
export const importStoryboardPackage = (
  project: Project,
  manifest: PackageManifest,
  options: StoryboardImportOptions
): StoryboardImportResult => {
  const generateId = options.generateId ?? defaultGenerateId;
  const { characters } = options;
  const images = options.images ?? new Map<string, StorySeparatorImage>();
  const imageWrites: ImageWrite[] = [];
  const reports: SceneImportReport[] = [];

  let scenes: Scene[] = project.scenes.map(s => ({ ...s }));
  const usedSceneIds = new Set<string>();

  for (const ps of manifest.scenes) {
    // ---- 差し込み先を決める ----
    let target: SceneImportTarget | null = null;
    let sceneIndex = -1;

    if (ps.voiScripterSceneId) {
      sceneIndex = scenes.findIndex(s => s.id === ps.voiScripterSceneId && !usedSceneIds.has(s.id));
      if (sceneIndex >= 0) target = 'matched';
    }
    if (target === null && ps.name.trim()) {
      sceneIndex = scenes.findIndex(s => {
        const script = s.scripts[0];
        return !usedSceneIds.has(s.id) && s.name === ps.name.trim() && !!script &&
          (isEmptyScript(script) || mostlyMatches(ps, script, characters));
      });
      if (sceneIndex >= 0) target = 'named';
    }
    if (target === null && scenes.length === 1 && usedSceneIds.size === 0) {
      const script = scenes[0].scripts[0];
      if (script && isEmptyScript(script)) {
        sceneIndex = 0;
        target = 'empty';
      }
    }
    if (target === null) {
      const baseName = ps.name.trim() || manifest.title.trim() || '絵コンテ';
      const names = scenes.map(s => s.name);
      const sceneName = names.includes(baseName) ? nextCopyName(baseName, names) : baseName;
      scenes.push({
        id: generateId(),
        name: sceneName,
        scripts: [buildEmptyScript({ id: generateId(), title: sceneName })]
      });
      sceneIndex = scenes.length - 1;
      target = 'created';
    }

    const scene = scenes[sceneIndex];
    usedSceneIds.add(scene.id);
    let script: Script = scene.scripts[0] ?? buildEmptyScript({ id: generateId(), title: scene.name });

    // ---- 行とブロックの対応 ----
    let createdBlocks = false;
    let lineToBlock: (number | null)[];
    if (isEmptyScript(script) && ps.lines.length > 0) {
      script = { ...script, blocks: blocksFromLines(ps.lines, characters, generateId) };
      lineToBlock = ps.lines.map((_, i) => i);
      createdBlocks = true;
    } else {
      lineToBlock = matchLinesToBlocks(ps.lines, script.blocks, characters);
    }
    const blocks = script.blocks;

    // ---- カット → 区切り（カットの分だけにする） ----
    const previous = script.storySegments ?? [];
    // 以前の「冒頭」の区切り（anchorBlockId: null）は先頭のブロックの区切りとして扱う
    const previousAt = (blockId: string) =>
      previous.find(s => s.anchorBlockId === blockId || (s.anchorBlockId === null && blockId === blocks[0]?.id));
    const segments: StorySeparatorSegment[] = [];
    const report: SceneImportReport = {
      packageSceneName: ps.name,
      sceneId: scene.id,
      target,
      createdBlocks,
      unmatchedLines: lineToBlock.filter(m => m === null).length,
      segmentsAdded: 0,
      segmentsUpdated: 0,
      segmentsRemoved: 0,
      skippedCuts: [],
      imagesPlaced: 0,
      imagesMissing: 0
    };

    for (const cut of ps.cuts) {
      const candidates = [cut.firstLine, ...cut.lines].filter((n): n is number => n !== null);
      let blockIndex: number | null = null;
      for (const lineIndex of candidates) {
        const mapped = lineToBlock[lineIndex];
        if (mapped !== null && mapped !== undefined) { blockIndex = mapped; break; }
      }
      if (blockIndex === null) blockIndex = findBlockForDialogue(cut.dialogue, blocks, characters);
      if (blockIndex === null) {
        report.skippedCuts.push(cut.number);
        continue;
      }

      const anchor = blocks[blockIndex].id;
      const label = `C${cut.number}`;
      // 同じブロックに複数のカットが重なったら、1つの区切りにまとめる（ラベルと絵は後のカット）
      let segment = segments.find(s => s.anchorBlockId === anchor);
      if (segment) {
        segment.label = label;
      } else {
        const old = previousAt(anchor);
        segment = { id: old?.id ?? `segment_${generateId()}`, anchorBlockId: anchor, label };
        segments.push(segment);
        if (old) report.segmentsUpdated++;
        else report.segmentsAdded++;
      }

      if (cut.image) {
        const image = images.get(cut.image);
        if (image) {
          segment.imageRef = { assetId: image.id, name: image.name };
          const existing = imageWrites.findIndex(w => w.scriptId === script.id && w.segmentId === segment!.id);
          if (existing >= 0) imageWrites.splice(existing, 1);
          else report.imagesPlaced++;
          imageWrites.push({ scriptId: script.id, segmentId: segment.id, image });
        } else {
          report.imagesMissing++;
        }
      }
    }
    const keptIds = new Set(segments.map(s => s.id));
    report.segmentsRemoved = previous.filter(s => !keptIds.has(s.id)).length;

    script = { ...script, storySegments: segments };
    scenes = scenes.map((s, i) => (i === sceneIndex ? { ...s, scripts: [script, ...s.scripts.slice(1)] } : s));
    reports.push(report);
  }

  return { project: { ...project, scenes }, imageWrites, scenes: reports };
};

/** 取り込み結果を通知用の 1 文にする */
export const summarizeStoryboardImport = (result: StoryboardImportResult): string => {
  const sum = (f: (r: SceneImportReport) => number) => result.scenes.reduce((n, r) => n + f(r), 0);
  const created = result.scenes.filter(r => r.target === 'created').length;
  const added = sum(r => r.segmentsAdded);
  const updated = sum(r => r.segmentsUpdated);
  const removed = sum(r => r.segmentsRemoved);
  const placed = sum(r => r.imagesPlaced);
  const skipped = sum(r => r.skippedCuts.length);
  const missing = sum(r => r.imagesMissing);
  const parts = [`絵コンテを読み込みました（${result.scenes.length}シーン`];
  if (created > 0) parts[0] += `、うち新しいシーン${created}`;
  parts[0] += '）';
  parts.push(`区切りの追加${added}件・更新${updated}件${removed > 0 ? `・削除${removed}件` : ''}、絵${placed}枚`);
  if (skipped > 0) parts.push(`台本に見つからず飛ばしたカット${skipped}件`);
  if (missing > 0) parts.push(`パッケージに無かった絵${missing}枚`);
  return parts.join('。') + '。';
};
