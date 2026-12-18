/**
 * ストーリーパネルの区切りの付け替え・整理のテスト
 */

import { describe, it, expect } from 'vitest';
import { normalizeStorySegments, reanchorSegmentsAfterRemoval } from '../utils/storySegments';
import { ScriptBlock, StorySeparatorSegment } from '../types';

const blocks = (...ids: string[]): ScriptBlock[] => ids.map(id => ({ id, characterId: '', emotion: 'normal', text: id }));

describe('reanchorSegmentsAfterRemoval', () => {
  it('削除したブロックの区切りは、残ったブロックのうち次のブロックへ移す', () => {
    const segments: StorySeparatorSegment[] = [{ id: 's1', anchorBlockId: 'a', label: 'C1' }, { id: 's2', anchorBlockId: 'd' }];
    const result = reanchorSegmentsAfterRemoval(segments, blocks('a', 'b', 'c', 'd'), new Set(['a', 'b']));
    expect(result).toEqual([{ id: 's1', anchorBlockId: 'c', label: 'C1' }, { id: 's2', anchorBlockId: 'd' }]);
  });

  it('次のブロックにすでに区切りがある（カットが空になる）ときは区切りを削除する', () => {
    const segments: StorySeparatorSegment[] = [{ id: 's1', anchorBlockId: 'a' }, { id: 's2', anchorBlockId: 'b' }];
    expect(reanchorSegmentsAfterRemoval(segments, blocks('a', 'b', 'c'), new Set(['a']))).toEqual([{ id: 's2', anchorBlockId: 'b' }]);
  });

  it('後ろにブロックがなければ区切りを削除する', () => {
    const segments: StorySeparatorSegment[] = [{ id: 's1', anchorBlockId: 'c' }];
    expect(reanchorSegmentsAfterRemoval(segments, blocks('a', 'b', 'c'), new Set(['c']))).toEqual([]);
  });

  it('関係のない削除では同じ配列を返す', () => {
    const segments: StorySeparatorSegment[] = [{ id: 's1', anchorBlockId: 'a' }];
    expect(reanchorSegmentsAfterRemoval(segments, blocks('a', 'b'), new Set(['b']))).toBe(segments);
  });
});

describe('normalizeStorySegments', () => {
  it('中身のない冒頭の区切り（以前の既定値）を削除する', () => {
    expect(normalizeStorySegments([{ id: 'head', anchorBlockId: null }], blocks('a', 'b'))).toEqual([]);
  });

  it('中身のある冒頭の区切りは、先頭のブロックの区切りにする', () => {
    const result = normalizeStorySegments([{ id: 'head', anchorBlockId: null, label: 'C1', imageRef: { assetId: 'x' } }], blocks('a', 'b'));
    expect(result).toEqual([{ id: 'head', anchorBlockId: 'a', label: 'C1', imageRef: { assetId: 'x' } }]);
  });

  it('どのブロックにも付いていない区切りと、重なった区切りを削除する', () => {
    const result = normalizeStorySegments([
      { id: 's1', anchorBlockId: 'b' },
      { id: 'gone', anchorBlockId: 'deleted' },
      { id: 'dup', anchorBlockId: 'b' }
    ], blocks('a', 'b'));
    expect(result).toEqual([{ id: 's1', anchorBlockId: 'b' }]);
  });

  it('整っていれば同じ配列を返す', () => {
    const segments: StorySeparatorSegment[] = [{ id: 's1', anchorBlockId: 'a' }, { id: 's2', anchorBlockId: 'b' }];
    expect(normalizeStorySegments(segments, blocks('a', 'b'))).toBe(segments);
    expect(normalizeStorySegments(undefined, blocks('a'))).toBeUndefined();
  });
});
