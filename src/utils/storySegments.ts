import { ScriptBlock, StorySeparatorSegment } from '@/types';

/**
 * ストーリーパネルの区切り（セパレートライン）の整合を保つ処理。
 *
 * 区切りは「anchorBlockId のブロックの上に引く線」で、そのブロックからカットが始まる。
 * 区切りは初期状態では持たない（以前は冒頭に空の区切りを必ず1つ置いていた）。
 * anchorBlockId: null は以前の「冒頭」の区切りで、先頭のブロックの区切りとして扱う。
 */

/** 絵もラベルもない区切り */
const isEmptySegment = (segment: StorySeparatorSegment) =>
  !segment.imageRef?.assetId && !segment.image && !segment.label?.trim();

/**
 * ブロックを取り除いたあとの区切り。
 * 取り除いたブロックに付いていた区切りは、残ったブロックのうち次のブロックへ移す。
 * 次のブロックにすでに区切りがある（カットが空になる）か、後ろにブロックがないときは区切りを削除する。
 * @param blocksBefore 取り除く前のブロック（順番どおり）
 * @param removedIds 取り除いたブロックの ID
 * @returns 変化がなければ同じ配列を返す
 */
export const reanchorSegmentsAfterRemoval = (
  segments: StorySeparatorSegment[] | undefined,
  blocksBefore: ScriptBlock[],
  removedIds: Set<string>
): StorySeparatorSegment[] | undefined => {
  if (!segments || segments.length === 0) return segments;
  const affected = segments.filter(s => s.anchorBlockId !== null && removedIds.has(s.anchorBlockId));
  if (affected.length === 0) return segments;

  const taken = new Set(
    segments.filter(s => !affected.includes(s)).map(s => s.anchorBlockId ?? blocksBefore.find(b => !removedIds.has(b.id))?.id ?? null)
  );
  const result: StorySeparatorSegment[] = [];
  for (const segment of segments) {
    if (!affected.includes(segment)) {
      result.push(segment);
      continue;
    }
    const index = blocksBefore.findIndex(b => b.id === segment.anchorBlockId);
    const next = blocksBefore.slice(index + 1).find(b => !removedIds.has(b.id));
    if (next && !taken.has(next.id)) {
      taken.add(next.id);
      result.push({ ...segment, anchorBlockId: next.id });
    }
    // 移せないときは削除する（絵のアセットは呼び出し側で消さない。残っても参照されないだけ）
  }
  return result;
};

/**
 * 保存されている区切りを整える（以前のデータの後始末）。
 * - 中身のない冒頭の区切り（anchorBlockId: null。以前の既定値）を削除する
 * - 中身のある冒頭の区切りは、先頭のブロックの区切りにする（先頭にすでに区切りがあればそのまま）
 * - どのブロックにも付いていない区切りを削除する
 * - 同じブロックに重なった区切りは、先のものだけを残す
 * @returns 変化がなければ同じ配列を返す
 */
export const normalizeStorySegments = (
  segments: StorySeparatorSegment[] | undefined,
  blocks: ScriptBlock[]
): StorySeparatorSegment[] | undefined => {
  if (!segments || segments.length === 0) return segments;
  const blockIds = new Set(blocks.map(b => b.id));
  const firstBlockId = blocks[0]?.id ?? null;
  const anchored = new Set<string>();
  let changed = false;
  const result: StorySeparatorSegment[] = [];

  // 先頭のブロックに付いた区切りを先に数える（冒頭の区切りを移せるかどうかの判定に使う）
  const firstTaken = firstBlockId !== null && segments.some(s => s.anchorBlockId === firstBlockId);

  for (const segment of segments) {
    if (segment.anchorBlockId === null) {
      if (isEmptySegment(segment) || firstBlockId === null) {
        changed = true;
        continue;
      }
      if (!firstTaken && !anchored.has(firstBlockId)) {
        anchored.add(firstBlockId);
        result.push({ ...segment, anchorBlockId: firstBlockId });
        changed = true;
        continue;
      }
      result.push(segment);
      continue;
    }
    if (!blockIds.has(segment.anchorBlockId) || anchored.has(segment.anchorBlockId)) {
      changed = true;
      continue;
    }
    anchored.add(segment.anchorBlockId);
    result.push(segment);
  }
  return changed ? result : segments;
};
