/**
 * ストーリーパネルに表示する区切り（カット）の選び方。
 *
 * 今のカットは、次の2つのうち「最後にユーザーが操作した方」で決める。
 * - 台本をスクロールしたとき: 判定ラインの位置にあるブロック
 * - ブロックの選択・移動・追加・削除・入力をしたとき: フォーカス中のブロック
 * どちらの場合も、そのブロックのインデックス以下で一番近い区切りを選ぶ。
 */

/** ストーリーパネルの上端（ヘッダーの高さ）。パネルの配置と判定ラインの計算で共通に使う */
export const STORY_PANEL_TOP = 64;

/** 判定ラインの位置（ヘッダーの下から、残りの高さのこの割合の位置） */
export const STORY_READING_LINE_RATIO = 0.25;

/** 判定ラインの画面上の Y 座標 */
export const getStoryReadingLineY = (viewportHeight: number): number =>
  STORY_PANEL_TOP + Math.round((viewportHeight - STORY_PANEL_TOP) * STORY_READING_LINE_RATIO);

/**
 * 判定ラインの位置にあるブロックのインデックス。
 * 上端が判定ライン以上（画面の上側）にある最後のブロックを返す。どのブロックも届いていなければ 0。
 * @param blockTops 各ブロックの上端の画面上の Y 座標（ブロックの順。要素が見つからないブロックは null）
 */
export const findBlockIndexAtReadingLine = (blockTops: (number | null)[], readingLineY: number): number => {
  let current = 0;
  blockTops.forEach((top, index) => {
    if (top !== null && top <= readingLineY) current = index;
  });
  return current;
};

/**
 * ブロックが属する区切り。区切りのインデックス（anchor のブロックの位置）がブロックのインデックス以下のうち、一番近いもの。
 * @param orderedAnchorIndices 区切りごとの anchor のインデックス（昇順に並べた区切りの順）
 * @returns 区切りの並び順でのインデックス（区切りがなければ -1）
 */
export const findSegmentPositionForBlockIndex = (orderedAnchorIndices: number[], blockIndex: number): number => {
  if (orderedAnchorIndices.length === 0) return -1;
  for (let i = orderedAnchorIndices.length - 1; i >= 0; i--) {
    if (orderedAnchorIndices[i] <= blockIndex) return i;
  }
  return 0;
};

/** ユーザーのスクロール操作とみなすキー（入力欄の外で押されたときだけ） */
export const SCROLL_KEYS = new Set(['PageUp', 'PageDown', 'Home', 'End', ' ', 'ArrowUp', 'ArrowDown']);

/** ジャンプ先の区切りを判定ラインに合わせるときの、ブロックの上端と判定ラインの間隔 */
export const JUMP_OFFSET_ABOVE_LINE = 4;

/**
 * 区切りへジャンプするときのスクロール位置。
 * anchor のブロックの上端が判定ラインの少し上に来るようにする（ジャンプ直後のスクロール判定でも同じ区切りが選ばれる）。
 * @param blockTopInDocument ブロックの上端のページ上の Y 座標（getBoundingClientRect().top + scrollY）
 */
export const getJumpScrollY = (blockTopInDocument: number, readingLineY: number): number =>
  Math.max(0, Math.round(blockTopInDocument - readingLineY + JUMP_OFFSET_ABOVE_LINE));
