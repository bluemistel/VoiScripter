'use client';

import { DragEvent as ReactDragEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { PhotoIcon } from '@heroicons/react/24/outline';
import { StorySeparatorImage, StorySeparatorSegment } from '@/types';
import { STORY_PANEL_ANCHOR_RATIO, type StoryPanelAnchor } from '@/utils/storySegmentSelection';

interface StoryPanelReelProps {
  /** 台本の順に並べた区切り */
  segments: StorySeparatorSegment[];
  /** 今の区切り（台本側の操作で決まる） */
  currentSegmentId: string | null;
  /** パネル上のホイールで見ている区切り（null なら今の区切りを表示） */
  previewSegmentId: string | null;
  onPreviewChange: (segmentId: string | null) => void;
  images: Record<string, StorySeparatorImage>;
  panelWidth: number;
  anchor: StoryPanelAnchor;
  dragOverSegmentId: string | null;
  onJump: (segment: StorySeparatorSegment) => void;
  /** 画像ファイルが選ばれたとき（追加・置き換え・再リンク） */
  onSelectImageFile: (segmentId: string, file: File) => void;
  onRequestDeleteImage: (segmentId: string) => void;
  onImageDragOver: (event: ReactDragEvent<HTMLElement>, segmentId: string) => void;
  onImageDragLeave: () => void;
  onImageDrop: (event: ReactDragEvent<HTMLElement>, segmentId: string) => void;
}

/** パネルの左右の余白 */
const SIDE_PADDING = 14;
/** 表示枠の上のラベル（番号・ラベル）の分 */
const LABEL_SPACE = 24;
const GAP = 8;
/**
 * 前後の画像の大きさ（表示枠に対する縮小率）。
 * 枠の大きさは同じにして縮小で小さく見せ、カットが変わったときは上下の移動と縮小だけをアニメーションする
 * （幅を変えると横にずれて見えるため）
 */
const NEIGHBOR_SCALE = 0.5;
/** 列が動くときのアニメーション */
const REEL_TRANSITION = 'transform 200ms ease-out, opacity 200ms ease-out';
/** ホバーしてからオーバーレイを出すまでの時間（素早くなぞったときにちらつかないように） */
const HOVER_DELAY_MS = 150;
/** パネル上のホイールで1枚進む量 */
const WHEEL_STEP = 60;

/**
 * ストーリーパネルの画像の列（リール）。
 * 今の画像は決まった位置の表示枠に出し、カットが変わると前後の画像の列がスライドして入れ替わる。
 * パネル上のホイールでは列だけを動かし、枠に入った画像を「プレビュー」として見せる（今のカットは変えない）。
 */
export default function StoryPanelReel({
  segments,
  currentSegmentId,
  previewSegmentId,
  onPreviewChange,
  images,
  panelWidth,
  anchor,
  dragOverSegmentId,
  onJump,
  onSelectImageFile,
  onRequestDeleteImage,
  onImageDragOver,
  onImageDragLeave,
  onImageDrop
}: StoryPanelReelProps) {
  const reelRef = useRef<HTMLDivElement | null>(null);
  const [reelHeight, setReelHeight] = useState(0);
  const [imageSizes, setImageSizes] = useState<Record<string, { width: number; height: number }>>({});
  const [overlay, setOverlay] = useState<{ segmentId: string; top: number } | null>(null);
  const overlayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const wheelAccRef = useRef(0);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pickTargetRef = useRef<string | null>(null);

  const onPickImage = (segmentId: string) => {
    pickTargetRef.current = segmentId;
    fileInputRef.current?.click();
  };

  useLayoutEffect(() => {
    const element = reelRef.current;
    if (!element) return;
    const observer = new ResizeObserver(() => setReelHeight(element.clientHeight));
    observer.observe(element);
    setReelHeight(element.clientHeight);
    return () => observer.disconnect();
  }, []);

  const currentIndex = Math.max(0, segments.findIndex(segment => segment.id === currentSegmentId));
  const previewIndex = previewSegmentId ? segments.findIndex(segment => segment.id === previewSegmentId) : -1;
  const viewIndex = previewIndex >= 0 ? previewIndex : currentIndex;
  const isPreview = previewIndex >= 0 && previewIndex !== currentIndex;

  const innerWidth = Math.max(120, panelWidth - SIDE_PADDING * 2);
  const slotHeight = Math.round(innerWidth * 9 / 16);
  const neighborHeight = Math.round(slotHeight * NEIGHBOR_SCALE);
  const pitch = neighborHeight + GAP;
  const slotTop = Math.round((reelHeight - slotHeight - LABEL_SPACE) * STORY_PANEL_ANCHOR_RATIO[anchor]) + LABEL_SPACE;

  const yOf = (distance: number) => {
    if (distance === 0) return slotTop;
    if (distance < 0) return slotTop - LABEL_SPACE - GAP - neighborHeight + (distance + 1) * pitch;
    return slotTop + slotHeight + GAP + (distance - 1) * pitch;
  };
  // 画面内（と前後1枚）だけを描画する
  const visibleBefore = Math.ceil(slotTop / pitch) + 1;
  const visibleAfter = Math.ceil(Math.max(0, reelHeight - slotTop - slotHeight) / pitch) + 1;

  // パネル上のホイール: 列だけを1枚ずつ動かす（台本はスクロールしない）
  useEffect(() => {
    const element = reelRef.current;
    if (!element) return;
    const handleWheel = (event: WheelEvent) => {
      event.preventDefault();
      event.stopPropagation();
      setOverlay(null);
      wheelAccRef.current += event.deltaY;
      if (Math.abs(wheelAccRef.current) < WHEEL_STEP) return;
      const step = Math.sign(wheelAccRef.current);
      wheelAccRef.current = 0;
      const next = Math.min(segments.length - 1, Math.max(0, viewIndex + step));
      const target = segments[next];
      if (!target) return;
      onPreviewChange(next === currentIndex ? null : target.id);
    };
    element.addEventListener('wheel', handleWheel, { passive: false });
    return () => element.removeEventListener('wheel', handleWheel);
  }, [segments, viewIndex, currentIndex, onPreviewChange]);

  useEffect(() => () => {
    if (overlayTimerRef.current) clearTimeout(overlayTimerRef.current);
  }, []);

  const scheduleOverlay = useCallback((segmentId: string, itemTop: number, itemHeight: number) => {
    if (overlayTimerRef.current) clearTimeout(overlayTimerRef.current);
    overlayTimerRef.current = setTimeout(() => setOverlay({ segmentId, top: itemTop + itemHeight / 2 }), HOVER_DELAY_MS);
  }, []);
  const cancelOverlay = useCallback(() => {
    if (overlayTimerRef.current) clearTimeout(overlayTimerRef.current);
  }, []);

  const rememberImageSize = (segmentId: string, image: HTMLImageElement) => {
    const { naturalWidth: width, naturalHeight: height } = image;
    if (!width || !height) return;
    setImageSizes(prev => (prev[segmentId]?.width === width && prev[segmentId]?.height === height
      ? prev
      : { ...prev, [segmentId]: { width, height } }));
  };

  const viewSegment = segments[viewIndex];
  const overlaySegment = overlay ? segments.find(segment => segment.id === overlay.segmentId) : undefined;
  const overlayIndex = overlaySegment ? segments.indexOf(overlaySegment) : -1;
  const overlayImage = overlaySegment ? images[overlaySegment.id] : undefined;
  // オーバーレイの大きさと位置（元の比率。高さはパネルの70%まで。パネルからはみ出さないようにする）
  const overlaySize = overlaySegment ? imageSizes[overlaySegment.id] : undefined;
  const overlayImageHeight = Math.min(
    overlaySize ? Math.round(innerWidth * overlaySize.height / overlaySize.width) : slotHeight,
    Math.round(reelHeight * 0.7)
  );
  const overlayCardHeight = overlayImageHeight + 38;
  const overlayTop = overlay ? Math.max(6, Math.min(overlay.top - overlayCardHeight / 2, reelHeight - overlayCardHeight - 6)) : 0;
  const isOverlayCurrent = overlayIndex === currentIndex;

  return (
    <div ref={reelRef} className="relative flex-1 overflow-hidden" onMouseLeave={() => { cancelOverlay(); setOverlay(null); }}>
      {segments.length === 0 && (
        <p className="absolute inset-x-0 top-1/3 px-6 text-center text-xs leading-relaxed text-fg-sub">
          台本のブロックの間にマウスを重ねると、区切りを追加するボタンが表示されます。区切りごとにカットの画像を表示できます。
        </p>
      )}
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          const segmentId = pickTargetRef.current;
          pickTargetRef.current = null;
          event.target.value = '';
          if (file && segmentId) onSelectImageFile(segmentId, file);
        }}
      />
      {/* 前後の画像（今の画像を含む） */}
      {segments.map((segment, index) => {
        const distance = index - viewIndex;
        if (distance < -visibleBefore || distance > visibleAfter) return null;
        const isView = distance === 0;
        const image = images[segment.id];
        const isMissing = !!segment.imageRef?.assetId && !image;
        const top = yOf(distance);
        const height = isView ? slotHeight : neighborHeight;
        const scale = isView ? 1 : NEIGHBOR_SCALE;
        // 枠は表示枠と同じ大きさで置き、上端の中央を基準に縮小する
        const boxStyle = {
          left: SIDE_PADDING,
          top: 0,
          width: innerWidth,
          height: slotHeight,
          transform: `translateY(${top}px) scale(${scale})`,
          transformOrigin: 'top center',
          transition: REEL_TRANSITION
        } as const;
        const isDragOver = dragOverSegmentId === segment.id;

        if (isView && !image) {
          // 表示枠の画像がないとき: 追加（見つからないときは再リンク）のボタン
          return (
            <button
              key={segment.id}
              type="button"
              className={`absolute border-2 border-dashed border-hairline rounded-xl bg-well flex flex-col items-center justify-center text-sm text-fg-sub hover:text-fg ${isDragOver ? 'ring-2 ring-primary/60 bg-primary-tint border-primary/60' : ''}`}
              style={boxStyle}
              onClick={() => onPickImage(segment.id)}
              onDragOver={(event) => onImageDragOver(event, segment.id)}
              onDragLeave={onImageDragLeave}
              onDrop={(event) => onImageDrop(event, segment.id)}
            >
              <PhotoIcon className="w-10 h-10 mb-2 opacity-60" />
              <span className="px-3 text-center">{isMissing ? 'ローカル画像が見つかりません' : 'クリックまたはドラッグ&ドロップで画像を追加'}</span>
              {isMissing && <span className="mt-2 text-xs px-2 py-1 rounded-full bg-primary-tint text-primary-text">クリックして再リンク</span>}
            </button>
          );
        }

        return (
          <div
            key={segment.id}
            className={`absolute rounded-lg overflow-hidden bg-well flex items-center justify-center cursor-pointer ${isView ? 'shadow-(--shadow-block)' : 'opacity-50 hover:opacity-80'} ${image ? '' : 'border-2 border-dashed border-hairline'} ${isDragOver ? 'ring-2 ring-primary/60' : ''}`}
            style={boxStyle}
            onClick={() => { if (index !== currentIndex || isPreview) onJump(segment); }}
            onMouseEnter={() => { if (image) scheduleOverlay(segment.id, top, height); }}
            onMouseLeave={cancelOverlay}
            onDragOver={(event) => onImageDragOver(event, segment.id)}
            onDragLeave={onImageDragLeave}
            onDrop={(event) => onImageDrop(event, segment.id)}
          >
            {image && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={image.dataUrl}
                alt={image.name}
                className="max-w-full max-h-full object-contain"
                onLoad={(event) => rememberImageSize(segment.id, event.currentTarget)}
                draggable={false}
              />
            )}
          </div>
        );
      })}

      {/* 表示枠（位置は固定）。プレビュー中は破線にする */}
      {viewSegment && (
        <div
          className="absolute pointer-events-none rounded-xl"
          style={{
            left: SIDE_PADDING - 5,
            width: innerWidth + 10,
            top: slotTop - 5,
            height: slotHeight + 10,
            outline: isPreview ? '2px dashed var(--color-primary)' : '2px solid var(--color-primary)',
            outlineOffset: 0
          }}
        >
          <div className="absolute left-1 right-1 -top-[22px] flex items-baseline gap-1.5 text-[11px] text-fg-sub">
            <span className="font-bold text-primary-text text-xs">{viewIndex + 1} / {segments.length}</span>
            {viewSegment.label && <span className="truncate">{viewSegment.label}</span>}
            {!!viewSegment.imageRef?.assetId && !images[viewSegment.id] && (
              <span className="px-1.5 rounded-full bg-destructive-tint text-destructive">ローカル画像未配置</span>
            )}
            {isPreview && <span className="ml-auto shrink-0">プレビュー（クリックでジャンプ）</span>}
          </div>
        </div>
      )}

      {/* ホバーのオーバーレイ: パネル幅のカードで、元の比率の全体と番号・ラベルを見せる */}
      {overlaySegment && overlayImage && (
          <div
            className="absolute z-20 rounded-xl bg-panel px-2 pb-2 shadow-[0_0_0_1px_var(--color-hairline),var(--shadow-popover)]"
            style={{ left: SIDE_PADDING - 6, width: innerWidth + 12, top: overlayTop }}
            onMouseLeave={() => setOverlay(null)}
            onDragOver={(event) => onImageDragOver(event, overlaySegment.id)}
            onDragLeave={onImageDragLeave}
            onDrop={(event) => { onImageDrop(event, overlaySegment.id); setOverlay(null); }}
          >
            <div className="h-[30px] flex items-center gap-1.5 text-[11px] text-fg-sub">
              <span className="font-bold text-fg text-xs">{overlayIndex + 1} / {segments.length}</span>
              {overlaySegment.label && <span className="truncate">{overlaySegment.label}</span>}
              <span className="ml-auto flex gap-1 shrink-0">
                <button
                  type="button"
                  className="px-2 py-0.5 rounded-full bg-field text-fg-sub hover:text-fg"
                  onClick={() => { setOverlay(null); onPickImage(overlaySegment.id); }}
                >
                  置き換え
                </button>
                <button
                  type="button"
                  className="px-2 py-0.5 rounded-full bg-destructive-tint text-destructive"
                  onClick={() => { setOverlay(null); onRequestDeleteImage(overlaySegment.id); }}
                >
                  削除
                </button>
              </span>
            </div>
            <div
              className={`rounded-lg bg-well flex items-center justify-center overflow-hidden ${isOverlayCurrent && !isPreview ? '' : 'cursor-pointer'}`}
              style={{ height: overlayImageHeight }}
              onClick={() => {
                setOverlay(null);
                if (!isOverlayCurrent || isPreview) onJump(overlaySegment);
              }}
            >
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={overlayImage.dataUrl} alt={overlayImage.name} className="max-w-full max-h-full object-contain" draggable={false} />
            </div>
          </div>
      )}
    </div>
  );
}
