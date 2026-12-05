import { useEffect, useMemo, useRef, useState } from 'react';
import type { MouseEvent } from 'react';
import type { CommentStatus, ImageAnchor } from '@artifact-server/shared';
import { Banner } from '@astryxdesign/core/Banner';
import { EmptyState } from '@astryxdesign/core/EmptyState';
import { Lightbox } from '@astryxdesign/core/Lightbox';
import { Text } from '@astryxdesign/core/Text';
import { VStack } from '@astryxdesign/core/VStack';
import { contentUrl, fileName } from '../format.ts';
import { DraftPin, PinButton, SheetSpace } from './image/PinButton.tsx';
import { revealInUpperArea } from './image/reveal.ts';
import type { ViewerProps } from './types.ts';
import './image/image.css';

const IMAGE_EXTENSION = /\.(png|jpe?g|gif|webp|svg|avif)$/i;
const VECTOR_EXTENSION = /\.svg$/i;

/** Widest image column, in CSS px. A phone screenshot stays readable on a desktop screen. */
const MAX_COLUMN_WIDTH = 960;

interface ImageFile {
  path: string;
  url: string;
}

/** The part of a thread that a pin needs. Plain data, so it can be compared as JSON. */
interface PinThread {
  id: number;
  number: number;
  status: CommentStatus;
  anchor: ImageAnchor;
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function percent(value: number): string {
  return `${clamp01(value) * 100}%`;
}

interface ImageFigureProps {
  file: ImageFile;
  hasName: boolean;
  commentMode: boolean;
  pins: PinThread[];
  draft: ImageAnchor | null;
  selectedThreadId: number | null;
  onPick: (anchor: ImageAnchor) => void;
  onOpen: () => void;
  onSelectThread: (id: number) => void;
}

function ImageFigure({
  file,
  hasName,
  commentMode,
  pins,
  draft,
  selectedThreadId,
  onPick,
  onOpen,
  onSelectThread,
}: ImageFigureProps) {
  const frameRef = useRef<HTMLSpanElement>(null);
  const imageRef = useRef<HTMLImageElement>(null);
  const [naturalWidth, setNaturalWidth] = useState<number | null>(null);
  const [isBroken, setIsBroken] = useState(false);
  const isLoaded = naturalWidth !== null;
  const name = fileName(file.path);

  // A cached image can finish before React attaches onLoad.
  useEffect(() => {
    const image = imageRef.current;
    if (image !== null && image.complete && image.naturalWidth > 0) setNaturalWidth(image.naturalWidth);
  }, []);

  const hasSelected = selectedThreadId !== null && pins.some((pin) => pin.id === selectedThreadId);
  useEffect(() => {
    if (!hasSelected || !isLoaded) return;
    const pin = frameRef.current?.querySelector(`[data-thread-id="${selectedThreadId}"]`);
    if (pin) revealInUpperArea(pin);
  }, [hasSelected, isLoaded, selectedThreadId]);

  // The composer covers the lower part of a phone screen. Keep the draft pin above it.
  const draftKey = draft === null ? null : `${draft.x}:${draft.y}`;
  useEffect(() => {
    if (draftKey === null || !isLoaded) return;
    const pin = frameRef.current?.querySelector('[data-draft="true"]');
    if (pin) revealInUpperArea(pin);
  }, [draftKey, isLoaded]);

  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    if (!commentMode) {
      onOpen();
      return;
    }
    const image = imageRef.current;
    if (image === null) return;
    const rect = image.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    // A key press has no pointer position. It pins the middle of the image.
    const isPointer = event.detail > 0;
    const x = isPointer ? (event.clientX - rect.left) / rect.width : 0.5;
    const y = isPointer ? (event.clientY - rect.top) / rect.height : 0.5;
    onPick({
      type: 'image',
      path: file.path,
      x: Math.round(clamp01(x) * 10000) / 10000,
      y: Math.round(clamp01(y) * 10000) / 10000,
    });
  };

  // A raster image never grows past its own pixels. A vector image fills the column.
  const maxWidth = naturalWidth !== null && !VECTOR_EXTENSION.test(file.path) ? naturalWidth : undefined;

