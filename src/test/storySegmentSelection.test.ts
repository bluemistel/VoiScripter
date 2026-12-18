/**
 * ストーリーパネルに表示する区切り（カット）の選び方のテスト
 */

import { describe, it, expect } from 'vitest';
import {
  STORY_PANEL_TOP,
  findBlockIndexAtReadingLine,
  findSegmentPositionForBlockIndex,
  getJumpScrollY,
  getStoryReadingLineY
} from '../utils/storySegmentSelection';

describe('getStoryReadingLineY', () => {
  it('ヘッダーの下から、残りの高さの25%の位置', () => {
    expect(getStoryReadingLineY(864)).toBe(STORY_PANEL_TOP + 200);
  });
});

describe('findBlockIndexAtReadingLine', () => {
  it('上端が判定ライン以上にある最後のブロック', () => {
    expect(findBlockIndexAtReadingLine([-300, -100, 150, 400], 200)).toBe(2);
  });

  it('上端がちょうど判定ラインのブロックは含める', () => {
    expect(findBlockIndexAtReadingLine([100, 200, 300], 200)).toBe(1);
  });

  it('どのブロックも届いていなければ 0（台本の先頭）', () => {
    expect(findBlockIndexAtReadingLine([300, 500], 200)).toBe(0);
  });

  it('要素が見つからないブロックは飛ばす', () => {
    expect(findBlockIndexAtReadingLine([100, null, 150, null], 200)).toBe(2);
  });

  it('最下部に着いても、判定ラインに届いていないブロックは選ばない（まとめて最後へ跳ばない）', () => {
    expect(findBlockIndexAtReadingLine([-500, 120, 260, 330, 400], 200)).toBe(1);
  });
});

describe('findSegmentPositionForBlockIndex', () => {
  // 区切りの anchor: 冒頭(0)・2・3・6（区切りが連続する箇所を含む）
  const anchors = [0, 2, 3, 6];

  it('ブロックのインデックス以下で一番近い区切り', () => {
    expect(findSegmentPositionForBlockIndex(anchors, 0)).toBe(0);
    expect(findSegmentPositionForBlockIndex(anchors, 1)).toBe(0);
    expect(findSegmentPositionForBlockIndex(anchors, 5)).toBe(2);
    expect(findSegmentPositionForBlockIndex(anchors, 9)).toBe(3);
  });

  it('区切りが連続していても、1ブロックずつ動かせば1つずつ切り替わる', () => {
    expect([1, 2, 3, 4].map(i => findSegmentPositionForBlockIndex(anchors, i))).toEqual([0, 1, 2, 2]);
  });

  it('区切りがなければ -1', () => {
    expect(findSegmentPositionForBlockIndex([], 3)).toBe(-1);
  });
});

describe('getJumpScrollY', () => {
  it('ブロックの上端が判定ラインの少し上に来る位置（ジャンプ直後のスクロール判定でも同じブロックが選ばれる）', () => {
    const readingLine = 264;
    const scrollY = getJumpScrollY(1500, readingLine);
    const topOnScreen = 1500 - scrollY;
    expect(topOnScreen).toBeLessThanOrEqual(readingLine);
    expect(findBlockIndexAtReadingLine([topOnScreen - 100, topOnScreen, topOnScreen + 120], readingLine)).toBe(1);
  });

  it('ページの先頭より上にはスクロールしない', () => {
    expect(getJumpScrollY(100, 264)).toBe(0);
  });
});
