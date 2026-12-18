/**
 * ストーリーパネルに表示する区切り（カット）の選び方。
 *
 * 今のカットは、次の2つのうち「最後にユーザーが操作した方」で決める。
 * - 台本をスクロールしたとき: 判定ラインの位置にあるブロック
 * - ブロックの選択・移動・追加・削除・入力をしたとき: フォーカス中のブロック
 * どちらの場合も、そのブロックのインデックス以下で一番近い区切りを選ぶ。
 */

/**
 * ストーリーパネルの上端の既定値（ヘッダーの高さ）。
 * 実際はヘッダー（シーンのタブ行を含む）の下端を測って使い、測れないときだけこの値を使う。
 */
export const STORY_PANEL_TOP = 64;

/** 判定ラインの位置（ヘッダーの下から、残りの高さのこの割合の位置） */
export const STORY_READING_LINE_RATIO = 0.25;

/**
 * 判定ラインの画面上の Y 座標
 * @param panelTop ヘッダーの下端（ストーリーパネルの上端）
 */
export const getStoryReadingLineY = (viewportHeight: number, panelTop: number = STORY_PANEL_TOP): number =>
  panelTop + Math.round((viewportHeight - panelTop) * STORY_READING_LINE_RATIO);

/**
 * 判定ラインを越えた最後の要素のインデックス。
 * 位置が判定ライン以上（画面の上側）にある最後の要素を返す。どれも届いていなければ 0。
 * 区切りの線の位置を渡せば「今の区切り」が、ブロックの上端を渡せば「判定ラインの位置のブロック」が求まる。
 * @param positions 各要素の画面上の Y 座標（並び順。要素が見つからないものは null）
 */
export const findLastIndexAtReadingLine = (positions: (number | null)[], readingLineY: number): number => {
  let current = 0;
  positions.forEach((y, index) => {
    if (y !== null && y <= readingLineY) current = index;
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

/** ジャンプ先の区切りの線を判定ラインに合わせるときの、線と判定ラインの間隔 */
export const JUMP_OFFSET_ABOVE_LINE = 2;

/**
 * 区切りへジャンプするときのスクロール位置。
 * 区切りの線が判定ラインの少し上に来るようにする（ジャンプ直後のスクロール判定でも同じ区切りが選ばれる）。
 * @param lineYInDocument 区切りの線のページ上の Y 座標（getBoundingClientRect() の値 + scrollY）
 */
export const getJumpScrollY = (lineYInDocument: number, readingLineY: number): number =>
  Math.max(0, Math.round(lineYInDocument - readingLineY + JUMP_OFFSET_ABOVE_LINE));

/** ストーリーパネルの表示枠の位置（設定の「上・中・下」） */
export type StoryPanelAnchor = 'top' | 'middle' | 'bottom';

/** 表示枠の位置を、パネルの空き高さに対する割合にする */
export const STORY_PANEL_ANCHOR_RATIO: Record<StoryPanelAnchor, number> = {
  top: 0.3,
  middle: 0.5,
  bottom: 0.7
};