  return (
    <VStack as="figure" gap={2} width="100%" maxWidth={MAX_COLUMN_WIDTH}>
      {hasName ? (
        <Text type="supporting" color="secondary" wordBreak="break-all">
          {file.path}
        </Text>
      ) : null}
      {isBroken ? (
        <Banner status="error" title="이미지를 불러오지 못했어요" description={`${file.path} 파일을 확인해요.`} />
      ) : (
        <span
          ref={frameRef}
          className="iv-frame"
          style={{ maxWidth }}
          data-loaded={isLoaded ? 'true' : 'false'}
          data-comment-mode={commentMode ? 'true' : undefined}
        >
          <button
            type="button"
            className="iv-hit"
            aria-label={commentMode ? `${name}에 핀 남기기` : `${name} 크게 보기`}
            onClick={handleClick}
          >
            <img
              ref={imageRef}
              className="iv-image"
              src={file.url}
              alt={name}
              draggable={false}
              onLoad={(event) => setNaturalWidth(event.currentTarget.naturalWidth)}
              onError={() => setIsBroken(true)}
            />
          </button>
          {isLoaded
            ? pins.map((pin) => (
                <PinButton
                  key={pin.id}
                  className="iv-pin"
                  style={{ left: percent(pin.anchor.x), top: percent(pin.anchor.y) }}
                  number={pin.number}
                  threadId={pin.id}
                  status={pin.status}
                  isSelected={pin.id === selectedThreadId}
                  onSelect={onSelectThread}
                />
              ))
            : null}
          {isLoaded && draft !== null ? (
            <DraftPin className="iv-pin" style={{ left: percent(draft.x), top: percent(draft.y) }} />
          ) : null}
        </span>
      )}
    </VStack>
  );
}

/**
 * Image viewer.
 * It shows every image file of the version in one column, the entry file first.
 * A tap opens the image larger. In comment mode a tap makes an ImageAnchor.
 */
export default function ImageViewer({
  artifact,
  threads,
  commentMode,
  onCreateAnchor,
  onSelectThread,
  selectedThreadId,
  draftAnchor,
}: ViewerProps) {
  const { contentBase, version } = artifact;
  const entry = (artifact.versions.find((item) => item.number === version) ?? artifact.latest).entry;

  // `artifact` and `threads` get a new identity on every poll. Strings keep the memos below stable.
  const imagePathsKey = artifact.files
    .filter((file) => file.mime.startsWith('image/') || IMAGE_EXTENSION.test(file.path))
    .map((file) => file.path)
    .join('\n');
  const images = useMemo<ImageFile[]>(() => {
    const paths = imagePathsKey === '' ? [] : imagePathsKey.split('\n');
    const ordered = [...paths.filter((path) => path === entry), ...paths.filter((path) => path !== entry)];
    return ordered.map((path) => ({ path, url: contentUrl({ contentBase }, path) }));
  }, [imagePathsKey, entry, contentBase]);

  const pinThreadsJson = JSON.stringify(
    threads.flatMap((thread): PinThread[] => {
      const anchor = thread.anchor;
      if (anchor === null || anchor.type !== 'image') return [];
      // A resolved pin shows only while its thread is selected, like the pins on HTML pages.
      if (thread.status !== 'open' && thread.id !== selectedThreadId) return [];
      return [{ id: thread.id, number: thread.number, status: thread.status, anchor }];
    }),
  );
  const pinThreads = useMemo(() => JSON.parse(pinThreadsJson) as PinThread[], [pinThreadsJson]);

  const draft = draftAnchor !== null && draftAnchor.type === 'image' ? draftAnchor : null;
  const [openIndex, setOpenIndex] = useState<number | null>(null);
  const hasNames = images.length > 1;
  const media = useMemo(
    () => images.map((image) => ({ src: image.url, alt: fileName(image.path), caption: hasNames ? image.path : undefined })),
    [images, hasNames],
  );

  if (images.length === 0) {
    return <EmptyState title="이미지 파일이 없어요" description="이 버전에는 볼 수 있는 이미지가 없어요." />;
  }

  return (
    <>
      <VStack gap={6} padding={3} hAlign="center">
        {images.map((file, index) => (
          <ImageFigure
            key={file.path}
            file={file}
            hasName={hasNames}
            commentMode={commentMode}
            pins={pinThreads.filter((thread) => thread.anchor.path === file.path)}
            draft={draft !== null && draft.path === file.path ? draft : null}
            selectedThreadId={selectedThreadId}
            onPick={onCreateAnchor}
            onOpen={() => setOpenIndex(index)}
            onSelectThread={onSelectThread}
          />
        ))}
        {selectedThreadId !== null || draft !== null ? <SheetSpace /> : null}
      </VStack>
      <Lightbox
        isOpen={openIndex !== null}
        onOpenChange={(isOpen) => {
          if (!isOpen) setOpenIndex(null);
        }}
        media={media}
        index={openIndex ?? 0}
        onIndexChange={setOpenIndex}
        hasZoom
      />
    </>
  );
}
